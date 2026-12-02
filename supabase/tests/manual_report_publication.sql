begin;
set local search_path=public,extensions,pg_catalog;
select plan(8);

insert into public.business_plan_admins(email) values ('special-editor@example.org');
insert into public.fx_daily_rates(rate_date,currency,rate_type,rate_value,status,source,imputation_method)
values ('1999-12-29','BRL','LOCAL_PER_USD', 1.80,'ok','API','NONE'),
       ('1999-12-30','BRL','LOCAL_PER_USD', 1.81,'ok','API','NONE'),
       ('1999-12-31','BRL','LOCAL_PER_USD', 1.81,'ok','IMPUTED','FFILL');

set local role authenticated;
select set_config('request.jwt.claims',
 '{"sub":"9adb6bdf-0c75-406a-8ef1-98794b1ee9d2","email":"special-editor@example.org"}',true);
do $$
declare draft uuid; next_draft uuid; p jsonb; result jsonb; first_id text; first_run uuid; revised_id text;
 manuscript jsonb:='{"title":"Fixture special","summary":"A manually finalized introduction.","paragraphs":[{"text":"First paragraph with two sources.","sources":["https://example.org/one","https://example.org/two"]},{"text":"Second paragraph.","sources":["https://example.org/one"]}]}';
begin
 draft:=(public.save_manual_currency_report_draft('BRL','1999-12-30',manuscript)->>'id')::uuid;
 p:=public.preview_manual_currency_report(draft);
 assert p->>'action'='publish' and p->'report'->'facts'->0->>'value'='1.81';
 assert p->'report'->'series' = '[{"date":"1999-12-29","value":1.80},{"date":"1999-12-30","value":1.81}]'::jsonb;
 assert p->'report'->'content'->'change'->>'text'='First paragraph with two sources.';
 assert jsonb_array_length(p->'report'->'evidence')=2;
 assert public.resolve_currency_report('BRL','1999-12-30')->>'state'='not_found';
 begin
  perform public.publish_manual_currency_report(draft,repeat('a',64));
  raise exception 'unreviewed preview accepted';
 exception when sqlstate '55000' then null;
 end;
 perform set_config('request.jwt.claims','{"sub":"5520532c-a4d3-4da8-b22d-1251bd69eebf","email":"viewer@example.org"}',true);
 begin
  perform public.publish_manual_currency_report(draft,p->>'version');
  raise exception 'non-admin publication accepted';
 exception when insufficient_privilege then null;
 end;
 perform set_config('request.jwt.claims','{"sub":"9adb6bdf-0c75-406a-8ef1-98794b1ee9d2","email":"special-editor@example.org"}',true);
 result:=public.publish_manual_currency_report(draft,p->>'version');
 first_id:=result->>'id';
 assert public.publish_manual_currency_report(draft,p->>'version')->>'id'=first_id;
 assert (select count(*) from public.currency_report_summaries where public_id=first_id and report_kind='special')=1;
 assert ((public.resolve_currency_report('BRL','1999-12-30',first_id)->'report') - 'publishedAt'::text)
   = ((p->'report') - 'publishedAt'::text);
 select run_id into strict first_run from public.currency_reports where report->>'id'=first_id;
 assert (select cost='{}'::jsonb from public.currency_report_runs where id=first_run);
 assert (select count(*) from public.currency_report_reviews where run_id=first_run and decision='approved')=1;

 next_draft:=(public.save_manual_currency_report_draft('BRL','1999-12-30',manuscript||'{"title":"Corrected fixture"}',draft)->>'id')::uuid;
 p:=public.preview_manual_currency_report(next_draft);
 assert p->>'action'='correct';
 result:=public.publish_manual_currency_report(next_draft,p->>'version','Verify a factual correction.');
 revised_id:=result->>'id';
 assert revised_id<>first_id;
 assert public.resolve_currency_report('BRL','1999-12-30',first_id)->>'state'='superseded';
 assert public.resolve_currency_report('BRL','1999-12-30',first_id)->'replacement'->>'id'=revised_id;
 assert public.resolve_currency_report('BRL','1999-12-30',revised_id)->>'revisionKind'='correction';
 perform set_config('test.special_corrected_draft',next_draft::text,true);
end $$;
reset role;
select pass('Preview is private, bound to the exact edition, and idempotent. Explicit correction preserves history.');

set local role anon;
do $$
begin
 assert not has_function_privilege(current_user,'public.preview_manual_currency_report(uuid)','execute');
 assert not has_function_privilege(current_user,'public.publish_manual_currency_report(uuid,text,text)','execute');
 assert (select count(*) from public.currency_report_summaries where currency='BRL' and base_date='1999-12-30' and report_kind='special')=1;
end $$;
reset role;
select pass('Anonymous readers can see the public summary but cannot access preview or publication.');

set local role service_role;
do $$
begin
 assert not exists(select 1 from jsonb_array_elements(public.currency_report_runtime_history('BRL')) x
   where x->'report'->>'generationMode'='manual_special');
end $$;
reset role;
select pass('Special reports do not participate in the automatic publication baseline.');

update public.fx_daily_rates set rate_value=1.79 where currency='BRL' and rate_date='1999-12-29' and rate_type='LOCAL_PER_USD';
set local role authenticated;
do $$
declare p jsonb; r jsonb;
begin
 p:=public.preview_manual_currency_report(current_setting('test.special_corrected_draft')::uuid);
 r:=public.resolve_currency_report('BRL','1999-12-30')->'report';
 assert p->>'action'='published';
 assert p->'report'->'series' = r->'series';
 assert r->'series'->0->>'value'='1.80';
end $$;
reset role;
select pass('The released series in the reader and admin views survives later FX dataset changes.');

set local role authenticated;
do $$
declare run uuid; public_id text;
begin
 select r.run_id,r.report->>'id' into strict run,public_id from public.currency_reports r
 where currency='BRL' and base_date='1999-12-30';
 assert public.review_currency_report_version(run,'withdrawn','Withdraw test edition.')='withdrawn';
 assert public.resolve_currency_report('BRL','1999-12-30',public_id)->>'state'='withdrawn';
 assert not exists(select 1 from public.currency_report_summaries where currency='BRL' and base_date='1999-12-30');
end $$;
reset role;
select pass('The standard withdrawal path removes the public body and preserves its public identity.');

set local role authenticated;
do $$
declare d uuid; p jsonb;
begin
 -- A changed draft has its own token. The old edition cannot be published again.
 d:=(public.save_manual_currency_report_draft('BRL','1999-12-30',
   '{"title":"Fresh edition","summary":"A saved revision.","paragraphs":[{"text":"New paragraph.","sources":["https://example.org/three"]}]}')->>'id')::uuid;
 p:=public.preview_manual_currency_report(d);
 assert p->>'action'='correct';
 begin
  perform public.publish_manual_currency_report(d,p->>'version');
  raise exception 'correction without reason accepted';
 exception when invalid_parameter_value then null;
 end;
end $$;
reset role;
select pass('A later edition must be explicitly published as a correction with a reason.');

set local role authenticated;
do $$
declare d uuid; p jsonb;
begin
 d:=(public.save_manual_currency_report_draft('BRL','1999-12-31',
   '{"title":"Holiday fixture","summary":"Manually prepared.","paragraphs":[{"text":"Editorial report.","sources":["https://example.org/holiday"]}]}')->>'id')::uuid;
 p:=public.preview_manual_currency_report(d);
 assert p->>'action'='publish';
 assert p->'report'->'facts'->0->>'label'='앱 기준환율 · 보정값';
 assert p->'report'->>'observedDate' is null;
 assert jsonb_array_length(p->'report'->'series')=2;
 assert not exists(select 1 from jsonb_array_elements(p->'report'->'series') x where x->>'date'='1999-12-31');
 perform set_config('test.special_draft_id',d::text,true);
 perform set_config('test.special_preview',p->>'version',true);
end $$;
reset role;
update public.fx_daily_rates set rate_value=1.82 where currency='BRL' and rate_date='1999-12-31' and rate_type='LOCAL_PER_USD';
set local role authenticated;
do $$
begin
 begin
  perform public.publish_manual_currency_report(current_setting('test.special_draft_id')::uuid,current_setting('test.special_preview'));
  raise exception 'stale official rate accepted';
 exception when sqlstate '55000' then null;
 end;
end $$;
reset role;
select pass('Carried-forward rates are labeled and changed rates invalidate the preview.');

-- Add an official ordinary report on the same date using the normal projection.
with fixture as (
 select candidate || '{"id":"fixture-ordinary-same-date","baseDate":"1999-12-31","generationMode":"ai_enhanced"}'::jsonb as body
 from public.currency_report_runs where currency='BRL' and base_date='1999-12-30'
   and rule_version='manual-special/1' order by attempt limit 1
), run as (
 insert into public.currency_report_runs(currency,base_date,attempt,rule_version,event_binding,status,packet,candidate,validation)
 select 'BRL','1999-12-31',1,'fixture/1','fixture-ordinary-same-date','published','{}',body,'{}' from fixture
 returning id,candidate
)
insert into public.currency_reports(currency,base_date,run_id,report)
select 'BRL','1999-12-31',id,candidate from run;

set local role authenticated;
do $$
declare d uuid:=current_setting('test.special_draft_id')::uuid; p jsonb;
begin
 p:=public.preview_manual_currency_report(d);
 assert p->>'action'='blocked';
 begin
  perform public.publish_manual_currency_report(d,p->>'version','Cannot overwrite an ordinary edition.');
  raise exception 'ordinary report was overwritten';
 exception when sqlstate '55000' then null;
 end;
 assert public.resolve_currency_report('BRL','1999-12-31')->>'id'='fixture-ordinary-same-date';
end $$;
reset role;
select pass('A same-date ordinary report is preserved even if publication is called directly.');
select * from finish();
rollback;
