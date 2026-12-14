-- Unfinished runs are private staging areas. The latest completed run is also
-- the client's selected account, date range and import settings.
create table public.google_ads_imports (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  customer_id text not null check (customer_id ~ '^[0-9]{10}$'),
  account_name text not null,
  currency text not null,
  time_zone text not null,
  days integer not null check (days between 1 and 365),
  start_date date not null,
  end_date date not null,
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  check (end_date - start_date = days - 1)
);
create unique index google_ads_import_running on public.google_ads_imports(client_id) where completed_at is null;
create index google_ads_import_latest on public.google_ads_imports(client_id, completed_at desc);

create table public.google_ads_daily (
  import_id uuid not null references public.google_ads_imports(id) on delete cascade,
  day date not null,
  campaign_id text not null,
  campaign_name text not null,
  channel text not null,
  -- Empty group/ad keys mark the separate campaign report.
  ad_group_id text not null,
  ad_group_name text not null,
  ad_id text not null,
  ad_name text not null,
  status text not null,
  impressions bigint not null,
  clicks bigint not null,
  cost_micros bigint not null,
  conversions numeric not null,
  conversion_value numeric not null,
  primary key (import_id, campaign_id, ad_group_id, ad_id, day),
  check ((ad_id = '') = (ad_group_id = ''))
);

alter table public.google_ads_imports enable row level security;
alter table public.google_ads_daily enable row level security;
revoke all on public.google_ads_imports, public.google_ads_daily from public, anon, authenticated;
grant select, insert, update, delete on public.google_ads_imports, public.google_ads_daily to service_role;

create function public.finish_google_ads_import(p_client_id uuid, p_import_id uuid)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  run public.google_ads_imports;
begin
  select * into strict run from public.google_ads_imports
   where id = p_import_id and client_id = p_client_id and completed_at is null for update;

  -- Replace the entire overlapping window, including rows now absent from Google.
  -- Preserve older days and keep other customers' data separate.
  delete from public.google_ads_daily d using public.google_ads_imports i
   where d.import_id = i.id and i.client_id = run.client_id and i.customer_id = run.customer_id
     and i.completed_at is not null and i.end_date >= run.start_date and i.start_date <= run.end_date
     and d.day between run.start_date and run.end_date;
  update public.google_ads_imports set completed_at = clock_timestamp() where id = run.id;
end;
$$;

create function public.google_ads_report(p_client_id uuid, p_import_id uuid, p_campaign_id text default null)
returns table (campaign_id text, campaign_name text, channel text, ad_group_id text, ad_group_name text,
               ad_id text, ad_name text, status text, impressions bigint, clicks bigint, cost_micros text,
               conversions numeric, conversion_value numeric)
language sql stable security invoker set search_path = '' as $$
  select d.campaign_id, max(d.campaign_name), max(d.channel), d.ad_group_id, max(d.ad_group_name),
         d.ad_id, max(d.ad_name), max(d.status), sum(d.impressions)::bigint, sum(d.clicks)::bigint,
         sum(d.cost_micros)::text, sum(d.conversions), sum(d.conversion_value)
    from public.google_ads_daily d
    join public.google_ads_imports i on i.id = d.import_id
   where i.client_id = p_client_id and i.id = p_import_id and i.completed_at is not null
     and case when p_campaign_id is null then d.ad_id = ''
              else d.campaign_id = p_campaign_id and d.ad_id <> '' end
   group by d.campaign_id, d.ad_group_id, d.ad_id
   order by sum(d.cost_micros) desc, d.campaign_id, d.ad_group_id, d.ad_id;
$$;

revoke execute on function public.finish_google_ads_import(uuid, uuid), public.google_ads_report(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.finish_google_ads_import(uuid, uuid), public.google_ads_report(uuid, uuid, text) to service_role;
