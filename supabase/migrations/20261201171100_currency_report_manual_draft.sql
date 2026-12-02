begin;

create table app_private.currency_report_manual_drafts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  parent_id uuid references app_private.currency_report_manual_drafts(id),
  currency text not null check(currency in ('BRL','MXN','COP','PEN','CLP','ARS')),
  base_date date not null,
  manuscript jsonb not null,
  edition_hash text not null,
  created_at timestamptz not null default clock_timestamp(),
  unique(owner_id, edition_hash)
);
alter table app_private.currency_report_manual_drafts enable row level security;
revoke all on app_private.currency_report_manual_drafts from public,anon,authenticated,service_role;

create function app_private.save_manual_currency_report_draft(p_currency text,p_base_date date,p_manuscript jsonb,p_parent_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); r app_private.currency_report_manual_drafts; edition text;
  part jsonb; source text;
begin
  if actor is null or not (select app_private.is_business_plan_admin()) then
    raise exception 'active administrator required' using errcode='42501';
  end if;
  if p_parent_id is not null and not exists(select 1 from app_private.currency_report_manual_drafts
    where id=p_parent_id and owner_id=actor and currency=p_currency and base_date=p_base_date) then
    raise exception 'draft parent changed' using errcode='55000';
  end if;
  if p_currency is null or p_currency not in ('BRL','MXN','COP','PEN','CLP','ARS') or p_base_date is null
    or p_base_date<date '1990-01-01' or p_base_date>(clock_timestamp() at time zone 'Asia/Seoul')::date
    or jsonb_typeof(p_manuscript) is distinct from 'object' or octet_length(p_manuscript::text)>40000
    or jsonb_typeof(p_manuscript->'title') is distinct from 'string'
    or char_length(btrim(p_manuscript->>'title')) not between 1 and 160
    or jsonb_typeof(p_manuscript->'summary') is distinct from 'string'
    or char_length(btrim(p_manuscript->>'summary')) not between 1 and 1000
    or jsonb_typeof(p_manuscript->'paragraphs') is distinct from 'array'
    or (p_manuscript - array['title','summary','paragraphs'])<>'{}'::jsonb then
    raise exception 'manual draft shape invalid' using errcode='22023';
  end if;
  if jsonb_array_length(p_manuscript->'paragraphs') not between 1 and 6 then
    raise exception 'manual draft paragraph count invalid' using errcode='22023';
  end if;
  for part in select value from jsonb_array_elements(p_manuscript->'paragraphs') loop
    if jsonb_typeof(part) is distinct from 'object' or jsonb_typeof(part->'text') is distinct from 'string'
      or char_length(btrim(part->>'text')) not between 1 and 2400
      or jsonb_typeof(part->'sources') is distinct from 'array' or (part-array['text','sources'])<>'{}'::jsonb then
      raise exception 'manual draft paragraph invalid' using errcode='22023';
    end if;
    if jsonb_array_length(part->'sources') not between 1 and 4 or
      exists(select 1 from jsonb_array_elements(part->'sources') e where jsonb_typeof(e) is distinct from 'string') then
      raise exception 'manual draft sources required' using errcode='22023';
    end if;
    for source in select value from jsonb_array_elements_text(part->'sources') loop
      if length(source)>1500 or source !~ '^https://[a-zA-Z0-9.-]+([/?#]|$)' or source ~ '[[:space:]<>]' then
        raise exception 'manual draft source url invalid' using errcode='22023';
      end if;
    end loop;
  end loop;
  edition:=encode(extensions.digest(jsonb_build_array(p_currency,p_base_date,p_manuscript)::text,'sha256'),'hex');
  insert into app_private.currency_report_manual_drafts(owner_id,parent_id,currency,base_date,manuscript,edition_hash)
    values(actor,p_parent_id,p_currency,p_base_date,p_manuscript,edition) on conflict(owner_id,edition_hash) do nothing
    returning * into r;
  if r.id is null then select * into strict r from app_private.currency_report_manual_drafts where owner_id=actor and edition_hash=edition; end if;
  return jsonb_build_object('id',r.id,'createdAt',r.created_at);
end;$$;

create function app_private.list_manual_currency_report_drafts() returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid();
begin
  if actor is null or not (select app_private.is_business_plan_admin()) then
    raise exception 'active administrator required' using errcode='42501';
  end if;
  return (select coalesce(jsonb_agg(to_jsonb(d) order by d.created_at desc),'[]'::jsonb) from
    (select id,parent_id,currency,base_date,manuscript,created_at from app_private.currency_report_manual_drafts
      where owner_id=actor order by created_at desc,id desc limit 20) d);
end;$$;

create function public.save_manual_currency_report_draft(p_currency text,p_base_date date,p_manuscript jsonb,p_parent_id uuid default null)
returns jsonb language sql security invoker set search_path='' as $$
  select app_private.save_manual_currency_report_draft(p_currency,p_base_date,p_manuscript,p_parent_id);
$$;
create function public.list_manual_currency_report_drafts()
returns jsonb language sql security invoker set search_path='' as $$select app_private.list_manual_currency_report_drafts();$$;

revoke all on function app_private.save_manual_currency_report_draft(text,date,jsonb,uuid),
  app_private.list_manual_currency_report_drafts(),public.save_manual_currency_report_draft(text,date,jsonb,uuid),
  public.list_manual_currency_report_drafts() from public,anon,authenticated,service_role;
grant execute on function app_private.save_manual_currency_report_draft(text,date,jsonb,uuid),
  app_private.list_manual_currency_report_drafts(),public.save_manual_currency_report_draft(text,date,jsonb,uuid),
  public.list_manual_currency_report_drafts() to authenticated;

notify pgrst,'reload schema';
commit;
