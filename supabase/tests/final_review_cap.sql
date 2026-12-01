begin;
set local search_path=public,extensions,pg_catalog;
select plan(11);

update app_private.currency_report_runtime_control
set enabled=true,review_enabled=true,writer='sol',monthly_limit_nano=30000000000,per_call_limit_nano=250000000;
insert into app_private.currency_report_operating_policies(binding,policy)
values(repeat('a',64),'{"state":"operator_configured","limits":{"perCallUsd":0.25}}');
insert into app_private.currency_report_operating_batches(batch_key,policy_revision,owner_id,state,lease_until,budget_nano,max_calls,payload)
select repeat('b',64),revision,'72000000-0000-0000-0000-000000000001','running',clock_timestamp()+interval '5 minutes',7000000000,60,'{}'
from app_private.currency_report_operating_policies where binding=repeat('a',64);
insert into app_private.currency_report_operating_cases(case_key,case_id,currency,material_hash,batch_key,state)
values(repeat('c',64),repeat('d',64),'BRL',repeat('e',64),repeat('b',64),'running');
insert into app_private.currency_report_runtime_jobs
 (id,task_key,currency,base_date,stage,state,request_hash,context,response,reserved_nano,actual_nano,cost_state,control_revision)
select '72000000-0000-0000-0000-000000000002',repeat('f',64),'BRL','2026-11-29','writer','received',repeat('0',64),
 '{"task":{}}','{"valid":true}',250000000,30000000,'confirmed',revision from app_private.currency_report_runtime_control;
insert into app_private.currency_report_runtime_jobs
 (id,task_key,currency,base_date,stage,state,request_hash,context,response,reserved_nano,actual_nano,cost_state,control_revision)
select '72000000-0000-0000-0000-000000000003',repeat('1',64),'BRL','2026-11-29','writer','received',repeat('2',64),
 '{"purpose":"original_source_review"}','{"valid":true}',250000000,20000000,'confirmed',revision from app_private.currency_report_runtime_control;

create function pg_temp.review_reserve(amount bigint, stage text default 'reviewer', extra jsonb default '{}',
 parent uuid default '72000000-0000-0000-0000-000000000002') returns jsonb language sql as $$
 select public.reserve_currency_report_runtime(repeat('3',64),'BRL','2026-11-29',stage,repeat('4',64),
  jsonb_build_object('task','{}'::jsonb,'requestStage','final_report_review','writer','sol','operatingBatchKey',repeat('b',64),
   'operatingCaseKey',repeat('c',64),'operatingOwner','72000000-0000-0000-0000-000000000001')||extra,
  amount,(select revision from app_private.currency_report_runtime_control),parent);
$$;

select is(pg_temp.review_reserve(250000001)->>'reason','operating_per_call_budget_hold','prior cap before activation');
update app_private.currency_report_runtime_control set final_review_limit_nano=300000000;
select is(pg_temp.review_reserve(250000001,'writer')->>'reason','operating_per_call_budget_hold','writer is still capped');
select is(pg_temp.review_reserve(250000001,'reviewer','{"purpose":"original_source_review"}',
 '72000000-0000-0000-0000-000000000003')->>'reason','operating_per_call_budget_hold','source verification is still capped');
select is(pg_temp.review_reserve(250000001,'reviewer','{}','72000000-0000-0000-0000-000000000003')->>'reason',
 'operating_per_call_budget_hold','source comparison cannot claim the final review profile');
select is(pg_temp.review_reserve(300000001)->>'reason','operating_per_call_budget_hold','maximum final review reservation');
update app_private.currency_report_operating_batches set budget_nano=299999999 where batch_key=repeat('b',64);
select is(pg_temp.review_reserve(300000000)->>'reason','operating_batch_budget_hold','execution budget is still enforced');
update app_private.currency_report_operating_batches set budget_nano=7000000000 where batch_key=repeat('b',64);
update app_private.currency_report_runtime_control set monthly_limit_nano=349999999;
select is(pg_temp.review_reserve(300000000)->>'reason','monthly_budget_hold','monthly budget is still enforced');
update app_private.currency_report_runtime_control set monthly_limit_nano=30000000000;
select is(pg_temp.review_reserve(300000000)->>'reserved','true','approved final review can reserve 30 cents');
select is((select reserved_nano from app_private.currency_report_runtime_jobs where task_key=repeat('3',64)),300000000::bigint,
 'records the exact reservation');
update app_private.currency_report_runtime_jobs set state='received',cost_state='unknown',
 response_id='gen-final-review-cap-test',response='{"valid":false,"partialText":"","providerError":{"code":429},"errors":["provider_stream_error"]}'
where task_key=repeat('3',64);
update app_private.currency_report_runtime_control set final_review_limit_nano=null;
select is((select app_private.runtime_terminal_cost_evidence(j) from app_private.currency_report_runtime_jobs j where task_key=repeat('3',64)),
 'rate_limit','a qualifying terminal receipt stays eligible for accounting recovery after lowering the live cap');
select ok(not has_function_privilege('authenticated','app_private.currency_report_runtime_call_limit(text,uuid,jsonb)','EXECUTE'),
 'client role cannot query the server control');

select * from finish();
rollback;
