-- Rollback-only fixtures. Run after the migration.
begin;
set local role service_role;
do $$
declare
  client uuid := (select id from public.clients order by id limit 1);
  first_run uuid;
  second_run uuid;
  result record;
begin
  if has_table_privilege('authenticated', 'public.google_ads_daily', 'SELECT')
     or has_function_privilege('anon', 'public.google_ads_report(uuid,uuid,text)', 'EXECUTE')
     or not has_function_privilege('service_role', 'public.finish_google_ads_import(uuid,uuid)', 'EXECUTE')
  then raise exception 'unexpected access'; end if;

  insert into public.google_ads_imports(client_id, customer_id, account_name, currency, time_zone, days, start_date, end_date)
  values (client, '1234567890', 'test', 'EUR', 'UTC', 2, '2026-01-01', '2026-01-02') returning id into first_run;
  insert into public.google_ads_daily
  values (first_run, '2026-01-01','1','test','SEARCH','','','','','ENABLED',10,3,2000000,1.5,10),
         (first_run, '2026-01-02','1','test','SEARCH','','','','','ENABLED',20,4,3000000,2,20),
         (first_run, '2026-01-02','1','test','SEARCH','2','group','3','ad','ENABLED',20,4,3000000,2,20);
  if exists (select from public.google_ads_report(client, first_run)) then raise exception 'partial import'; end if;
  perform public.finish_google_ads_import(client, first_run);
  select * into strict result from public.google_ads_report(client, first_run);
  if result.clicks <> 7 or result.conversions <> 3.5 or result.cost_micros <> '5000000' then raise exception 'wrong totals'; end if;
  select * into strict result from public.google_ads_report(client, first_run, '1');
  if result.ad_id <> '3' then raise exception 'wrong ad'; end if;
  if exists (select from public.google_ads_report(gen_random_uuid(), first_run)) then raise exception 'wrong client'; end if;
  insert into public.google_ads_imports(client_id, customer_id, account_name, currency, time_zone, days, start_date, end_date)
  values (client, '1234567890', 'test', 'EUR', 'UTC', 1, '2026-01-02', '2026-01-02') returning id into second_run;
  perform public.finish_google_ads_import(client, second_run);
  select * into strict result from public.google_ads_report(client, first_run);
  if result.clicks <> 3 then raise exception 'overlap'; end if;
end $$;
rollback;
