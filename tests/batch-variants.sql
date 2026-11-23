-- Executed inside a rollback-only transaction. No fixture becomes visible to a worker.
do $$
declare
  account public.meta_ad_accounts;
  source_id uuid := gen_random_uuid();
  request_id uuid := gen_random_uuid();
  folder text := gen_random_uuid()::text;
  first_variant public.batch_launch_jobs;
  second_variant public.batch_launch_jobs;
  repeated public.batch_launch_jobs;
  payload jsonb;
  refused boolean;
  adset uuid;
  launch public.batch_launch_jobs;
begin
  select * into account from public.meta_ad_accounts limit 1;
  if account.id is null then raise exception 'Fixture account required'; end if;
  payload := jsonb_build_object('input', jsonb_build_object('accountId', account.id, 'folderId', folder,
    'campaignId', 'variant-test', 'name', '183 - Bundle Offer', 'activate', false,
    'groups', jsonb_build_array(jsonb_build_object('feedFileId','image'))),
    'files', jsonb_build_array(jsonb_build_object('id','image','kind','image')),
    'adsetPayload', jsonb_build_object('name','183 - Bundle Offer','status','PAUSED'));
  insert into public.batch_launch_jobs(id,client_id,ad_account_id,drive_folder_id,meta_campaign_id,name,payload,status,state,queue_enabled)
    values(source_id,account.client_id,account.id,folder,'variant-test','183 - Bundle Offer',payload,'completed',
      jsonb_build_object('adsetId',source_id::text,'media',jsonb_build_object('image',jsonb_build_object('imageHash','hash')),'ads','{}'::jsonb),false);
  select * into first_variant from public.create_batch_launch_variant(account.client_id,account.id,folder,'variant-test',source_id,request_id,'183 - Bundle Offer','Neue URL',payload);
  if first_variant.variant_number <> 2 or first_variant.name <> '183 - Bundle Offer - V2 - Neue URL' or first_variant.source_job_id <> source_id then
    raise exception 'Version allocation failed';
  end if;
  if first_variant.state <> '{"media":{},"ads":{},"step":"validation","validated":false}'::jsonb
    or first_variant.payload->'adsetPayload'->>'name' <> first_variant.name
    or first_variant.payload->'input'->>'name' <> first_variant.name
    or first_variant.payload->'adsetPayload'->>'status' <> 'PAUSED' then raise exception 'Fresh paused state failed'; end if;
  select * into repeated from public.create_batch_launch_variant(account.client_id,account.id,folder,'variant-test',source_id,request_id,'Changed','Ignored',payload);
  if repeated.id <> first_variant.id or repeated.name <> first_variant.name then raise exception 'Idempotency failed'; end if;
  select * into second_variant from public.create_batch_launch_variant(account.client_id,account.id,folder,'variant-test',source_id,gen_random_uuid(),'183 - Bundle Offer',null,payload);
  if second_variant.variant_number <> 3 then raise exception 'Sequential version allocation failed'; end if;
  refused := false;
  begin
    perform public.create_batch_launch_variant(account.client_id,account.id,folder,'different',source_id,request_id,'Batch',null,payload);
  exception when others then refused := true; end;
  if not refused then raise exception 'Request scope not enforced'; end if;
  refused := false;
  begin
    perform public.create_batch_launch_variant(account.client_id,account.id,folder,'variant-test',first_variant.id,gen_random_uuid(),'Batch',null,payload);
  exception when others then refused := true; end;
  if not refused then raise exception 'Incomplete source accepted'; end if;
  refused := false;
  begin
    perform public.create_batch_launch_variant(gen_random_uuid(),account.id,folder,'variant-test',source_id,gen_random_uuid(),'Batch',null,payload);
  exception when others then refused := true; end;
  if not refused then raise exception 'Cross-client source accepted'; end if;
  if (select count(*) from public.get_batch_launch_versions(account.client_id) where folder_id=folder) <> 3 then raise exception 'Version history missing'; end if;
  if (select files_done from public.get_batch_launch_versions(account.client_id) where id=source_id) <> 1 then raise exception 'Image progress missing'; end if;
  if exists (select 1 from public.get_batch_launch_versions(gen_random_uuid()) where folder_id=folder) then raise exception 'Cross-client history leak'; end if;
  if has_function_privilege('anon','public.create_batch_launch_variant(uuid,uuid,text,text,uuid,uuid,text,text,jsonb)','execute')
    or has_function_privilege('authenticated','public.create_batch_launch_variant(uuid,uuid,text,text,uuid,uuid,text,text,jsonb)','execute')
    or has_function_privilege('anon','public.get_batch_launch_versions(uuid)','execute')
    or has_function_privilege('authenticated','public.get_batch_launch_versions(uuid)','execute')
    or not has_function_privilege('service_role','public.get_batch_launch_versions(uuid)','execute')
    or not (select relrowsecurity from pg_class where oid='public.batch_launch_jobs'::regclass) then raise exception 'Access protection failed'; end if;
  -- Each newly delivered Adset counts once. A pending variant without delivery never counts.
  update public.batch_launch_jobs set state=jsonb_build_object('adsetId',id::text),status='completed' where id=first_variant.id;
  for launch in select * from public.batch_launch_jobs where id in (source_id, first_variant.id) loop
    adset := gen_random_uuid();
    insert into public.meta_ad_sets(id,client_id,ad_account_id,meta_adset_id,name,status,effective_status)
      values(adset,account.client_id,account.id,launch.id::text,'Variant SQL fixture','PAUSED','PAUSED');
    insert into public.creative_insights_daily(client_id,ad_account_id,adset_id,date,impressions)
      values(account.client_id,account.id,adset,'2026-11-23',10);
  end loop;
  if (select count(*) from public.get_adset_output('2026-11-23','2026-11-23') where folder_id=folder) <> 2 then
    raise exception 'Delivered variants not counted independently after pausing';
  end if;
  insert into public.batch_launch_jobs(client_id,ad_account_id,drive_folder_id,meta_campaign_id,name,payload,status,state,queue_enabled)
    values(account.client_id,account.id,gen_random_uuid()::text,'variant-test','Duplicate record',payload,'completed',jsonb_build_object('adsetId',source_id::text),false);
  if (select count(*) from public.get_adset_output('2026-11-23','2026-11-23') where account_id=account.id and meta_adset_id in (source_id::text,first_variant.id::text)) <> 2 then
    raise exception 'Duplicate attempt inflated output';
  end if;
end $$;
select 'PASS: variant allocation, idempotency, source isolation, history, progress, permissions and output' as result;
