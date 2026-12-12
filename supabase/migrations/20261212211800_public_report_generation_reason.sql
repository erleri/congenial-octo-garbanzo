begin;

-- Project only the saved decision of an approved, currently public report.
-- The report JSON, source evidence and review packet stay in their original stores.
create function app_private.public_report_generation_reason(p_public_id text) returns jsonb
language sql stable security definer set search_path='' as $$
 select case when jsonb_typeof(r.validation->'generationReason')='object' then
  jsonb_strip_nulls(jsonb_build_object(
   'purpose',case when r.validation->'generationReason'->>'purpose' in ('initial','market','periodic','policy') then r.validation->'generationReason'->>'purpose' end,
   'anchorBaseDate',case when r.validation->'generationReason'->>'anchorBaseDate' ~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}$' then r.validation->'generationReason'->>'anchorBaseDate' end,
   'comparisonDate',case when r.validation#>>'{generationReason,comparison,date}' ~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}$' then r.validation#>>'{generationReason,comparison,date}' end,
   'periodicDueDate',case when r.validation->'generationReason'->>'periodicDueDate' ~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}$' then r.validation->'generationReason'->>'periodicDueDate' end,
   'cumulativePct',case when jsonb_typeof(r.validation->'generationReason'->'cumulativePct')='number' then r.validation->'generationReason'->'cumulativePct' end,
   'thresholdPct',case when jsonb_typeof(r.validation->'generationReason'->'thresholdPct')='number' then r.validation->'generationReason'->'thresholdPct' end,
   'cumulativeTrigger',exists(
    select 1 from app_private.currency_report_runtime_jobs j
    where j.run_id=r.id and j.stage='writer' and j.context#>>'{task,currency}'=s.currency
      and jsonb_typeof(j.context#>'{task,cadence,triggers}')='array'
      and (j.context#>'{task,cadence,triggers}') ? 'cumulative')
  )) end
 from public.currency_report_public_states s
 join public.currency_reports p on p.currency=s.currency and p.base_date=s.base_date and p.report->>'id'=s.public_id and p.withdrawn_at is null
 join public.currency_report_runs r on r.id=p.run_id and r.status='published'
 where s.public_id=p_public_id and s.state='active' and not s.test_only
   and p.report->>'status'='approved' and coalesce(p.report->>'testOnly','false')='false'
   and exists(select 1 from public.currency_report_reviews v where v.run_id=r.id and v.decision='approved');
$$;
revoke all on function app_private.public_report_generation_reason(text) from public;
grant execute on function app_private.public_report_generation_reason(text) to anon,authenticated,service_role;

create function public.currency_report_public_reason(p_public_id text) returns jsonb
language sql stable security invoker set search_path=''
return app_private.public_report_generation_reason(p_public_id);
revoke all on function public.currency_report_public_reason(text) from public;
grant execute on function public.currency_report_public_reason(text) to anon,authenticated,service_role;

create or replace function public.resolve_currency_report(p_currency text,p_date date default null,p_public_id text default null,p_include_test boolean default false)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare s public.currency_report_public_states; replacement jsonb; body jsonb;
begin
 if p_public_id is not null then
  select * into s from public.currency_report_public_states where public_id=p_public_id
   and currency=p_currency and (p_date is null or base_date=p_date) and (p_include_test or not test_only);
 else
  select t.* into s from public.currency_report_public_states t
   where t.currency=p_currency and t.base_date=p_date and (p_include_test or not t.test_only)
   order by (t.state='active') desc,t.state_version desc limit 1;
 end if;
 if s.public_id is null then return jsonb_build_object('state','not_found'); end if;
 if s.state='active' then
  select report into body from public.currency_reports where currency=s.currency and base_date=s.base_date
   and report->>'id'=s.public_id and withdrawn_at is null;
  if body is null then raise exception 'public state/body mismatch'; end if;
 else
  select jsonb_build_object('id',x.public_id,'currency',x.currency,'baseDate',x.base_date) into replacement
   from public.currency_report_public_states x where x.currency=s.currency and x.base_date=s.base_date
    and x.state='active' and (p_include_test or not x.test_only);
 end if;
 return jsonb_build_object('state',s.state,'id',s.public_id,'currency',s.currency,'baseDate',s.base_date,
  'version',s.state_version,'publishedAt',s.published_at,'changedAt',s.changed_at,'revisionKind',s.revision_kind,
  'reportKind',s.report_kind,'replacement',replacement,'report',body,
  'generationReason',case when s.state='active' and not s.test_only then public.currency_report_public_reason(s.public_id) end);
end $$;

commit;
