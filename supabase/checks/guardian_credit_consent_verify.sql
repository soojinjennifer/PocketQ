-- 만 19세 미만 충전 보호자 동의 검증 SQL. 마이그레이션이 아니다.
-- 대상: supabase/migrations/20270211000000_guardian_credit_consent.sql
-- 사용: 적용 **뒤** SQL Editor에서 블록을 하나씩 실행하고 기대값과 비교한다.
--       V3는 begin … rollback 안에서만 쓰기를 시도한다 — 아무것도 남기지 않는다. auth.users에 사용자가 한 명 이상 있어야 한다(FK).
--       값이 다르면 "guardian_credit_consent verify: …" 오류로 멈춘다.

-- V1. 컬럼 8개. 기대: 8
select count(*) from information_schema.columns
 where table_schema = 'public' and table_name = 'guardian_consents'
   and column_name in ('scope', 'shown_pack_id', 'shown_credits', 'shown_bonus_credits', 'shown_credits_per_problem', 'shown_won_per_credit',
                       'shown_pricing_version', 'consumed_order_id');

-- V2. 함수 실행 권한. 기대: 모든 행 anon=false, auth=false
select p.proname,
       has_function_privilege('anon', p.oid, 'execute') as anon,
       has_function_privilege('authenticated', p.oid, 'execute') as auth
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace and n.nspname = 'public'
 where p.proname in ('credit_guardian_consent_usable', 'credit_order_create', 'credit_order_begin_confirm', 'credit_orders_guardian_consent_sync',
                     'credit_order_json', 'billing_guardian_revoke')
 order by p.proname;

-- V3. 동의 1건 = 충전 1건, 철회, 실패 뒤 재사용. 기대 notice: guardian_credit_consent verify: ok
begin;
do $$
declare
  v_user uuid := (select id from auth.users limit 1);
  v_pack credit_packs%rowtype;
  v_consent uuid := gen_random_uuid();
  v_second uuid := gen_random_uuid();
  v_order text;
  v_result jsonb;
  v_n int := 0;

  c_version constant text := 'cpp10-wpc100';
begin
  select * into v_pack from credit_packs where is_active order by amount limit 1;
  if v_user is null or v_pack.id is null then
    raise exception 'guardian_credit_consent verify: auth.users 또는 credit_packs가 비어 있음';
  end if;
  update credit_orders set status = 'failed' where user_id = v_user and status in ('confirming', 'unknown');

  insert into guardian_consents (id, user_id, guardian_name, guardian_relation, guardian_contact, token_hash, token_expires_at, status, scope,
                                 shown_amount, shown_pack_id, shown_credits, shown_bonus_credits, shown_credits_per_problem, shown_won_per_credit,
                                 shown_pricing_version, decided_at, revoke_token_hash, identity_verified_at)
  select id, v_user, '검증', 'mother', 'v1:x:x:x', 'verify-' || id, now() + interval '7 days', 'approved', 'credit_packs',
         v_pack.amount, v_pack.id, v_pack.credits, v_pack.bonus_credits, 10, 100, c_version, now(), 'verify-revoke-' || id, now()
    from unnest(array[v_consent, v_second]) as id;

  -- 동의 없는 미성년 주문은 만들지 않는다.
  v_result := public.credit_order_create(v_user, v_pack.id, 'cr_' || md5('gcc-0'), 'test', c_version, 't', 'r', v_pack.amount,
                                         v_pack.credits + v_pack.bonus_credits, 10, 'minor_under_19', null, now());
  if v_result->>'outcome' <> 'guardian_consent_invalid' then raise exception 'guardian_credit_consent verify: no consent → %', v_result; end if;

  -- 차감 조건이 다르면 쓸 수 없다.
  v_result := public.credit_order_create(v_user, v_pack.id, 'cr_' || md5('gcc-1'), 'test', 'cpp20-wpc100', 't', 'r', v_pack.amount,
                                         v_pack.credits + v_pack.bonus_credits, 20, 'minor_under_19', v_consent, now());
  if v_result->>'outcome' <> 'guardian_consent_invalid' then raise exception 'guardian_credit_consent verify: other pricing → %', v_result; end if;

  -- 주문 → 승인 시작(동의 사용) → 실패(동의 되돌림) → 새 주문 → 지급(동의 사용) → 다시 쓸 수 없음.
  v_order := 'cr_' || md5('gcc-2');
  v_result := public.credit_order_create(v_user, v_pack.id, v_order, 'test', c_version, 't', 'r', v_pack.amount,
                                         v_pack.credits + v_pack.bonus_credits, 10, 'minor_under_19', v_consent, now());
  if v_result->>'outcome' <> 'created' then raise exception 'guardian_credit_consent verify: create → %', v_result; end if;
  v_result := public.credit_order_begin_confirm(v_order);
  if v_result->>'outcome' <> 'claimed' then raise exception 'guardian_credit_consent verify: confirm → %', v_result; end if;
  select count(*) into v_n from guardian_consents where id = v_consent and consumed_order_id is not null;
  if v_n <> 1 then raise exception 'guardian_credit_consent verify: 승인 시작이 동의를 쓰지 않음'; end if;
  perform public.credit_order_mark_failed(v_order, 'REJECT', '거절', array['confirming']);
  select count(*) into v_n from guardian_consents where id = v_consent and consumed_order_id is null;
  if v_n <> 1 then raise exception 'guardian_credit_consent verify: 실패가 동의를 되돌리지 않음'; end if;

  v_order := 'cr_' || md5('gcc-3');
  perform public.credit_order_create(v_user, v_pack.id, v_order, 'test', c_version, 't', 'r', v_pack.amount,
                                     v_pack.credits + v_pack.bonus_credits, 10, 'minor_under_19', v_consent, now());
  perform public.credit_order_begin_confirm(v_order);
  v_result := public.credit_order_apply_paid(v_order, 'pk_gcc_3', v_pack.amount, now(), null);
  if v_result->>'outcome' <> 'paid' then raise exception 'guardian_credit_consent verify: paid → %', v_result; end if;
  v_result := public.credit_order_create(v_user, v_pack.id, 'cr_' || md5('gcc-4'), 'test', c_version, 't', 'r', v_pack.amount,
                                         v_pack.credits + v_pack.bonus_credits, 10, 'minor_under_19', v_consent, now());
  if v_result->>'outcome' <> 'guardian_consent_invalid' then raise exception 'guardian_credit_consent verify: reuse → %', v_result; end if;

  -- 결제한 뒤 철회: 기록만 남고 잔액은 그대로.
  v_result := public.billing_guardian_revoke('verify-revoke-' || v_consent, null, null);
  if (v_result->>'applied')::boolean is not true or (v_result->>'credit_order_paid')::boolean is not true then
    raise exception 'guardian_credit_consent verify: revoke after paid → %', v_result;
  end if;

  -- 결제창이 열린 사이 철회: 승인 직전에 막고 주문을 닫는다.
  v_order := 'cr_' || md5('gcc-5');
  perform public.credit_order_create(v_user, v_pack.id, v_order, 'test', c_version, 't', 'r', v_pack.amount,
                                     v_pack.credits + v_pack.bonus_credits, 10, 'minor_under_19', v_second, now());
  v_result := public.billing_guardian_revoke('verify-revoke-' || v_second, null, null);
  if (v_result->>'credit_order_paid')::boolean is not false then raise exception 'guardian_credit_consent verify: revoke before paid → %', v_result; end if;
  v_result := public.credit_order_begin_confirm(v_order);
  if v_result->>'outcome' <> 'guardian_consent_invalid' or v_result->'order'->>'status' <> 'failed' then
    raise exception 'guardian_credit_consent verify: confirm after revoke → %', v_result;
  end if;

  raise notice 'guardian_credit_consent verify: ok';
end;
$$;
rollback;
