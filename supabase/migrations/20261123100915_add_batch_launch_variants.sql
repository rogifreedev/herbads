alter table public.batch_launch_jobs
  add column variant_number integer not null default 1 check (variant_number > 0),
  add column variant_label text check (length(variant_label) <= 80),
  add column source_job_id uuid references public.batch_launch_jobs(id) on delete set null,
  add column request_id uuid;

create unique index batch_launch_jobs_request_idx on public.batch_launch_jobs(client_id, request_id)
  where request_id is not null;
create index batch_launch_jobs_folder_idx on public.batch_launch_jobs(client_id, drive_folder_id, created_at desc);
create index batch_launch_jobs_source_idx on public.batch_launch_jobs(source_job_id) where source_job_id is not null;

-- Preserve the original retry protection separately for each intentional version.
drop index public.batch_launch_jobs_current_attempt_idx;
create unique index batch_launch_jobs_current_attempt_idx
  on public.batch_launch_jobs(ad_account_id, drive_folder_id, meta_campaign_id, variant_number)
  where status <> 'cancelled' or lease_token is not null
    or state->>'inFlight' is not null or state->>'activationStarted' = 'true'
    or state->>'activated' = 'true' or jsonb_path_exists(state, '$.ads.*.adId');

create function public.create_batch_launch_variant(
  p_client_id uuid, p_account_id uuid, p_folder_id text, p_campaign_id text,
  p_source_job_id uuid, p_request_id uuid, p_base_name text, p_label text, p_payload jsonb
) returns setof public.batch_launch_jobs
language plpgsql security invoker set search_path = '' as $$
declare
  source public.batch_launch_jobs;
  result public.batch_launch_jobs;
  version integer;
  suffix text;
  launch_name text;
begin
  if p_request_id is null or p_source_job_id is null then
    raise exception 'Versionsvorlage und Erstellungsschluessel fehlen.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_account_id::text || ':' || p_folder_id, 0));
  select * into result from public.batch_launch_jobs
    where client_id = p_client_id and request_id = p_request_id;
  if found then
    if result.ad_account_id <> p_account_id or result.drive_folder_id <> p_folder_id
      or result.meta_campaign_id <> p_campaign_id or result.source_job_id is distinct from p_source_job_id then
      raise exception 'Dieser Erstellungsschluessel gehoert zu einer anderen Variante.';
    end if;
    return next result;
    return;
  end if;
  select j.* into source from public.batch_launch_jobs j
    join public.meta_ad_accounts a on a.id = j.ad_account_id and a.client_id = j.client_id
    where j.id = p_source_job_id and j.client_id = p_client_id and j.ad_account_id = p_account_id
      and j.drive_folder_id = p_folder_id and j.status = 'completed' and j.lease_token is null
      and nullif(j.state->>'adsetId', '') is not null;
  if not found then raise exception 'Nur abgeschlossene Uploads dieses Batches und Werbekontos koennen als Vorlage dienen.'; end if;
  if nullif(trim(p_base_name), '') is null or length(coalesce(p_label, '')) > 80
    or p_payload->'input'->>'accountId' is distinct from p_account_id::text
    or p_payload->'input'->>'folderId' is distinct from p_folder_id
    or p_payload->'input'->>'campaignId' is distinct from p_campaign_id then
    raise exception 'Ungueltige Batch-Variante.';
  end if;
  select coalesce(max(variant_number), 1) + 1 into version from public.batch_launch_jobs
    where ad_account_id = p_account_id and drive_folder_id = p_folder_id;
  suffix := ' - V' || version || case when nullif(trim(p_label), '') is null then '' else ' - ' || trim(p_label) end;
  launch_name := rtrim(left(trim(p_base_name), 200 - length(suffix))) || suffix;
  p_payload := jsonb_set(jsonb_set(p_payload, '{input,name}', to_jsonb(launch_name)), '{adsetPayload,name}', to_jsonb(launch_name));
  insert into public.batch_launch_jobs(client_id, ad_account_id, drive_folder_id, meta_campaign_id,
    name, payload, state, queue_enabled, source_job_id, request_id, variant_number, variant_label)
  values (p_client_id, p_account_id, p_folder_id, p_campaign_id, launch_name, p_payload,
    '{"media":{},"ads":{},"step":"validation","validated":false}'::jsonb, true,
    p_source_job_id, p_request_id, version, nullif(trim(p_label), '')) returning * into result;
  return next result;
end;
$$;
revoke all on function public.create_batch_launch_variant(uuid,uuid,text,text,uuid,uuid,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.create_batch_launch_variant(uuid,uuid,text,text,uuid,uuid,text,text,jsonb) to service_role;

create function public.get_batch_launch_versions(p_client_id uuid)
returns table (
  id uuid, folder_id text, account_id uuid, account_name text, meta_account_id text,
  campaign_id text, campaign_name text, name text, variant_number integer, variant_label text,
  source_job_id uuid, upload_status text, created_at timestamptz, error text,
  meta_adset_id text, adset_id uuid, meta_status text, effective_status text, start_time text, end_time text,
  step text, file_count integer, files_done integer, ad_count integer, ads_done integer
)
language sql stable security invoker set search_path = '' as $$
  select j.id, j.drive_folder_id, j.ad_account_id, coalesce(a.name, a.meta_account_id), a.meta_account_id,
    j.meta_campaign_id, coalesce(c.name, j.payload->'campaign'->>'name', j.meta_campaign_id), j.name,
    j.variant_number, j.variant_label, j.source_job_id, j.status, j.created_at, j.error,
    j.state->>'adsetId', s.id, s.status, s.effective_status, s.raw->>'start_time', s.raw->>'end_time',
    j.state->>'step', jsonb_array_length(coalesce(j.payload->'files','[]'::jsonb)),
    (select count(*)::integer from jsonb_each(coalesce(j.state->'media','{}'::jsonb)) m where m.value->>'imageHash' is not null or m.value->>'ready' = 'true'),
    jsonb_array_length(coalesce(j.payload->'input'->'groups','[]'::jsonb)),
    (select count(*)::integer from jsonb_each(coalesce(j.state->'ads','{}'::jsonb)) ad where nullif(ad.value->>'adId','') is not null)
  from public.batch_launch_jobs j
  join public.meta_ad_accounts a on a.id = j.ad_account_id and a.client_id = j.client_id
  left join public.meta_campaigns c on c.ad_account_id = j.ad_account_id and c.meta_campaign_id = j.meta_campaign_id and c.client_id = j.client_id
  left join public.meta_ad_sets s on s.ad_account_id = j.ad_account_id and s.meta_adset_id = j.state->>'adsetId' and s.client_id = j.client_id
  where j.client_id = p_client_id;
$$;
revoke all on function public.get_batch_launch_versions(uuid) from public, anon, authenticated;
grant execute on function public.get_batch_launch_versions(uuid) to service_role;
