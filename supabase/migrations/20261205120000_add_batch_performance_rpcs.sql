-- Batch Performance drilldown: aggregate creative_insights_daily per ad set (batch list)
-- and per ad (ad set drilldown) in the database instead of paging raw daily rows.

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
