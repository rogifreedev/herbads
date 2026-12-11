-- Optimize /dashboard/adset-output (`public.get_adset_output`):
-- 1. Partial covering index on creative_insights_daily for instant min(date) index-only scans per adset.
-- 2. Partial index on batch_launch_jobs for fast launch deduplication without scanning payload TOAST data.
-- 3. Filter by first delivery date BEFORE decompressing batch_launch_jobs.payload JSONB or classifying media kinds.

create index if not exists creative_insights_daily_account_adset_active_date_idx
on public.creative_insights_daily (ad_account_id, adset_id, date)
where (impressions > 0 or spend > 0);

create index if not exists batch_launch_jobs_adset_launch_idx
on public.batch_launch_jobs (ad_account_id, (state->>'adsetId'), created_at, id)
where (nullif(state->>'adsetId', '') is not null);

create or replace function public.get_adset_output(p_since date default null, p_until date default null)
returns table (
  job_id uuid, client_id uuid, client_name text, account_id uuid, account_name text,
  meta_account_id text, meta_adset_id text, batch_name text, folder_id text,
  first_delivery_date date, media_type text
)
language sql stable security invoker set search_path = '' as $$
  with launches as (
    -- Keep payload out of the deduplication sort so Postgres never decompresses TOAST JSONB for skipped/out-of-range jobs.
    select distinct on (j.ad_account_id, j.state->>'adsetId')
      j.id, j.client_id, j.ad_account_id, j.name, j.drive_folder_id,
      j.state->>'adsetId' as external_id
    from public.batch_launch_jobs j
    where nullif(j.state->>'adsetId', '') is not null
    order by j.ad_account_id, j.state->>'adsetId', j.created_at, j.id
  ),
  matched as (
    select
      j.id,
      j.client_id,
      c.name as client_name,
      j.ad_account_id as account_id,
      coalesce(a.name, a.meta_account_id) as account_name,
      a.meta_account_id,
      j.external_id as meta_adset_id,
      j.name as batch_name,
      j.drive_folder_id as folder_id,
      delivery.first_date as first_delivery_date
    from launches j
    join public.clients c on c.id = j.client_id
    join public.meta_ad_accounts a on a.id = j.ad_account_id and a.client_id = j.client_id
    join public.meta_ad_sets s on s.ad_account_id = a.id and s.meta_adset_id = j.external_id
    cross join lateral (
      -- Index-only scan via creative_insights_daily_account_adset_active_date_idx.
      select min(i.date) as first_date
      from public.creative_insights_daily i
      where i.ad_account_id = a.id
        and i.adset_id = s.id
        and (i.impressions > 0 or i.spend > 0)
    ) delivery
    where delivery.first_date is not null
      and (p_since is null or delivery.first_date >= p_since)
      and (p_until is null or delivery.first_date <= p_until)
  )
  select
    m.id,
    m.client_id,
    m.client_name,
    m.account_id,
    m.account_name,
    m.meta_account_id,
    m.meta_adset_id,
    m.batch_name,
    m.folder_id,
    m.first_delivery_date,
    case when kinds.has_image and kinds.has_video then 'mixed'
         when kinds.has_unknown or kinds.selected_count = 0 then 'unknown'
         when kinds.has_video then 'video' else 'static' end
  from matched m
  join public.batch_launch_jobs j on j.id = m.id
  cross join lateral (
    with used_ids as (
      select distinct file_id
      from jsonb_array_elements(coalesce(j.payload->'input'->'groups', '[]'::jsonb)) g,
      lateral (values (g->>'feedFileId'), (g->>'storyFileId')) v(file_id)
      where file_id is not null
    )
    select
      count(*) as selected_count,
      bool_or(f->>'kind' = 'image') as has_image,
      bool_or(f->>'kind' = 'video') as has_video,
      bool_or(coalesce(f->>'kind', '') not in ('image', 'video')) as has_unknown
    from jsonb_array_elements(coalesce(j.payload->'files', '[]'::jsonb)) f
    join used_ids u on u.file_id = f->>'id'
  ) kinds;
$$;

revoke all on function public.get_adset_output(date, date) from public, anon, authenticated;
grant execute on function public.get_adset_output(date, date) to service_role;
