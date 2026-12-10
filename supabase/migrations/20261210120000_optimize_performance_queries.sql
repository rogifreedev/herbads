-- Performance optimizations for Agency Dashboard, Client Overview breakdowns,
-- Creative Library (conversion creatives) and Batch Performance RPCs.
--
-- Fully idempotent: indexes use IF NOT EXISTS, tables use IF NOT EXISTS, policies are
-- dropped/recreated, every function is CREATE OR REPLACE with the exact same
-- parameter list and RETURNS signature as before.
--
-- NOTE: This migration does NOT backfill client_breakdowns_daily (keeps the DDL fast).
-- After applying, run per client (each call is bounded by its own 60s timeout):
--   select public.refresh_client_breakdowns_daily(id) from public.clients;
-- or, client by client:
--   select public.refresh_client_breakdowns_daily('<client uuid>');
-- Until a client has been fully refreshed (p_since/p_until both null), its breakdowns
-- keep being served from creative_insight_breakdowns_daily, so results stay correct.

-- =====================================================================================
-- Section A: covering indexes
-- =====================================================================================

create index if not exists creative_insights_daily_date_client_metrics_idx
on public.creative_insights_daily (date, client_id)
include (spend, impressions, reach, clicks, link_clicks, outbound_clicks, purchases, purchase_value, engagement, video_3s_views, thruplays);

create index if not exists creative_insights_daily_client_date_metrics_idx
on public.creative_insights_daily (client_id, date)
include (spend, impressions, reach, clicks, link_clicks, outbound_clicks, purchases, purchase_value, engagement, video_3s_views, thruplays);

-- ad_id is included so the conversion-ad restriction in first_deliveries can be
-- answered from the index alone (index-only scan).
create index if not exists creative_insights_daily_client_creative_active_date_idx
on public.creative_insights_daily (client_id, creative_id, date)
include (ad_id)
where (impressions > 0 or spend > 0);

create index if not exists creative_insights_daily_client_adset_date_idx
on public.creative_insights_daily (client_id, adset_id, date);

create index if not exists creative_ai_analyses_client_creative_created_idx
on public.creative_ai_analyses (client_id, creative_id, created_at desc)
include (funnel_stage);

-- =====================================================================================
-- Section B: single-pass agency dashboard metrics
-- =====================================================================================

-- Unchanged body; served by creative_insights_daily_client_date_metrics_idx (index-only scan).
create or replace function public.get_client_performance_metrics(
  p_client_id uuid,
  p_since date default null,
  p_until date default null
)
returns table (
  row_count bigint,
  spend numeric,
  impressions bigint,
  reach bigint,
  clicks bigint,
  link_clicks bigint,
  outbound_clicks bigint,
  purchases bigint,
  purchase_value numeric,
  engagement bigint,
  video_3s_views bigint,
  thruplays bigint
)
language sql
stable
as $$
  select
    count(*)::bigint,
    coalesce(sum(cid.spend), 0),
    coalesce(sum(cid.impressions), 0)::bigint,
    coalesce(sum(cid.reach), 0)::bigint,
    coalesce(sum(cid.clicks), 0)::bigint,
    coalesce(sum(cid.link_clicks), 0)::bigint,
    coalesce(sum(coalesce(cid.outbound_clicks, cid.link_clicks)), 0)::bigint,
    coalesce(sum(cid.purchases), 0)::bigint,
    coalesce(sum(cid.purchase_value), 0),
    coalesce(sum(cid.engagement), 0)::bigint,
    coalesce(sum(cid.video_3s_views), 0)::bigint,
    coalesce(sum(cid.thruplays), 0)::bigint
  from public.creative_insights_daily cid
  where cid.client_id = p_client_id
    and cid.date >= coalesce(p_since, '-infinity'::date)
    and cid.date <= coalesce(p_until, 'infinity'::date);
$$;

create or replace function public.get_clients_performance_metrics(
  p_since date default null,
  p_until date default null
)
returns table (
  client_id uuid,
  client_name text,
  row_count bigint,
  spend numeric,
  impressions bigint,
  reach bigint,
  clicks bigint,
  link_clicks bigint,
  outbound_clicks bigint,
  purchases bigint,
  purchase_value numeric,
  engagement bigint,
  video_3s_views bigint,
  thruplays bigint
)
language sql
stable
as $$
  with active_clients as (
    select clients.id, clients.name
    from public.clients clients
    where clients.status = 'active'
  ),
  metrics as (
    select
      cid.client_id,
      count(*)::bigint as row_count,
      coalesce(sum(cid.spend), 0) as spend,
      coalesce(sum(cid.impressions), 0)::bigint as impressions,
      coalesce(sum(cid.reach), 0)::bigint as reach,
      coalesce(sum(cid.clicks), 0)::bigint as clicks,
      coalesce(sum(cid.link_clicks), 0)::bigint as link_clicks,
      coalesce(sum(coalesce(cid.outbound_clicks, cid.link_clicks)), 0)::bigint as outbound_clicks,
      coalesce(sum(cid.purchases), 0)::bigint as purchases,
      coalesce(sum(cid.purchase_value), 0) as purchase_value,
      coalesce(sum(cid.engagement), 0)::bigint as engagement,
      coalesce(sum(cid.video_3s_views), 0)::bigint as video_3s_views,
      coalesce(sum(cid.thruplays), 0)::bigint as thruplays
    from public.creative_insights_daily cid
    where cid.date >= coalesce(p_since, '-infinity'::date)
      and cid.date <= coalesce(p_until, 'infinity'::date)
      and cid.client_id in (select active_clients.id from active_clients)
    group by cid.client_id
  )
  select
    active_clients.id,
    active_clients.name,
    coalesce(m.row_count, 0)::bigint,
    coalesce(m.spend, 0),
    coalesce(m.impressions, 0)::bigint,
    coalesce(m.reach, 0)::bigint,
    coalesce(m.clicks, 0)::bigint,
    coalesce(m.link_clicks, 0)::bigint,
    coalesce(m.outbound_clicks, 0)::bigint,
    coalesce(m.purchases, 0)::bigint,
    coalesce(m.purchase_value, 0),
    coalesce(m.engagement, 0)::bigint,
    coalesce(m.video_3s_views, 0)::bigint,
    coalesce(m.thruplays, 0)::bigint
  from active_clients
  left join metrics m on m.client_id = active_clients.id
  order by active_clients.name;
$$;

grant execute on function public.get_client_performance_metrics(uuid, date, date) to authenticated, service_role;
grant execute on function public.get_clients_performance_metrics(date, date) to authenticated, service_role;

-- =====================================================================================
-- Section C: pre-aggregated client breakdowns rollup
-- =====================================================================================

create table if not exists public.client_breakdowns_daily (
  client_id uuid not null references public.clients(id) on delete cascade,
  date date not null,
  breakdown_type text not null,
  breakdown_value text not null,
  spend numeric not null default 0,
  impressions bigint not null default 0,
  reach bigint not null default 0,
  clicks bigint not null default 0,
  link_clicks bigint not null default 0,
  outbound_clicks bigint not null default 0,
  purchases bigint not null default 0,
  purchase_value numeric not null default 0,
  engagement bigint not null default 0,
  video_3s_views bigint not null default 0,
  thruplays bigint not null default 0,
  updated_at timestamptz not null default now(),
  primary key (client_id, date, breakdown_type, breakdown_value)
);

-- Marks clients whose rollup has been fully (lifetime) refreshed at least once.
-- get_client_performance_breakdowns only reads the rollup for these clients, so a
-- partially filled rollup (e.g. only the last sync window) is never served.
create table if not exists public.client_breakdowns_rollup_state (
  client_id uuid primary key references public.clients(id) on delete cascade,
  backfilled_at timestamptz not null default now()
);

alter table public.client_breakdowns_daily enable row level security;
alter table public.client_breakdowns_rollup_state enable row level security;

drop policy if exists "authenticated read client_breakdowns_daily" on public.client_breakdowns_daily;
create policy "authenticated read client_breakdowns_daily"
on public.client_breakdowns_daily
for select to authenticated
using (true);

drop policy if exists "authenticated read client_breakdowns_rollup_state" on public.client_breakdowns_rollup_state;
create policy "authenticated read client_breakdowns_rollup_state"
on public.client_breakdowns_rollup_state
for select to authenticated
using (true);

grant select on table public.client_breakdowns_daily to authenticated, service_role;
grant all on table public.client_breakdowns_daily to service_role;
grant select on table public.client_breakdowns_rollup_state to authenticated, service_role;
grant all on table public.client_breakdowns_rollup_state to service_role;

create or replace function public.refresh_client_breakdowns_daily(
  p_client_id uuid default null,
  p_since date default null,
  p_until date default null
)
returns void
language plpgsql
security definer
set search_path = ''
set statement_timeout = '60s'
as $$
begin
  -- Serialize concurrent refreshes of the same client (or full refreshes).
  perform pg_advisory_xact_lock(hashtextextended('client_breakdowns_daily:' || coalesce(p_client_id::text, '*'), 0));

  delete from public.client_breakdowns_daily rollup
  where (p_client_id is null or rollup.client_id = p_client_id)
    and (p_since is null or rollup.date >= p_since)
    and (p_until is null or rollup.date <= p_until);

  insert into public.client_breakdowns_daily (
    client_id,
    date,
    breakdown_type,
    breakdown_value,
    spend,
    impressions,
    reach,
    clicks,
    link_clicks,
    outbound_clicks,
    purchases,
    purchase_value,
    engagement,
    video_3s_views,
    thruplays,
    updated_at
  )
  select
    cibd.client_id,
    cibd.date,
    cibd.breakdown_type,
    cibd.breakdown_value,
    coalesce(sum(cibd.spend), 0),
    coalesce(sum(cibd.impressions), 0)::bigint,
    coalesce(sum(cibd.reach), 0)::bigint,
    coalesce(sum(cibd.clicks), 0)::bigint,
    coalesce(sum(cibd.link_clicks), 0)::bigint,
    coalesce(sum(coalesce(cibd.outbound_clicks, cibd.link_clicks)), 0)::bigint,
    coalesce(sum(cibd.purchases), 0)::bigint,
    coalesce(sum(cibd.purchase_value), 0),
    coalesce(sum(cibd.engagement), 0)::bigint,
    coalesce(sum(cibd.video_3s_views), 0)::bigint,
    coalesce(sum(cibd.thruplays), 0)::bigint,
    now()
  from public.creative_insight_breakdowns_daily cibd
  where (p_client_id is null or cibd.client_id = p_client_id)
    and (p_since is null or cibd.date >= p_since)
    and (p_until is null or cibd.date <= p_until)
    and cibd.breakdown_type is not null
    and cibd.breakdown_value is not null
  group by cibd.client_id, cibd.date, cibd.breakdown_type, cibd.breakdown_value
  on conflict (client_id, date, breakdown_type, breakdown_value) do update
  set
    spend = excluded.spend,
    impressions = excluded.impressions,
    reach = excluded.reach,
    clicks = excluded.clicks,
    link_clicks = excluded.link_clicks,
    outbound_clicks = excluded.outbound_clicks,
    purchases = excluded.purchases,
    purchase_value = excluded.purchase_value,
    engagement = excluded.engagement,
    video_3s_views = excluded.video_3s_views,
    thruplays = excluded.thruplays,
    updated_at = excluded.updated_at;

  -- A lifetime refresh makes the rollup authoritative for the client(s).
  if p_since is null and p_until is null then
    insert into public.client_breakdowns_rollup_state (client_id, backfilled_at)
    select clients.id, now()
    from public.clients clients
    where p_client_id is null or clients.id = p_client_id
    on conflict (client_id) do update
    set backfilled_at = excluded.backfilled_at;
  end if;
end;
$$;

revoke all on function public.refresh_client_breakdowns_daily(uuid, date, date) from public, anon, authenticated;
grant execute on function public.refresh_client_breakdowns_daily(uuid, date, date) to service_role;

create or replace function public.get_client_performance_breakdowns(
  p_client_id uuid,
  p_since date default null,
  p_until date default null
)
returns table (
  breakdown_type text,
  breakdown_value text,
  spend numeric,
  impressions bigint,
  reach bigint,
  clicks bigint,
  link_clicks bigint,
  outbound_clicks bigint,
  purchases bigint,
  purchase_value numeric,
  engagement bigint,
  video_3s_views bigint,
  thruplays bigint
)
language sql
stable
as $$
  with use_rollup as (
    select exists (
      select 1
      from public.client_breakdowns_rollup_state state
      where state.client_id = p_client_id
    ) as enabled
  ),
  source_rows as (
    select
      rollup.breakdown_type,
      rollup.breakdown_value,
      rollup.spend,
      rollup.impressions,
      rollup.reach,
      rollup.clicks,
      rollup.link_clicks,
      rollup.outbound_clicks,
      rollup.purchases,
      rollup.purchase_value,
      rollup.engagement,
      rollup.video_3s_views,
      rollup.thruplays
    from public.client_breakdowns_daily rollup
    where (select use_rollup.enabled from use_rollup)
      and rollup.client_id = p_client_id
      and rollup.date >= coalesce(p_since, '-infinity'::date)
      and rollup.date <= coalesce(p_until, 'infinity'::date)

    union all

    select
      cibd.breakdown_type,
      cibd.breakdown_value,
      cibd.spend,
      cibd.impressions::bigint,
      cibd.reach::bigint,
      cibd.clicks::bigint,
      cibd.link_clicks::bigint,
      coalesce(cibd.outbound_clicks, cibd.link_clicks)::bigint,
      cibd.purchases::bigint,
      cibd.purchase_value,
      cibd.engagement::bigint,
      cibd.video_3s_views::bigint,
      cibd.thruplays::bigint
    from public.creative_insight_breakdowns_daily cibd
    where not (select use_rollup.enabled from use_rollup)
      and cibd.client_id = p_client_id
      and cibd.date >= coalesce(p_since, '-infinity'::date)
      and cibd.date <= coalesce(p_until, 'infinity'::date)
  )
  select
    source_rows.breakdown_type,
    source_rows.breakdown_value,
    coalesce(sum(source_rows.spend), 0),
    coalesce(sum(source_rows.impressions), 0)::bigint,
    coalesce(sum(source_rows.reach), 0)::bigint,
    coalesce(sum(source_rows.clicks), 0)::bigint,
    coalesce(sum(source_rows.link_clicks), 0)::bigint,
    coalesce(sum(source_rows.outbound_clicks), 0)::bigint,
    coalesce(sum(source_rows.purchases), 0)::bigint,
    coalesce(sum(source_rows.purchase_value), 0),
    coalesce(sum(source_rows.engagement), 0)::bigint,
    coalesce(sum(source_rows.video_3s_views), 0)::bigint,
    coalesce(sum(source_rows.thruplays), 0)::bigint
  from source_rows
  group by source_rows.breakdown_type, source_rows.breakdown_value
  order by
    coalesce(sum(source_rows.spend), 0) desc,
    coalesce(sum(source_rows.purchases), 0) desc,
    coalesce(sum(source_rows.reach), 0) desc;
$$;

grant execute on function public.get_client_performance_breakdowns(uuid, date, date) to authenticated, service_role;

-- =====================================================================================
-- Section D: fast Creative Library RPCs
-- =====================================================================================

-- Pure, inlineable SQL version of the former PL/pgSQL scorer. Same formula, same
-- NULL semantics (GREATEST/LEAST ignore NULL arguments exactly as before), same
-- parameter names/types and integer result. Single SELECT without FROM and without
-- SET clauses so the planner can inline it.
create or replace function public.calculate_creative_performance_score(
  p_spend numeric,
  p_impressions numeric,
  p_clicks numeric,
  p_outbound_clicks numeric,
  p_purchases numeric,
  p_purchase_value numeric,
  p_video_3s_views numeric,
  p_thruplays numeric
)
returns integer
language sql
immutable
as $$
  select round(
    (
      -- ROAS score (weight 28, only with >= 2 purchases)
      coalesce(
        case when coalesce(p_purchases, 0) >= 2 then
          greatest(0, least(100, (coalesce(p_purchase_value, 0) / nullif(coalesce(p_spend, 0), 0)) / 3 * 100))
        end * 28,
        0
      )
      -- CPA score (weight 20, only with >= 2 purchases)
      + coalesce(
        case when coalesce(p_purchases, 0) >= 2 then
          case
            when coalesce(p_spend, 0) / nullif(coalesce(p_purchases, 0), 0) <= 20 then 100
            when coalesce(p_spend, 0) / nullif(coalesce(p_purchases, 0), 0) >= 80 then 0
            else ((80 - coalesce(p_spend, 0) / nullif(coalesce(p_purchases, 0), 0)) / 60) * 100
          end
        end * 20,
        0
      )
      -- CTR score (weight 20)
      + coalesce(greatest(0, least(100, ((coalesce(p_clicks, 0) / nullif(coalesce(p_impressions, 0), 0)) * 100) / 2.5 * 100)) * 20, 0)
      -- Outbound CVR score (weight 10)
      + coalesce(greatest(0, least(100, ((coalesce(p_purchases, 0) / nullif(coalesce(p_outbound_clicks, 0), 0)) * 100) / 5 * 100)) * 10, 0)
      -- Hook rate score (weight 5)
      + coalesce(greatest(0, least(100, ((coalesce(p_video_3s_views, 0) / nullif(coalesce(p_impressions, 0), 0)) * 100) / 25 * 100)) * 5, 0)
      -- Hold rate score (weight 5)
      + coalesce(greatest(0, least(100, ((coalesce(p_thruplays, 0) / nullif(coalesce(p_video_3s_views, 0), 0)) * 100) / 20 * 100)) * 5, 0)
      -- Purchase volume (weight 10)
      + greatest(0, least(100, coalesce(p_purchases, 0) / 10 * 100)) * 10
      -- Data quality (weight 2)
      + greatest(0, least(100, least(coalesce(p_spend, 0) / 100, coalesce(p_impressions, 0) / 1000) * 100)) * 2
    )
    /
    (
      (case when coalesce(p_purchases, 0) >= 2
              and greatest(0, least(100, (coalesce(p_purchase_value, 0) / nullif(coalesce(p_spend, 0), 0)) / 3 * 100)) is not null
            then 28 else 0 end)
      + (case when coalesce(p_purchases, 0) >= 2
                and (case
                       when coalesce(p_spend, 0) / nullif(coalesce(p_purchases, 0), 0) <= 20 then 100
                       when coalesce(p_spend, 0) / nullif(coalesce(p_purchases, 0), 0) >= 80 then 0
                       else ((80 - coalesce(p_spend, 0) / nullif(coalesce(p_purchases, 0), 0)) / 60) * 100
                     end) is not null
              then 20 else 0 end)
      + (case when greatest(0, least(100, ((coalesce(p_clicks, 0) / nullif(coalesce(p_impressions, 0), 0)) * 100) / 2.5 * 100)) is not null then 20 else 0 end)
      + (case when greatest(0, least(100, ((coalesce(p_purchases, 0) / nullif(coalesce(p_outbound_clicks, 0), 0)) * 100) / 5 * 100)) is not null then 10 else 0 end)
      + (case when greatest(0, least(100, ((coalesce(p_video_3s_views, 0) / nullif(coalesce(p_impressions, 0), 0)) * 100) / 25 * 100)) is not null then 5 else 0 end)
      + (case when greatest(0, least(100, ((coalesce(p_thruplays, 0) / nullif(coalesce(p_video_3s_views, 0), 0)) * 100) / 20 * 100)) is not null then 5 else 0 end)
      + 10
      + 2
    )::numeric
  )::integer;
$$;

grant execute on function public.calculate_creative_performance_score(numeric, numeric, numeric, numeric, numeric, numeric, numeric, numeric) to authenticated, service_role;

create or replace function public.get_client_conversion_creative_summaries(
  p_client_id uuid,
  p_since date default null,
  p_until date default null
)
returns table (
  id uuid,
  meta_creative_id text,
  creative_type text,
  name text,
  title text,
  body text,
  call_to_action_type text,
  image_url text,
  thumbnail_url text,
  video_id text,
  video_url text,
  video_embed_url text,
  video_permalink_url text,
  landing_url text,
  updated_at timestamptz,
  display_name text,
  ad_count bigint,
  creative_status text,
  first_active_date date,
  spend numeric,
  impressions bigint,
  reach bigint,
  clicks bigint,
  link_clicks bigint,
  outbound_clicks bigint,
  purchases bigint,
  purchase_value numeric,
  engagement bigint,
  video_3s_views bigint,
  thruplays bigint,
  funnel_stage text,
  has_ai_analysis boolean
)
language sql
stable
set statement_timeout = '20s'
as $$
  with conversion_ads as (
    -- Narrow projection: never drag ads.raw through the query; only the extracted
    -- created_time text is kept.
    select
      ads.id,
      ads.creative_id,
      ads.name,
      ads.meta_ad_id,
      ads.status,
      ads.effective_status,
      ads.created_at,
      substring(ads.raw->>'created_time' from 1 for 10) as created_time_prefix
    from public.meta_ads ads
    join public.meta_campaigns campaigns on campaigns.id = ads.campaign_id
    where ads.client_id = p_client_id
      and ads.creative_id is not null
      and public.is_conversion_campaign_objective(campaigns.objective)
  ),
  scoped_creatives as (
    select creatives.*
    from public.creatives creatives
    where creatives.client_id = p_client_id
      and exists (
        select 1
        from conversion_ads ads
        where ads.creative_id = creatives.id
      )
  ),
  -- ONE range scan of creative_insights_daily; both per-creative metrics and
  -- per-ad performance weights are derived from it.
  ad_range_metrics as (
    select
      insights.ad_id,
      insights.creative_id,
      sum(insights.spend) as spend,
      sum(insights.impressions)::bigint as impressions,
      sum(insights.reach)::bigint as reach,
      sum(insights.clicks)::bigint as clicks,
      sum(insights.link_clicks)::bigint as link_clicks,
      sum(coalesce(insights.outbound_clicks, insights.link_clicks))::bigint as outbound_clicks,
      sum(insights.purchases)::bigint as purchases,
      sum(insights.purchase_value) as purchase_value,
      sum(insights.engagement)::bigint as engagement,
      sum(insights.video_3s_views)::bigint as video_3s_views,
      sum(insights.thruplays)::bigint as thruplays
    from public.creative_insights_daily insights
    join conversion_ads ads on ads.id = insights.ad_id
    where insights.client_id = p_client_id
      and (p_since is null or insights.date >= p_since)
      and (p_until is null or insights.date <= p_until)
    group by insights.ad_id, insights.creative_id
  ),
  insight_metrics as (
    select
      arm.creative_id,
      coalesce(sum(arm.spend), 0) as spend,
      coalesce(sum(arm.impressions), 0)::bigint as impressions,
      coalesce(sum(arm.reach), 0)::bigint as reach,
      coalesce(sum(arm.clicks), 0)::bigint as clicks,
      coalesce(sum(arm.link_clicks), 0)::bigint as link_clicks,
      coalesce(sum(arm.outbound_clicks), 0)::bigint as outbound_clicks,
      coalesce(sum(arm.purchases), 0)::bigint as purchases,
      coalesce(sum(arm.purchase_value), 0) as purchase_value,
      coalesce(sum(arm.engagement), 0)::bigint as engagement,
      coalesce(sum(arm.video_3s_views), 0)::bigint as video_3s_views,
      coalesce(sum(arm.thruplays), 0)::bigint as thruplays
    from ad_range_metrics arm
    group by arm.creative_id
  ),
  ad_performance as (
    select
      arm.ad_id,
      sum(arm.spend) + (sum(arm.impressions)::numeric / 1000) as performance_weight
    from ad_range_metrics arm
    group by arm.ad_id
  ),
  -- Lifetime first delivery per creative, restricted to conversion ads. The predicate
  -- matches creative_insights_daily_client_creative_active_date_idx (partial, includes
  -- ad_id) so this is an index-only scan.
  first_deliveries as (
    select
      insights.creative_id,
      min(insights.date) as first_delivered_date
    from public.creative_insights_daily insights
    where insights.client_id = p_client_id
      and (insights.impressions > 0 or insights.spend > 0)
      and insights.creative_id in (select scoped_creatives.id from scoped_creatives)
      and insights.ad_id in (select conversion_ads.id from conversion_ads)
    group by insights.creative_id
  ),
  ranked_ads as (
    select
      ads.creative_id,
      ads.name,
      ads.meta_ad_id,
      ads.status,
      ads.effective_status,
      case
        when ads.created_time_prefix ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
          then ads.created_time_prefix::date
        else null
      end as created_date,
      row_number() over (
        partition by ads.creative_id
        order by
          case
            when ads.effective_status = 'ACTIVE' or ads.status = 'ACTIVE' then 2
            when ads.effective_status = 'PAUSED' or ads.status = 'PAUSED' then 1
            else 0
          end desc,
          coalesce(performance.performance_weight, 0) desc,
          ads.created_at desc
      ) as ad_rank
    from conversion_ads ads
    left join ad_performance performance on performance.ad_id = ads.id
  ),
  ad_summary as (
    select
      ads.creative_id,
      count(*)::bigint as ad_count,
      case
        when bool_or(ads.effective_status = 'ACTIVE' or ads.status = 'ACTIVE') then 'ACTIVE'
        when bool_or(ads.effective_status = 'PAUSED' or ads.status = 'PAUSED') then 'PAUSED'
        else coalesce((array_agg(coalesce(ads.effective_status, ads.status) order by ads.ad_rank))[1], 'UNKNOWN')
      end as creative_status,
      coalesce(
        (array_agg(ads.name order by ads.ad_rank) filter (where ads.name is not null))[1],
        (array_agg(ads.meta_ad_id order by ads.ad_rank) filter (where ads.meta_ad_id is not null))[1]
      ) as display_name,
      min(ads.created_date) as first_created_date
    from ranked_ads ads
    group by ads.creative_id
  ),
  latest_analyses as (
    select distinct on (analyses.creative_id)
      analyses.creative_id,
      analyses.funnel_stage
    from public.creative_ai_analyses analyses
    where analyses.client_id = p_client_id
    order by analyses.creative_id, analyses.created_at desc
  )
  select
    creatives.id,
    creatives.meta_creative_id,
    creatives.creative_type,
    creatives.name,
    creatives.title,
    creatives.body,
    creatives.call_to_action_type,
    creatives.image_url,
    creatives.thumbnail_url,
    creatives.video_id,
    creatives.video_url,
    creatives.video_embed_url,
    creatives.video_permalink_url,
    creatives.landing_url,
    creatives.updated_at,
    coalesce(ads.display_name, creatives.name, creatives.title, creatives.meta_creative_id),
    coalesce(ads.ad_count, 0)::bigint,
    coalesce(ads.creative_status, 'UNKNOWN'),
    coalesce(deliveries.first_delivered_date, ads.first_created_date),
    coalesce(metrics.spend, 0),
    coalesce(metrics.impressions, 0)::bigint,
    coalesce(metrics.reach, 0)::bigint,
    coalesce(metrics.clicks, 0)::bigint,
    coalesce(metrics.link_clicks, 0)::bigint,
    coalesce(metrics.outbound_clicks, 0)::bigint,
    coalesce(metrics.purchases, 0)::bigint,
    coalesce(metrics.purchase_value, 0),
    coalesce(metrics.engagement, 0)::bigint,
    coalesce(metrics.video_3s_views, 0)::bigint,
    coalesce(metrics.thruplays, 0)::bigint,
    analyses.funnel_stage,
    analyses.creative_id is not null
  from scoped_creatives creatives
  left join insight_metrics metrics on metrics.creative_id = creatives.id
  left join first_deliveries deliveries on deliveries.creative_id = creatives.id
  left join ad_summary ads on ads.creative_id = creatives.id
  left join latest_analyses analyses on analyses.creative_id = creatives.id
  order by coalesce(metrics.spend, 0) desc, creatives.updated_at desc;
$$;

create or replace function public.get_client_conversion_creative_summaries_page(
  p_client_id uuid,
  p_since date default null,
  p_until date default null,
  p_limit integer default 24,
  p_offset integer default 0,
  p_query text default null,
  p_type text default null,
  p_status text default null,
  p_funnel text default null,
  p_min_score numeric default null,
  p_min_spend numeric default null,
  p_min_roas numeric default null,
  p_min_ctr numeric default null,
  p_sort text default 'spend'
)
returns table (
  id uuid,
  meta_creative_id text,
  creative_type text,
  name text,
  title text,
  body text,
  call_to_action_type text,
  image_url text,
  thumbnail_url text,
  video_id text,
  video_url text,
  video_embed_url text,
  video_permalink_url text,
  landing_url text,
  updated_at timestamptz,
  display_name text,
  ad_count bigint,
  creative_status text,
  first_active_date date,
  spend numeric,
  impressions bigint,
  reach bigint,
  clicks bigint,
  link_clicks bigint,
  outbound_clicks bigint,
  purchases bigint,
  purchase_value numeric,
  engagement bigint,
  video_3s_views bigint,
  thruplays bigint,
  funnel_stage text,
  has_ai_analysis boolean,
  performance_score integer,
  total_count bigint
)
language sql
stable
set statement_timeout = '20s'
as $$
  with scored as (
    select
      summaries.*,
      public.calculate_creative_performance_score(
        summaries.spend,
        summaries.impressions,
        summaries.clicks,
        summaries.outbound_clicks,
        summaries.purchases,
        summaries.purchase_value,
        summaries.video_3s_views,
        summaries.thruplays
      ) as performance_score
    from public.get_client_conversion_creative_summaries(p_client_id, p_since, p_until) summaries
  ),
  filtered as (
    select scored.*
    from scored
    where (nullif(trim(p_query), '') is null or concat_ws(' ', scored.display_name, scored.name, scored.title, scored.body, scored.meta_creative_id, scored.landing_url) ilike '%' || trim(p_query) || '%')
      and (nullif(p_type, '') is null or lower(scored.creative_type) = lower(p_type))
      and (nullif(p_status, '') is null or upper(scored.creative_status) = upper(p_status))
      and (nullif(p_funnel, '') is null or upper(coalesce(scored.funnel_stage, 'UNCLASSIFIED')) = upper(p_funnel))
      and (p_min_score is null or scored.performance_score >= p_min_score)
      and (p_min_spend is null or scored.spend >= p_min_spend)
      and (p_min_roas is null or scored.purchase_value / nullif(scored.spend, 0) >= p_min_roas)
      and (p_min_ctr is null or scored.clicks::numeric / nullif(scored.impressions, 0) * 100 >= p_min_ctr)
  ),
  counted as (
    select filtered.*, count(*) over()::bigint as total_count
    from filtered
  )
  select counted.*
  from counted
  order by
    case when p_sort = 'score' then counted.performance_score end desc nulls last,
    case when p_sort = 'roas' then counted.purchase_value / nullif(counted.spend, 0) end desc nulls last,
    case when p_sort = 'ctr' then counted.clicks::numeric / nullif(counted.impressions, 0) end desc nulls last,
    case when p_sort = 'purchases' then counted.purchases end desc nulls last,
    case when p_sort = 'cpa' then counted.spend / nullif(counted.purchases, 0) end asc nulls last,
    case when p_sort = 'hookRate' then counted.video_3s_views::numeric / nullif(counted.impressions, 0) end desc nulls last,
    case when p_sort = 'outboundCvr' then counted.purchases::numeric / nullif(counted.outbound_clicks, 0) end desc nulls last,
    case when p_sort = 'spend' or p_sort is null then counted.spend end desc nulls last,
    counted.updated_at desc
  limit greatest(1, least(coalesce(p_limit, 24), 100))
  offset greatest(0, coalesce(p_offset, 0));
$$;

grant execute on function public.get_client_conversion_creative_summaries(uuid, date, date) to authenticated, service_role;
grant execute on function public.get_client_conversion_creative_summaries_page(uuid, date, date, integer, integer, text, text, text, text, numeric, numeric, numeric, numeric, text) to authenticated, service_role;

-- =====================================================================================
-- Section E: Batch Performance RPCs (verbatim from 20261205120000_add_batch_performance_rpcs.sql)
-- =====================================================================================

create or replace function public.get_batch_adset_performance(
  p_client_id uuid,
  p_adset_ids uuid[],
  p_since date default null,
  p_until date default null
)
returns table (
  adset_id uuid,
  spend numeric,
  impressions bigint,
  reach bigint,
  clicks bigint,
  link_clicks bigint,
  outbound_clicks bigint,
  purchases bigint,
  purchase_value numeric,
  engagement bigint,
  video_3s_views bigint,
  thruplays bigint,
  first_active_date date,
  last_active_date date,
  insight_ad_count bigint,
  insight_creative_count bigint
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    cid.adset_id,
    coalesce(sum(cid.spend), 0),
    coalesce(sum(cid.impressions), 0)::bigint,
    coalesce(sum(cid.reach), 0)::bigint,
    coalesce(sum(cid.clicks), 0)::bigint,
    coalesce(sum(cid.link_clicks), 0)::bigint,
    coalesce(sum(coalesce(cid.outbound_clicks, cid.link_clicks)), 0)::bigint,
    coalesce(sum(cid.purchases), 0)::bigint,
    coalesce(sum(cid.purchase_value), 0),
    coalesce(sum(cid.engagement), 0)::bigint,
    coalesce(sum(cid.video_3s_views), 0)::bigint,
    coalesce(sum(cid.thruplays), 0)::bigint,
    min(cid.date) filter (where coalesce(cid.spend, 0) > 0 or coalesce(cid.impressions, 0) > 0),
    max(cid.date) filter (where coalesce(cid.spend, 0) > 0 or coalesce(cid.impressions, 0) > 0),
    count(distinct cid.ad_id)::bigint,
    count(distinct cid.creative_id)::bigint
  from public.creative_insights_daily cid
  where cid.client_id = p_client_id
    and cid.adset_id = any(p_adset_ids)
    and cid.date >= coalesce(p_since, '-infinity'::date)
    and cid.date <= coalesce(p_until, 'infinity'::date)
  group by cid.adset_id;
$$;

create or replace function public.get_adset_ad_performance(
  p_client_id uuid,
  p_adset_id uuid,
  p_since date default null,
  p_until date default null
)
returns table (
  ad_id uuid,
  spend numeric,
  impressions bigint,
  reach bigint,
  clicks bigint,
  link_clicks bigint,
  outbound_clicks bigint,
  purchases bigint,
  purchase_value numeric,
  engagement bigint,
  video_3s_views bigint,
  thruplays bigint,
  first_active_date date,
  last_active_date date
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    cid.ad_id,
    coalesce(sum(cid.spend), 0),
    coalesce(sum(cid.impressions), 0)::bigint,
    coalesce(sum(cid.reach), 0)::bigint,
    coalesce(sum(cid.clicks), 0)::bigint,
    coalesce(sum(cid.link_clicks), 0)::bigint,
    coalesce(sum(coalesce(cid.outbound_clicks, cid.link_clicks)), 0)::bigint,
    coalesce(sum(cid.purchases), 0)::bigint,
    coalesce(sum(cid.purchase_value), 0),
    coalesce(sum(cid.engagement), 0)::bigint,
    coalesce(sum(cid.video_3s_views), 0)::bigint,
    coalesce(sum(cid.thruplays), 0)::bigint,
    min(cid.date) filter (where coalesce(cid.spend, 0) > 0 or coalesce(cid.impressions, 0) > 0),
    max(cid.date) filter (where coalesce(cid.spend, 0) > 0 or coalesce(cid.impressions, 0) > 0)
  from public.creative_insights_daily cid
  where cid.client_id = p_client_id
    and cid.adset_id = p_adset_id
    and cid.ad_id is not null
    and cid.date >= coalesce(p_since, '-infinity'::date)
    and cid.date <= coalesce(p_until, 'infinity'::date)
  group by cid.ad_id;
$$;

revoke all on function public.get_batch_adset_performance(uuid, uuid[], date, date) from public, anon, authenticated;
grant execute on function public.get_batch_adset_performance(uuid, uuid[], date, date) to service_role;
revoke all on function public.get_adset_ad_performance(uuid, uuid, date, date) from public, anon, authenticated;
grant execute on function public.get_adset_ad_performance(uuid, uuid, date, date) to service_role;
