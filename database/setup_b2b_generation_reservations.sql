-- Local migration proposal. Requires b2b_schema.sql. No client access.
begin;
alter table public.b2b_usage_logs
  add column if not exists operation_key text,
  add column if not exists request_hash text,
  add column if not exists result_url text;
create unique index if not exists b2b_operation_once
  on public.b2b_usage_logs(company_id, operation_key) where operation_key is not null;

create or replace function public.reserve_b2b_generation(
  company uuid, key_id uuid, operation text, fingerprint text, endpoint text, cost integer
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  previous public.b2b_usage_logs%rowtype;
  receipt uuid;
begin
  if cost is null or cost <= 0 or operation is null or length(operation) not between 1 and 128
     or fingerprint is null or not exists (
      select 1 from public.b2b_api_keys k join public.b2b_companies c on c.id=k.company_id
      where k.id=key_id and k.company_id=company and k.is_active and c.is_active
     ) then raise exception 'Invalid reservation'; end if;

  perform 1 from public.b2b_wallets where company_id=company for update;
  if not found then raise exception 'Missing wallet'; end if;
  select * into previous from public.b2b_usage_logs where company_id=company and operation_key=operation;
  if found then
    if previous.request_hash is distinct from fingerprint or previous.api_key_id is distinct from key_id then
      return jsonb_build_object('status','conflict');
    end if;
    return jsonb_build_object('status',previous.status,'url',previous.result_url,'id',previous.id);
  end if;

  update public.b2b_wallets set balance_credits=balance_credits-cost, updated_at=now()
    where company_id=company and balance_credits>=cost;
  if not found then return jsonb_build_object('status','insufficient'); end if;
  insert into public.b2b_usage_logs(company_id,api_key_id,operation_key,request_hash,endpoint_called,credits_charged,status,created_at)
    values(company,key_id,operation,fingerprint,endpoint,cost,'pending',now()) returning id into receipt;
  return jsonb_build_object('status','reserved','id',receipt);
end $$;

create or replace function public.settle_b2b_generation(
  receipt uuid, output_url text, provider_cost numeric
) returns text language plpgsql security definer set search_path = '' as $$
declare
  item public.b2b_usage_logs%rowtype;
  outcome text := case when nullif(output_url,'') is null then 'failed' else 'success' end;
begin
  select * into strict item from public.b2b_usage_logs where id=receipt and operation_key is not null for update;
  if item.status <> 'pending' then return item.status; end if;
  if outcome='failed' then
    update public.b2b_wallets set balance_credits=balance_credits+item.credits_charged, updated_at=now()
      where company_id=item.company_id;
    if not found then raise exception 'Missing wallet'; end if;
  end if;
  update public.b2b_usage_logs set status=outcome,result_url=output_url,pipeline_cost_usd=provider_cost,
    credits_charged=case when outcome='failed' then 0 else item.credits_charged end
    where id=receipt;
  return outcome;
end $$;

-- The synchronous handler has a hard 120-second deadline and only serves
-- a result after successful settlement. Recover abandoned pending debits.
create or replace function public.release_stale_b2b_generations()
returns integer language plpgsql security definer set search_path = '' as $$
declare
  stale uuid;
  released integer := 0;
begin
  for stale in select id from public.b2b_usage_logs
    where operation_key is not null and status='pending'
      and created_at < now() - interval '15 minutes'
    order by created_at limit 100 for update skip locked loop
    perform public.settle_b2b_generation(stale,null,null);
    released := released + 1;
  end loop;
  return released;
end $$;

revoke all on function public.release_stale_b2b_generations() from public,anon,authenticated;
grant execute on function public.release_stale_b2b_generations() to service_role;
revoke all on function public.reserve_b2b_generation(uuid,uuid,text,text,text,integer) from public,anon,authenticated;
revoke all on function public.settle_b2b_generation(uuid,text,numeric) from public,anon,authenticated;
grant execute on function public.reserve_b2b_generation(uuid,uuid,text,text,text,integer) to service_role;
grant execute on function public.settle_b2b_generation(uuid,text,numeric) to service_role;
commit;
