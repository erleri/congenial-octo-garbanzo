begin;

create table app_private.fx_refresh_recovery_days (
  business_date date primary key,
  claimed_at timestamptz not null default now(),
  monitor_run_id bigint not null
);
alter table app_private.fx_refresh_recovery_days enable row level security;
revoke all on app_private.fx_refresh_recovery_days from public,anon,authenticated;
grant select,insert on app_private.fx_refresh_recovery_days to service_role;

create function app_private.fx_refresh_observation(p_checked_at timestamptz) returns jsonb
language sql stable security invoker set search_path='' as $$
  with clock as (
    select p_checked_at at time zone 'Asia/Seoul' as kst
  ), data as (
    select s.base_date,s.fetched_at,s.updated_at,s.load_status from public.fx_dataset_state s where s.dataset_key='primary'
  ), observations as (
    select count(*) filter(where r.imputation_method='NONE' and r.source<>'IMPUTED') as observed,
      count(*) filter(where r.imputation_method='NONE' and r.source<>'IMPUTED' and r.currency in ('BRL','MXN','COP','CLP')) as first_bulletin_observed,
      count(*) filter(where r.imputation_method='FFILL') as carried
    from public.fx_daily_rates r cross join clock
    where r.rate_date=clock.kst::date and r.rate_type='LOCAL_PER_USD'
      and r.currency in ('BRL','MXN','COP','PEN','CLP','ARS') and r.rate_value is not null
  )
  select jsonb_build_object('checkedAt',p_checked_at,'date',clock.kst::date,'baseDate',data.base_date,
    'fetchedAt',data.fetched_at,'syncedAt',data.updated_at,'observed',observations.observed,'carried',observations.carried,
    'status',case
      when extract(isodow from clock.kst)>5 then 'weekend'
      when data.load_status='ready' and data.base_date=clock.kst::date and data.fetched_at<=p_checked_at and data.updated_at<=p_checked_at
        then case when observations.observed+observations.carried<6 then 'partial_data'
             when observations.observed=0 then 'carried_only'
             when observations.first_bulletin_observed<4 then 'partial_carry' else 'ready' end
      when clock.kst::time<time '09:45' then 'before_check'
      when clock.kst::time<time '10:00' then 'waiting'
      else 'late'
    end)
  from clock cross join observations left join data on true;
$$;
revoke all on function app_private.fx_refresh_observation(timestamptz) from public,anon,authenticated;
grant execute on function app_private.fx_refresh_observation(timestamptz) to service_role;

create function public.inspect_fx_morning_refresh(p_claim_run bigint default null) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
 observed jsonb:=app_private.fx_refresh_observation(now());
 checked_kst timestamp:=now() at time zone 'Asia/Seoul';
 incident_id text:=encode(sha256(convert_to('morning-fx-refresh:late','UTF8')),'hex');
 claimed boolean;
begin
 if p_claim_run is not null and p_claim_run not between 1 and 999999999999999 then raise exception 'invalid workflow run';end if;
 if p_claim_run is not null and observed->>'status'='late' and checked_kst::time between time '10:00' and time '12:00' then
   insert into app_private.fx_refresh_recovery_days(business_date,monitor_run_id)
   values(checked_kst::date,p_claim_run) on conflict do nothing returning true into claimed;
 end if;
 if observed->>'status'='ready' then
  update app_private.currency_report_storage_incidents set active=false,resolved_at=now(),last_seen=now(),revision=revision+1
   where id=incident_id and active;
 elsif observed->>'status' in ('late','partial_data','carried_only','partial_carry') and checked_kst::time>=time '10:00'
       and extract(isodow from checked_kst)<6 then
  insert into app_private.currency_report_storage_incidents as i (id,stage,reason,stats)
   values(incident_id,'worker','fx_refresh:dataset:morning_update_late',jsonb_build_object('checkedAt',now(),'baseDate',observed->'baseDate'))
  on conflict(id) do update set active=true,last_seen=now(),resolved_at=null,stats=excluded.stats,
   occurrences=i.occurrences+1,revision=i.revision+case when i.active then 0 else 1 end;
 end if;
 return observed||jsonb_build_object('recoveryClaimed',coalesce(claimed,false));
end;$$;
revoke all on function public.inspect_fx_morning_refresh(bigint) from public,anon,authenticated;
grant execute on function public.inspect_fx_morning_refresh(bigint) to service_role;

create function app_private.fx_morning_refresh_admin() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 if (select auth.uid()) is null or not (select app_private.is_business_plan_admin()) then raise insufficient_privilege;end if;
 return app_private.fx_refresh_observation(now());
end;$$;
revoke all on function app_private.fx_morning_refresh_admin() from public,anon,service_role;
grant execute on function app_private.fx_morning_refresh_admin() to authenticated;
create function public.fx_morning_refresh_admin() returns jsonb
language sql stable security invoker set search_path='' as $$ select app_private.fx_morning_refresh_admin(); $$;
revoke all on function public.fx_morning_refresh_admin() from public,anon,service_role;
grant execute on function public.fx_morning_refresh_admin() to authenticated;

create or replace function app_private.currency_report_review_items_before_recovery()
returns table(kind text,id text,version text,currency text,base_date date,title text,summary text,reason text,created_at timestamptz,target_id text)
language sql stable security invoker set search_path='' as $$
 select * from app_private.currency_report_review_items_before_storage()
 union all
 select 'incident',i.id,encode(sha256(convert_to(i.id||':'||i.revision,'UTF8')),'hex'),null::text,null::date,
 case when i.reason='fx_refresh:dataset:morning_update_late' then '오전 환율 갱신 확인'
      when i.stage='worker' then '자동 리포트 작업 중단'
      when i.stage='runtime' then '리포트 집필 입력·재개 기술 장애'
      when i.stage='endpoint' then '모델 처리 전 기술 보류'
      else '자동 리포트 입력 저장·복원 확인' end,
 case when i.reason='fx_refresh:dataset:morning_update_late' then '오늘 환율 자료 저장 상태를 관리자 화면에서 확인해 주세요.'
      when i.stage='worker' then '관리자 연결·수집 상태에서 실패 단계와 실행 기록을 확인해 주세요.'
      else '기술 장애로 새 리포트 처리가 중단됐습니다. 기존 공개 리포트와 환율은 유지됩니다.' end,
 case when i.reason='fx_refresh:dataset:morning_update_late' then '오전 기준 시각 이후 자료 저장 또는 하나은행 최초 고시를 확인해 주세요.'
      when i.stage='worker' then i.reason||' · 실행 #'||coalesce(i.stats->>'runId','')
      else i.stage||' · '||i.reason end,i.first_seen,i.id
 from app_private.currency_report_storage_incidents i where i.active;
$$;

-- Production and local Supabase preload pg_cron. Databases without it retain
-- the administrator status and GitHub observer without adding an extension.
do $cron_setup$
declare
 clock_zone text:=pg_catalog.current_setting('cron.timezone',true);
begin
 if current_database()=pg_catalog.current_setting('cron.database_name',true)
  and clock_zone in ('UTC','GMT','Etc/UTC')
  and exists(select 1 from pg_available_extensions where name='pg_cron') then
   create extension if not exists pg_cron with schema pg_catalog;
   perform cron.schedule('latamfx-fx-morning-observe','45 0 * * 1-5','select public.inspect_fx_morning_refresh()');
   perform cron.schedule('latamfx-fx-morning-alert','0 1 * * 1-5','select public.inspect_fx_morning_refresh()');
 end if;
end;
$cron_setup$;

commit;
