begin;

-- Null uses the general limit. Install the schema before enabling the higher
-- limit so a rolling deployment can continue to use the old reservation path.
alter table app_private.currency_report_runtime_control
 add column final_review_limit_nano bigint check(final_review_limit_nano is null or final_review_limit_nano=300000000);

create function app_private.currency_report_request_ceiling(p_stage text,p_context jsonb) returns bigint
language sql immutable security invoker set search_path='' as $fn$
 select case when p_stage='reviewer' and p_context->>'requestStage'='final_report_review'
  and p_context->>'purpose' is distinct from 'original_source_review' and p_context ? 'task'
  and (p_context ? 'operatingBatchKey' or p_context ? 'savedReviewRunId') then 300000000 else 250000000 end;
$fn$;
alter table app_private.currency_report_runtime_jobs drop constraint currency_report_runtime_jobs_reserved_nano_check;
alter table app_private.currency_report_runtime_jobs add constraint currency_report_runtime_jobs_reserved_nano_check
 check(reserved_nano between 1 and app_private.currency_report_request_ceiling(stage,context));
-- Escrow rows use the exact reservation of their referenced job.
alter table app_private.currency_report_terminal_cost_escrows drop constraint currency_report_terminal_cost_escrows_reserved_nano_check;
alter table app_private.currency_report_terminal_cost_escrows add constraint currency_report_terminal_cost_escrows_reserved_nano_check
 check(reserved_nano between 1 and 300000000);

create function app_private.currency_report_runtime_call_limit(p_stage text,p_parent_id uuid,p_context jsonb) returns bigint
language sql stable security invoker set search_path='' as $fn$
 select case when c.final_review_limit_nano is not null
  and app_private.currency_report_request_ceiling(p_stage,p_context)=300000000
  and exists(select 1 from app_private.currency_report_runtime_jobs p
    where p.id=p_parent_id and p.stage='writer' and p.context ? 'task'
      and p.context->>'purpose' is distinct from 'original_source_review')
  and (select p.policy->>'state' from app_private.currency_report_operating_policies p order by p.revision desc limit 1)='operator_configured'
  then c.final_review_limit_nano else c.per_call_limit_nano end
 from app_private.currency_report_runtime_control c where c.singleton;
$fn$;
revoke all on function app_private.currency_report_request_ceiling(text,jsonb),
 app_private.currency_report_runtime_call_limit(text,uuid,jsonb) from public,anon,authenticated;
grant execute on function app_private.currency_report_request_ceiling(text,jsonb),
 app_private.currency_report_runtime_call_limit(text,uuid,jsonb) to service_role;

CREATE OR REPLACE FUNCTION public.reserve_currency_report_runtime_before_recovery(p_task_key text, p_currency text, p_date date, p_stage text, p_request_hash text, p_context jsonb, p_reserved_nano bigint, p_revision bigint, p_parent_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare b app_private.currency_report_operating_batches; p app_private.currency_report_operating_policies;
 spent numeric; calls integer; prior app_private.currency_report_runtime_jobs;
begin
 perform 1 from app_private.currency_report_runtime_control where singleton for update;
 if p_context ? 'operatingBatchKey' then
  select * into b from app_private.currency_report_operating_batches where batch_key=p_context->>'operatingBatchKey' for update;
  select * into p from app_private.currency_report_operating_policies order by revision desc limit 1;
  if b.batch_key is null or b.owner_id::text is distinct from p_context->>'operatingOwner'
   or b.state<>'running' or b.lease_until<clock_timestamp() or p.revision<>b.policy_revision
   or p.policy->>'state' not in ('operator_configured','trial_configured')
   or (p.policy->>'state'='trial_configured' and (p.policy->>'expiresAt')::timestamptz<=clock_timestamp())
   or not exists(select 1 from app_private.currency_report_operating_cases where case_key=p_context->>'operatingCaseKey' and batch_key=b.batch_key and currency=p_currency and state='running') then
   return jsonb_build_object('reserved',false,'reason','operating_scope_or_lease_changed'); end if;
  if p_reserved_nano>(case when app_private.currency_report_runtime_call_limit(p_stage,p_parent_id,p_context)=300000000 then 300000000
   else ((p.policy->'limits'->>'perCallUsd')::numeric*1000000000)::bigint end) then
   return jsonb_build_object('reserved',false,'reason','operating_per_call_budget_hold'); end if;
  if not exists(select 1 from app_private.currency_report_runtime_jobs where task_key=p_task_key) then
   select coalesce(sum(case when cost_state='confirmed' then actual_nano else reserved_nano end),0),count(*) into spent,calls
   from app_private.currency_report_runtime_jobs where context->>'operatingBatchKey'=b.batch_key;
   if spent+p_reserved_nano>b.budget_nano or calls>=b.max_calls then return jsonb_build_object('reserved',false,'reason','operating_batch_budget_hold'); end if;
  end if;
  update app_private.currency_report_operating_batches set lease_until=clock_timestamp()+interval '5 minutes',updated_at=clock_timestamp() where batch_key=b.batch_key;
 end if;
 select * into prior from app_private.currency_report_runtime_jobs where task_key=p_task_key for update;
 if prior.state='cancelled' and prior.cost_state='confirmed' and prior.actual_nano=0
  and prior.checkpoint->>'phase'='unsent_released_never_dispatched' and p_context ? 'operatingBatchKey' then
  if prior.request_hash is distinct from p_request_hash or prior.currency is distinct from p_currency
   or prior.base_date is distinct from p_date or prior.stage is distinct from p_stage
   or prior.parent_id is distinct from p_parent_id or prior.reserved_nano<>p_reserved_nano
   or prior.context->>'operatingBatchKey' is distinct from p_context->>'operatingBatchKey'
   or prior.context->>'operatingCaseKey' is distinct from p_context->>'operatingCaseKey' then
   return jsonb_build_object('reserved',false,'reason','released_request_changed'); end if;
  if exists(select 1 from app_private.currency_report_runtime_jobs where id<>prior.id
   and ((cost_state='unknown' and not app_private.runtime_cost_escrowed(id)) or state in ('reserved','calling') or actual_nano>reserved_nano)) then
   return jsonb_build_object('reserved',false,'reason','unresolved_or_inflight_call'); end if;
  if not exists(select 1 from app_private.currency_report_runtime_control where singleton and enabled and review_enabled and revision=p_revision) then
   return jsonb_build_object('reserved',false,'reason','runtime_configuration_changed'); end if;
  select coalesce(sum(case when cost_state='confirmed' then actual_nano else reserved_nano end),0),count(*) into spent,calls
   from app_private.currency_report_runtime_jobs where context->>'operatingBatchKey'=b.batch_key and id<>prior.id;
  if spent+p_reserved_nano>b.budget_nano or calls>=b.max_calls then return jsonb_build_object('reserved',false,'reason','operating_batch_budget_hold'); end if;
  select coalesce(sum(case when cost_state='confirmed' then actual_nano else reserved_nano end),0) into spent
   from app_private.currency_report_runtime_jobs where id<>prior.id and (created_at>=date_trunc('month',clock_timestamp()) or app_private.runtime_cost_escrowed(id));
  if not exists(select 1 from app_private.currency_report_runtime_control where singleton
   and writer=p_context->>'writer' and app_private.currency_report_runtime_call_limit(p_stage,p_parent_id,p_context)>=p_reserved_nano and monthly_limit_nano>=spent+p_reserved_nano) then
   return jsonb_build_object('reserved',false,'reason','runtime_budget_hold'); end if;
  update app_private.currency_report_runtime_jobs set state='reserved',cost_state='reserved',actual_nano=null,
   context=p_context,control_revision=p_revision,checkpoint=null where id=prior.id;
  return jsonb_build_object('reserved',true,'id',prior.id,'resumedUnsent',true);
 end if;
 return public.reserve_currency_report_runtime_v1(p_task_key,p_currency,p_date,p_stage,p_request_hash,p_context,p_reserved_nano,p_revision,p_parent_id);
end;
$function$;

CREATE OR REPLACE FUNCTION public.reserve_currency_report_runtime_v1(p_task_key text, p_currency text, p_date date, p_stage text, p_request_hash text, p_context jsonb, p_reserved_nano bigint, p_revision bigint, p_parent_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare c app_private.currency_report_runtime_control; j app_private.currency_report_runtime_jobs;
 parent app_private.currency_report_runtime_jobs; spent numeric;
begin
 select * into c from app_private.currency_report_runtime_control where singleton for update;
 if not c.enabled or c.revision is distinct from p_revision or c.monthly_limit_nano=0
   or p_stage='reviewer' and not c.review_enabled then return jsonb_build_object('reserved',false,'reason','runtime_disabled_or_changed'); end if;
 if p_reserved_nano is null or p_reserved_nano<=0 or p_reserved_nano>app_private.currency_report_runtime_call_limit(p_stage,p_parent_id,p_context)
   or p_context->>'writer' is distinct from c.writer then raise exception 'runtime policy mismatch' using errcode='22023'; end if;
 if exists(select 1 from app_private.currency_report_runtime_jobs where task_key=p_task_key) then
   return jsonb_build_object('reserved',false,'reason','duplicate_task'); end if;
 if exists(select 1 from app_private.currency_report_runtime_jobs where (cost_state='unknown' and not app_private.runtime_cost_escrowed(id)) or state in ('reserved','calling') or actual_nano>reserved_nano) then
   return jsonb_build_object('reserved',false,'reason','unresolved_or_inflight_call'); end if;
 if p_stage='reviewer' then
   select * into parent from app_private.currency_report_runtime_jobs where id=p_parent_id;
   if parent.id is null or parent.stage<>'writer' or parent.currency<>p_currency or parent.base_date<>p_date
     or parent.state<>'received' or parent.cost_state<>'confirmed' or parent.actual_nano>parent.reserved_nano then
     raise exception 'completed writer response required' using errcode='55000'; end if;
 end if;
 select coalesce(sum(case when cost_state='confirmed' then actual_nano else reserved_nano end),0)
   into spent from app_private.currency_report_runtime_jobs
   where created_at>=date_trunc('month',clock_timestamp() at time zone 'UTC') at time zone 'UTC' or app_private.runtime_cost_escrowed(id);
 if spent+p_reserved_nano>c.monthly_limit_nano then return jsonb_build_object('reserved',false,'reason','monthly_budget_hold'); end if;
 insert into app_private.currency_report_runtime_jobs(task_key,currency,base_date,stage,parent_id,request_hash,context,reserved_nano,control_revision)
 values(p_task_key,p_currency,p_date,p_stage,p_parent_id,p_request_hash,p_context,p_reserved_nano,c.revision) returning * into j;
 return jsonb_build_object('reserved',true,'id',j.id,'revision',c.revision);
end;
$function$;

create or replace function app_private.runtime_terminal_rejection(j app_private.currency_report_runtime_jobs) returns boolean
language sql stable security invoker set search_path='' as $$
 select j.state='received' and j.response_id ~ '^gen-[A-Za-z0-9-]{1,200}$'
  and j.response->>'valid'='false' and j.response->>'partialText'=''
  and j.response->'providerError'->>'code'='429'
  and (j.response->'errors' @> '["provider_stream_error"]'::jsonb or j.response->>'httpStatus'='429' and j.response->'errors' @> '["http_429"]'::jsonb)
  and (j.response->'usage' is null or j.response->'usage'='null'::jsonb)
  and j.reserved_nano between 1 and app_private.currency_report_request_ceiling(j.stage,j.context);
$$;

create or replace function app_private.runtime_terminal_cost_evidence(j app_private.currency_report_runtime_jobs) returns text
language sql stable security invoker set search_path='' as $$
 select case
  when j.response->'providerError'->>'code'='429' then 'rate_limit'
  when j.received_at is not null and j.request_hash ~ '^[a-f0-9]{64}$'
   and j.response_id ~ '^gen-[A-Za-z0-9-]{1,200}$'
   and j.response->>'responseId'=j.response_id and j.checkpoint->>'responseId'=j.response_id
   and j.response->>'httpStatus'='200'
   and j.response->'errors'='["provider_stream_error"]'::jsonb
   and j.response->'providerError'->>'code'='502'
   and j.response->'providerError'->'metadata'->>'error_type'='provider_unavailable'
   and j.response->>'finishReason' is null and j.response->>'done'='false'
   and j.context ? 'operatingBatchKey' and j.context ? 'operatingCaseKey'
   then 'provider_capacity'
 end
 where j.state='received' and j.response->>'valid'='false'
   and j.response->>'partialText'='' and j.response->>'usage' is null
   and j.reserved_nano between 1 and app_private.currency_report_request_ceiling(j.stage,j.context);
$$;
notify pgrst,'reload schema';
commit;
