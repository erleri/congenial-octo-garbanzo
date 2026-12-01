begin;

create table app_private.currency_report_saved_review_history (
  run_id uuid primary key references public.currency_report_runs(id),
  review_job_id uuid not null unique references app_private.currency_report_runtime_jobs(id),
  previous_validation jsonb not null,
  previous_cost jsonb not null,
  previous_manifest_hash text not null,
  completed_at timestamptz not null default clock_timestamp()
);
alter table app_private.currency_report_saved_review_history enable row level security;
revoke all on app_private.currency_report_saved_review_history from public, anon, authenticated, service_role;

create function app_private.saved_review_seal(r public.currency_report_runs) returns text
language sql immutable set search_path='' as $$
  select encode(extensions.digest(jsonb_build_array(r.id,r.status,r.packet,r.candidate,r.validation,r.cost)::text,'sha256'),'hex');
$$;

create function public.load_currency_report_saved_review(p_run_id uuid) returns jsonb
language sql security invoker set search_path='' as $$
  select jsonb_build_object('run',to_jsonb(r)-'packet','writer',to_jsonb(w),'seal',app_private.saved_review_seal(r))
  from public.currency_report_runs r
  join app_private.currency_report_runtime_jobs w on w.run_id=r.id and w.stage='writer'
  join public.currency_report_storage_receipts s on s.run_id=r.id
  where r.id=p_run_id and r.status='pending_review' and r.storage_required
   and r.validation->>'contentReview'='unverified' and r.cost->>'reviewReason'='runtime_review_budget_hold'
   and w.state='finished' and w.cost_state='confirmed' and w.actual_nano<=w.reserved_nano
   and s.candidate_digest=encode(extensions.digest(r.candidate::text,'sha256'),'hex')
   and s.packet_digest=encode(extensions.digest(r.packet::text,'sha256'),'hex')
   and s.validation_digest=encode(extensions.digest(r.validation::text,'sha256'),'hex')
   and not exists(select 1 from app_private.currency_report_runtime_jobs j where j.parent_id=w.id
     and j.context->>'savedReviewRunId' is distinct from r.id::text);
$$;

create function app_private.reserve_saved_review(p_run_id uuid,p_seal text,p_task_key text,p_request_hash text,
  p_context jsonb,p_reserved_nano bigint,p_revision bigint) returns jsonb
language plpgsql security definer set search_path='' as $$
declare r public.currency_report_runs; w app_private.currency_report_runtime_jobs; outcome jsonb;
begin
  perform 1 from app_private.currency_report_runtime_control where singleton for update;
  select * into r from public.currency_report_runs where id=p_run_id for update;
  if p_seal is null or p_seal is distinct from app_private.saved_review_seal(r)
    or p_context->>'savedReviewRunId' is distinct from p_run_id::text
    or p_context->>'savedReviewSeal' is distinct from p_seal
    or public.load_currency_report_saved_review(p_run_id) is null then
    return jsonb_build_object('reserved',false,'reason','saved_review_changed');
  end if;
  select * into strict w from app_private.currency_report_runtime_jobs where run_id=p_run_id and stage='writer' for update;
  if exists(select 1 from app_private.currency_report_runtime_jobs where parent_id=w.id) then
    return jsonb_build_object('reserved',false,'reason','existing_review_request');
  end if;
  -- The generic reservation validates a received writer. The state change is
  -- transaction-local and is reverted before returning, including on errors.
  update app_private.currency_report_runtime_jobs set state='received' where id=w.id;
  outcome:=public.reserve_currency_report_runtime(p_task_key,w.currency,w.base_date,'reviewer',p_request_hash,
    p_context,p_reserved_nano,p_revision,w.id);
  update app_private.currency_report_runtime_jobs set state='finished' where id=w.id;
  return outcome;
end;$$;

create function public.reserve_currency_report_saved_review(p_run_id uuid,p_seal text,p_task_key text,p_request_hash text,
  p_context jsonb,p_reserved_nano bigint,p_revision bigint) returns jsonb
language sql security invoker set search_path='' as $$
  select app_private.reserve_saved_review(p_run_id,p_seal,p_task_key,p_request_hash,p_context,p_reserved_nano,p_revision);
$$;

create function app_private.begin_saved_review(p_run_id uuid,p_seal text,p_id uuid,p_hash text) returns boolean
language plpgsql security definer set search_path='' as $$
declare r public.currency_report_runs; j app_private.currency_report_runtime_jobs;
begin
  perform 1 from app_private.currency_report_runtime_control where singleton for update;
  select * into r from public.currency_report_runs where id=p_run_id for update;
  select * into j from app_private.currency_report_runtime_jobs where id=p_id for update;
  if j.context->>'savedReviewRunId' is distinct from p_run_id::text or j.request_hash is distinct from p_hash
     or j.context->>'savedReviewSeal' is distinct from p_seal or j.state is distinct from 'reserved' then return false; end if;
  if p_seal is null or p_seal is distinct from app_private.saved_review_seal(r)
     or public.load_currency_report_saved_review(p_run_id) is null then
    update app_private.currency_report_runtime_jobs set state='cancelled',cost_state='confirmed',actual_nano=0 where id=p_id;
    return false;
  end if;
  return public.begin_currency_report_runtime(p_id,p_hash);
end;$$;

create function public.begin_currency_report_saved_review(p_run_id uuid,p_seal text,p_id uuid,p_hash text) returns boolean
language sql security invoker set search_path='' as $$select app_private.begin_saved_review(p_run_id,p_seal,p_id,p_hash);$$;

create function app_private.finish_saved_review(p_run_id uuid,p_seal text,p_id uuid,p_validation jsonb,p_cost jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare r public.currency_report_runs; j app_private.currency_report_runtime_jobs; w app_private.currency_report_runtime_jobs;
  s public.currency_report_storage_receipts; v_validation jsonb; v_amount jsonb;
begin
  select * into r from public.currency_report_runs where id=p_run_id for update;
  select * into j from app_private.currency_report_runtime_jobs where id=p_id for update;
  if j.state='finished' and j.run_id=p_run_id and exists(select 1 from app_private.currency_report_saved_review_history
      where run_id=p_run_id and review_job_id=p_id) then return p_run_id; end if;
  if j.stage is distinct from 'reviewer' or j.state is distinct from 'received' or j.cost_state is distinct from 'confirmed'
     or j.actual_nano>j.reserved_nano or p_seal is null or j.context->>'savedReviewSeal' is distinct from p_seal
     or j.context->>'savedReviewRunId' is distinct from p_run_id::text or p_seal is distinct from app_private.saved_review_seal(r)
     or public.load_currency_report_saved_review(p_run_id) is null then
    raise exception 'saved review record changed' using errcode='55000';
  end if;
  select * into strict w from app_private.currency_report_runtime_jobs where id=j.parent_id and run_id=p_run_id and stage='writer';
  select * into strict s from public.currency_report_storage_receipts where run_id=p_run_id for update;
  if p_validation->>'publicationApproved' is distinct from 'false' or
     (p_validation->>'contentReview'='passed' and (j.response->>'valid' is distinct from 'true'
       or p_validation->>'reviewOrigin' is distinct from 'agent' or p_validation->'review' is null
       or p_validation->>'synthetic'='true')) then
    raise exception 'stored independent review required' using errcode='55000';
  end if;
  v_validation:=r.validation||p_validation;
  v_amount:=r.cost||p_cost||jsonb_build_object('costUsd',(w.actual_nano+j.actual_nano)/1e9,
    'confirmedUsd',(w.actual_nano+j.actual_nano)/1e9,'writerCostUsd',w.actual_nano/1e9,'reviewCostUsd',j.actual_nano/1e9);
  insert into app_private.currency_report_saved_review_history(run_id,review_job_id,previous_validation,previous_cost,previous_manifest_hash)
    values(p_run_id,p_id,r.validation,r.cost,s.manifest_hash);
  update public.currency_report_runs set validation=v_validation,cost=v_amount where id=p_run_id;
  update public.currency_report_storage_receipts set validation_digest=encode(extensions.digest(v_validation::text,'sha256'),'hex'),
    manifest_hash=encode(extensions.digest(s.manifest_hash||j.context::text||j.response::text,'sha256'),'hex') where run_id=p_run_id;
  update app_private.currency_report_runtime_jobs set state='finished',run_id=p_run_id where id=p_id;
  return p_run_id;
end;$$;

create function public.finish_currency_report_saved_review(p_run_id uuid,p_seal text,p_id uuid,p_validation jsonb,p_cost jsonb) returns uuid
language sql security invoker set search_path='' as $$select app_private.finish_saved_review(p_run_id,p_seal,p_id,p_validation,p_cost);$$;

revoke all on function app_private.saved_review_seal(public.currency_report_runs),
  public.load_currency_report_saved_review(uuid),
  app_private.reserve_saved_review(uuid,text,text,text,jsonb,bigint,bigint),
  public.reserve_currency_report_saved_review(uuid,text,text,text,jsonb,bigint,bigint),
  app_private.begin_saved_review(uuid,text,uuid,text), public.begin_currency_report_saved_review(uuid,text,uuid,text),
  app_private.finish_saved_review(uuid,text,uuid,jsonb,jsonb), public.finish_currency_report_saved_review(uuid,text,uuid,jsonb,jsonb)
  from public,anon,authenticated;
grant execute on function app_private.saved_review_seal(public.currency_report_runs),
  public.load_currency_report_saved_review(uuid),
  app_private.reserve_saved_review(uuid,text,text,text,jsonb,bigint,bigint),
  public.reserve_currency_report_saved_review(uuid,text,text,text,jsonb,bigint,bigint),
  app_private.begin_saved_review(uuid,text,uuid,text), public.begin_currency_report_saved_review(uuid,text,uuid,text),
  app_private.finish_saved_review(uuid,text,uuid,jsonb,jsonb), public.finish_currency_report_saved_review(uuid,text,uuid,jsonb,jsonb)
  to service_role;
notify pgrst,'reload schema';
commit;
