begin;

create table app_private.currency_report_worker_health (
 lane text primary key check (lane in ('daily','followup','saved_review')),
 run_id bigint not null,
 attempt integer not null,
 status text not null,
 stage text not null,
 code text,
 started_at timestamptz not null,
 updated_at timestamptz not null,
 last_finished_at timestamptz
);
alter table app_private.currency_report_worker_health enable row level security;
revoke all on app_private.currency_report_worker_health from public,anon,authenticated;
grant select,insert,update on app_private.currency_report_worker_health to service_role;

alter table app_private.currency_report_storage_incidents drop constraint currency_report_storage_incidents_stage_check;
alter table app_private.currency_report_storage_incidents add constraint currency_report_storage_incidents_stage_check
 check(stage in ('preflight','write','restore','link','endpoint','runtime','worker'));

create function public.record_currency_report_worker_state(p_event jsonb) returns boolean
language plpgsql security invoker set search_path='' as $$
declare
 lane_name text:=p_event->>'lane';
 job_number bigint:=(p_event->>'runId')::bigint;
 job_attempt integer:=(p_event->>'attempt')::integer;
 job_status text:=p_event->>'status';
 job_stage text:=p_event->>'stage';
 job_code text:=p_event->>'code';
 incident_reason text;
 stored boolean;
 stages text[]:=array['startup','configuration','connect','load_fx','load_policy','reconcile','collect','restore','freeze','process','saved_review'];
begin
 if lane_name is null or lane_name not in ('daily','followup','saved_review')
  or job_number is null or job_number not between 1 and 999999999999999
  or job_attempt is null or job_attempt not between 1 and 999999
  or job_status is null or job_status not in ('running','finished','waiting','attention','failed')
  or job_stage is null or not (job_stage=any(stages))
  or (job_code is null)<>(job_status in ('running','finished','waiting'))
  or (job_code is not null and job_code not in ('failure','action_required','unexpected_error','database_unavailable','database_operation_failed',
       'input_file_unavailable','missing_service_key','invalid_store_destination','input_invalid','setup_failed'))
 then raise exception 'invalid report worker event' using errcode='22023';end if;

 insert into app_private.currency_report_worker_health as h
  (lane,run_id,attempt,status,stage,code,started_at,updated_at,last_finished_at)
 values(lane_name,job_number,job_attempt,job_status,job_stage,job_code,now(),now(),case when job_status='finished' then now() end)
 on conflict(lane) do update set
  run_id=excluded.run_id,attempt=excluded.attempt,status=excluded.status,stage=excluded.stage,code=excluded.code,
  started_at=case when (excluded.run_id,excluded.attempt)=(h.run_id,h.attempt) then h.started_at else excluded.started_at end,
  updated_at=excluded.updated_at,last_finished_at=coalesce(excluded.last_finished_at,h.last_finished_at)
 where (excluded.run_id,excluded.attempt)>(h.run_id,h.attempt)
  or ((excluded.run_id,excluded.attempt)=(h.run_id,h.attempt) and h.status='running' and excluded.status<>'running')
 returning true into stored;
 if stored is distinct from true then return false;end if;

 if job_status='finished' then
  update app_private.currency_report_storage_incidents
   set active=false,resolved_at=now(),last_seen=now(),revision=revision+1
   where stage='worker' and active and split_part(reason,':',1)=lane_name
    and array_position(stages,split_part(reason,':',2))<=array_position(stages,job_stage);
 elsif job_status='failed' then
  incident_reason:=lane_name||':'||job_stage||':'||job_code;
  insert into app_private.currency_report_storage_incidents as i (id,stage,reason,stats)
  values(encode(sha256(convert_to('report-worker:'||incident_reason,'UTF8')),'hex'),'worker',incident_reason,jsonb_build_object('runId',job_number::text))
  on conflict(id) do update set active=true,last_seen=now(),resolved_at=null,stats=excluded.stats,
   occurrences=i.occurrences+1,revision=i.revision+case when i.active then 0 else 1 end;
 end if;
 return true;
end;$$;
revoke all on function public.record_currency_report_worker_state(jsonb) from public,anon,authenticated;
grant execute on function public.record_currency_report_worker_state(jsonb) to service_role;

create function app_private.currency_report_worker_status() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 if (select auth.uid()) is null or not (select app_private.is_business_plan_admin()) then
  raise exception 'active administrator access required' using errcode='42501';
 end if;
 return (select coalesce(jsonb_agg(jsonb_build_object(
  'lane',lane,'runId',run_id::text,'attempt',attempt,'status',status,'stage',stage,'code',code,
  'startedAt',started_at,'updatedAt',updated_at,'lastFinishedAt',last_finished_at) order by lane),'[]'::jsonb)
  from app_private.currency_report_worker_health);
end;$$;
revoke all on function app_private.currency_report_worker_status() from public,anon,service_role;
grant execute on function app_private.currency_report_worker_status() to authenticated;

create function public.currency_report_worker_status() returns jsonb
language sql stable security invoker set search_path='' as $$select app_private.currency_report_worker_status();$$;
revoke all on function public.currency_report_worker_status() from public,anon,service_role;
grant execute on function public.currency_report_worker_status() to authenticated;

create or replace function app_private.currency_report_review_items_before_recovery()
returns table(kind text,id text,version text,currency text,base_date date,title text,summary text,reason text,created_at timestamptz,target_id text)
language sql stable security invoker set search_path='' as $$
 select * from app_private.currency_report_review_items_before_storage()
 union all
 select 'incident',i.id,encode(sha256(convert_to(i.id||':'||i.revision,'UTF8')),'hex'),null::text,null::date,
 case when i.stage='worker' then '자동 리포트 작업 중단'
      when i.stage='runtime' then '리포트 집필 입력·재개 기술 장애'
      when i.stage='endpoint' then '모델 처리 전 기술 보류'
      else '자동 리포트 입력 저장·복원 확인' end,
 case when i.stage='worker' then '관리자 연결·수집 상태에서 실패 단계와 실행 기록을 확인해 주세요.'
      else '기술 장애로 새 리포트 처리가 중단됐습니다. 기존 공개 리포트와 환율은 유지됩니다.' end,
 case when i.stage='worker' then i.reason||' · 실행 #'||coalesce(i.stats->>'runId','')
      else i.stage||' · '||i.reason end,i.first_seen,i.id
 from app_private.currency_report_storage_incidents i where i.active;
$$;

commit;
