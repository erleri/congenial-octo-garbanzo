begin;
set local search_path=public,extensions,pg_catalog;
select plan(12);

select ok(not has_function_privilege('anon','public.currency_report_worker_status()','execute'),'anonymous cannot read status');
select ok(not has_function_privilege('authenticated','public.record_currency_report_worker_state(jsonb)','execute'),'authenticated cannot record status');
set local role authenticated;
select throws_ok('select public.currency_report_worker_status()','42501','active administrator access required','login without administrator role cannot read');
reset role;

set local role service_role;
select is(public.record_currency_report_worker_state('{"lane":"daily","runId":"900000000001","attempt":1,"status":"running","stage":"startup"}'),true,'record start ahead of work');
select is(public.record_currency_report_worker_state('{"lane":"daily","runId":"900000000001","attempt":1,"status":"failed","stage":"load_fx","code":"unexpected_error"}'),true,'failure before a batch becomes visible');
select is(public.record_currency_report_worker_state('{"lane":"daily","runId":"900000000002","attempt":1,"status":"failed","stage":"load_fx","code":"unexpected_error"}'),true,'record the next occurrence');
select is((select revision from app_private.currency_report_storage_incidents where stage='worker' and reason='daily:load_fx:unexpected_error'),1,'same active reason retains notice version');
select is(public.record_currency_report_worker_state('{"lane":"followup","runId":"900000000003","attempt":1,"status":"finished","stage":"process"}'),true,'followup records its own success');
select ok((select active from app_private.currency_report_storage_incidents where stage='worker' and reason='daily:load_fx:unexpected_error'),'followup does not clear the scheduled failure');
select is(public.record_currency_report_worker_state('{"lane":"daily","runId":"900000000004","attempt":1,"status":"finished","stage":"process"}'),true,'scheduled worker recovery is recorded');
select ok(not (select active from app_private.currency_report_storage_incidents where stage='worker' and reason='daily:load_fx:unexpected_error'),'scheduled worker recovery clears its failure');
select is(public.record_currency_report_worker_state('{"lane":"daily","runId":"900000000003","attempt":2,"status":"failed","stage":"load_fx","code":"unexpected_error"}'),false,'late older result cannot overwrite the newest status');
reset role;
select * from finish();
rollback;
