begin;
set local search_path=public,extensions,pg_catalog;
select plan(7);

select ok(not has_function_privilege('anon','public.inspect_fx_morning_refresh(bigint)','execute'),'anonymous cannot claim recovery');
select ok(not has_function_privilege('authenticated','public.inspect_fx_morning_refresh(bigint)','execute'),'login cannot claim recovery');
select ok(not has_function_privilege('anon','public.fx_morning_refresh_admin()','execute'),'administrator data remains private');
select is(app_private.fx_refresh_observation('2026-12-12T01:00:00Z')->>'status','weekend','Saturday in Seoul is an expected carry day');
select is(app_private.fx_refresh_observation('2099-01-05T00:44:00Z')->>'status','before_check','weekday before 9:45 remains pre-check');
select is(app_private.fx_refresh_observation('2099-01-05T00:45:00Z')->>'status','waiting','weekday 9:45 is the observation window');
select is(app_private.fx_refresh_observation('2099-01-05T01:00:00Z')->>'status','late','weekday 10:00 marks a missing update');

select * from finish();
rollback;
