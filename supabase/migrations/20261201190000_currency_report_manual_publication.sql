begin;

alter table public.currency_report_public_states drop constraint currency_report_public_states_report_kind_check;
alter table public.currency_report_public_states add constraint currency_report_public_states_report_kind_check
  check(report_kind in ('movement','periodic','special'));

-- One public report per currency/date. Only a new special edition can correct a special report.
create function app_private.guard_currency_report_publication_kind() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if (old.report->>'generationMode' = 'manual_special') is true
    and new.report->>'generationMode' is distinct from 'manual_special' then
    raise exception 'special report requires a special correction' using errcode='55000';
  end if;
  return new;
end;
$$;
revoke all on function app_private.guard_currency_report_publication_kind() from public,anon,authenticated,service_role;
create trigger currency_report_publication_kind before update on public.currency_reports
  for each row execute function app_private.guard_currency_report_publication_kind();

create or replace function app_private.preview_manual_currency_report(p_draft_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  draft app_private.currency_report_manual_drafts;
  actor uuid := auth.uid();
  current_report public.currency_reports;
  existing public.currency_report_public_states;
  source_ids jsonb := '{}';
  evidence jsonb := '[]';
  claims jsonb := '[]';
  claim_sources jsonb;
  facts jsonb := '[]';
  series jsonb;
  body jsonb;
  spot numeric;
  spot_imputation text;
  part jsonb;
  source_url text;
  source_id text;
  host text;
  v_public_id text;
  current_id text;
  action text;
begin
  if actor is null or not (select app_private.is_business_plan_admin()) then
    raise exception 'active administrator required' using errcode='42501';
  end if;
  select * into draft from app_private.currency_report_manual_drafts where id=p_draft_id and owner_id=actor;
  if draft.id is null then raise exception 'draft not found' using errcode='P0002'; end if;
  if draft.manuscript::text ~ '([{}][{}])' then
    raise exception 'unresolved manuscript placeholders' using errcode='22023';
  end if;
  v_public_id := 'special-'||draft.id;
  select * into current_report from public.currency_reports where currency=draft.currency and base_date=draft.base_date;
  current_id := current_report.report->>'id';
  select * into existing from public.currency_report_public_states s where s.public_id=v_public_id;
  action := case when existing.public_id is not null then 'published'
    when current_id is null then 'publish'
    when current_report.report->>'generationMode'='manual_special' then 'correct'
    else 'blocked' end;

  if action='published' then
    select candidate into strict body from public.currency_report_runs
      where currency=draft.currency and base_date=draft.base_date
        and rule_version='manual-special/1' and event_binding=v_public_id;
    return jsonb_build_object('action',action,'report',body,'currentId',current_id,'state',existing.state,
      'version',encode(extensions.digest(body::text,'sha256'),'hex'));
  end if;

  for part in select value from jsonb_array_elements(draft.manuscript->'paragraphs') loop
    claim_sources := '[]';
    for source_url in select value from jsonb_array_elements_text(part->'sources') loop
      source_id := source_ids->>source_url;
      if source_id is null then
        source_id := 'source-'||(jsonb_array_length(evidence)+1);
        host := substring(source_url from '^https://([^/?#]+)');
        source_ids := source_ids || jsonb_build_object(source_url,source_id);
        evidence := evidence || jsonb_build_object('id',source_id,'country',draft.currency,'title','공개 출처',
          'publisher',host,'url',source_url,'publishedAt','','eventDate','','period','','collectedAt','','summary','');
      end if;
      if not claim_sources ? source_id then claim_sources := claim_sources || to_jsonb(source_id); end if;
    end loop;
    claims := claims || jsonb_build_object(
      'title','본문 '||(jsonb_array_length(claims)+1),'text',part->>'text','kind','interpretation',
      'factIds','[]'::jsonb,'evidenceIds',claim_sources);
  end loop;

  select rate_value,imputation_method into spot,spot_imputation from public.fx_daily_rates
    where currency=draft.currency and rate_type='LOCAL_PER_USD' and rate_date=draft.base_date
      and status='ok' and rate_value>0 and rate_value<'Infinity'::numeric;
  if spot is not null then
    facts := jsonb_build_array(jsonb_build_object('id','spot','value',spot,
      'label',case when spot_imputation='NONE' then '앱 기준환율' else '앱 기준환율 · 보정값' end));
  end if;
  -- Pin the latest seven actual observations within the report's reference window.
  select coalesce(jsonb_agg(jsonb_build_object('date',rate_date,'value',rate_value) order by rate_date),'[]')
    into series
    from (
      select rate_date,rate_value from public.fx_daily_rates
      where currency=draft.currency and rate_type='LOCAL_PER_USD'
        and rate_date between draft.base_date-30 and draft.base_date
        and status='ok' and imputation_method='NONE' and rate_value>0 and rate_value<'Infinity'::numeric
      order by rate_date desc limit 7
    ) observations;
  body := jsonb_build_object('id',v_public_id,'schemaVersion','currency-report/1','currency',draft.currency,
    'baseDate',draft.base_date,'observedDate',case when spot_imputation='NONE' then draft.base_date end,'publishedAt',null,
    'status','approved','generationMode','manual_special','content',jsonb_build_object(
      'title',draft.manuscript->>'title','summary',draft.manuscript->>'summary','change',claims->0,'drivers',claims-0,
      'implications','[]'::jsonb,'watch','[]'::jsonb,'limitations','[]'::jsonb),
    'facts',facts,'series',series,'evidence',evidence,'limitations','[]'::jsonb);
  return jsonb_build_object('action',action,'report',body,'currentId',current_id,'state',existing.state,
    'version',encode(extensions.digest(jsonb_build_array(body,current_id,current_report.withdrawn_at)::text,'sha256'),'hex'));
end;
$$;

create function app_private.publish_manual_currency_report(p_draft_id uuid,p_version text,p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  draft app_private.currency_report_manual_drafts;
  preview jsonb;
  body jsonb;
  public_id text;
  attempt_number integer;
  run_id uuid;
  actor uuid := auth.uid();
  reviewer_email text := lower(auth.jwt()->>'email');
  published_time timestamptz := clock_timestamp();
  previous_kind text := current_setting('app.fx_report_kind',true);
  previous_revision text := current_setting('app.fx_report_revision',true);
begin
  if actor is null or reviewer_email is null or not (select app_private.is_business_plan_admin()) then
    raise exception 'active administrator required' using errcode='42501';
  end if;
  select * into draft from app_private.currency_report_manual_drafts where id=p_draft_id and owner_id=actor;
  if draft.id is null then raise exception 'draft not found' using errcode='P0002'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(draft.currency||':'||draft.base_date::text,0));
  preview := app_private.preview_manual_currency_report(draft.id);
  body := preview->'report';
  public_id := body->>'id';
  if preview->>'action'='published' then
    return jsonb_build_object('id',public_id,'state',preview->>'state');
  end if;
  if preview->>'action'='blocked' or p_version is distinct from preview->>'version' then
    raise exception 'public report or preview changed; preview again' using errcode='55000';
  end if;
  if preview->>'action'='correct' and nullif(btrim(p_reason),'') is null then
    raise exception 'correction reason required' using errcode='22023';
  end if;
  if char_length(btrim(p_reason))>500 then
    raise exception 'correction reason too long' using errcode='22023';
  end if;

  -- Share the attempt allocator lock with the operating report writer.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('currency_runtime_run:'||draft.currency||':'||draft.base_date::text,0));
  select coalesce(max(attempt),0)+1 into attempt_number from public.currency_report_runs
    where currency=draft.currency and base_date=draft.base_date;
  body := body || jsonb_build_object('publishedAt',published_time);
  insert into public.currency_report_runs(currency,base_date,attempt,rule_version,event_binding,status,packet,candidate,validation)
    values(draft.currency,draft.base_date,attempt_number,'manual-special/1',public_id,'published',
      jsonb_build_object('draftId',draft.id,'editionHash',draft.edition_hash,'previewVersion',p_version),body,
      jsonb_build_object('editorialReview','administrator_confirmed'))
    returning id into run_id;
  insert into public.currency_report_reviews(run_id,decision,reason,reviewer_email)
    values(run_id,'approved',nullif(btrim(p_reason),''),reviewer_email);

  perform set_config('app.fx_report_kind','special',true);
  perform set_config('app.fx_report_revision',case when preview->>'action'='correct' then 'correction' else '' end,true);
  insert into public.currency_reports(currency,base_date,run_id,report,published_at)
    values(draft.currency,draft.base_date,run_id,body,published_time)
    on conflict(currency,base_date) do update set run_id=excluded.run_id,report=excluded.report,
      published_at=excluded.published_at,withdrawn_at=null
    where currency_reports.report->>'id'=preview->>'currentId';
  if not found then raise exception 'public identity changed; preview again' using errcode='55000'; end if;
  perform set_config('app.fx_report_kind',coalesce(previous_kind,''),true);
  perform set_config('app.fx_report_revision',coalesce(previous_revision,''),true);
  return jsonb_build_object('id',public_id,'state','active');
end;
$$;

create function public.preview_manual_currency_report(p_draft_id uuid) returns jsonb
language sql security invoker set search_path='' as $$
  select app_private.preview_manual_currency_report(p_draft_id);
$$;
create function public.publish_manual_currency_report(p_draft_id uuid,p_version text,p_reason text default null) returns jsonb
language sql security invoker set search_path='' as $$
  select app_private.publish_manual_currency_report(p_draft_id,p_version,p_reason);
$$;
revoke all on function app_private.preview_manual_currency_report(uuid),public.preview_manual_currency_report(uuid),
  app_private.publish_manual_currency_report(uuid,text,text),public.publish_manual_currency_report(uuid,text,text)
  from public,anon,authenticated,service_role;
grant execute on function app_private.preview_manual_currency_report(uuid),public.preview_manual_currency_report(uuid),
  app_private.publish_manual_currency_report(uuid,text,text),public.publish_manual_currency_report(uuid,text,text)
  to authenticated;

-- Special editions are public, but do not reset the automatic reporting baseline.
create or replace function public.currency_report_runtime_history(p_currency text) returns jsonb
language sql security invoker set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object('currency',r.currency,'baseDate',r.base_date,'publishedAt',r.published_at,
    'runId',r.run_id,'report',r.report,'runtimeContext',j.context) order by r.published_at desc),'[]')
  from (select * from public.currency_reports where currency=p_currency and withdrawn_at is null
    and report->>'generationMode' is distinct from 'manual_special' order by published_at desc limit 1000) r
  left join app_private.currency_report_runtime_jobs j on j.run_id=r.run_id and j.stage='writer';
$$;

notify pgrst,'reload schema';
commit;
