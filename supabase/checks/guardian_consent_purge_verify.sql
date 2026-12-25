-- 보호자 동의 요청 삭제 검증 SQL. 마이그레이션이 아니다.
-- 대상: supabase/migrations/20270212000000_guardian_consent_purge.sql
-- 사용: 적용 **뒤** SQL Editor에서 실행한다. V2는 begin … rollback 안에서만 쓴다 — 아무것도 남기지 않는다. auth.users에 사용자가 한 명 이상 있어야 한다.

-- V1. 실행 권한. 기대: anon=false, auth=false
select has_function_privilege('anon', 'public.billing_guardian_consents_purge(int)', 'execute') as anon,
       has_function_privilege('authenticated', 'public.billing_guardian_consents_purge(int)', 'execute') as auth;

-- V2. 지울 것만 지우는지. 기대 notice: guardian_consent_purge verify: ok
begin;
do $$
declare
  v_user uuid := (select id from auth.users limit 1);
  v_pack credit_packs%rowtype;
  v_left text;
  v_scrubbed text;
begin
  select * into v_pack from credit_packs where is_active order by amount limit 1;
  if v_user is null or v_pack.id is null then
    raise exception 'guardian_consent_purge verify: auth.users 또는 credit_packs가 비어 있음';
  end if;
  update guardian_consents set status = 'expired' where user_id = v_user and status = 'pending';
  update credit_orders set status = 'failed' where user_id = v_user and status in ('confirming', 'unknown');

  insert into guardian_consents (user_id, guardian_name, guardian_relation, guardian_contact, token_hash, token_expires_at, status, scope,
                                 shown_amount, shown_pack_id, shown_credits, shown_bonus_credits, shown_credits_per_problem, shown_won_per_credit,
                                 shown_pricing_version, decided_at, last_sent_at)
  select v_user, '검증', 'mother', 'v1:x:x:x', 'purge-' || t.label, now() + t.expires, t.status, 'credit_packs',
         v_pack.amount, v_pack.id, v_pack.credits, v_pack.bonus_credits, 10, 100, 'v', now() + t.decided, now() + t.sent
    from (values
      ('del-declined',      'declined', interval '5 days',   interval '-25 hours', interval '-2 days'),
      ('keep-declined-new', 'declined', interval '5 days',   interval '-1 hour',   interval '-2 days'),
      ('del-pending-old',   'pending',  interval '-25 hours', null,                interval '-8 days'),
      ('del-expired',       'expired',  interval '-25 hours', null,                interval '-8 days'),
      ('keep-expired-new',  'expired',  interval '-1 hour',   null,                interval '-7 days'),
      ('del-locked',        'expired',  interval '5 days',    null,                interval '-2 days'),
      ('keep-locked-new',   'expired',  interval '6 days',    null,                interval '-1 hour'),
      ('del-approved-old',  'approved', interval '-1 day',    interval '-9 days',  interval '-9 days'),
      ('keep-approved',     'approved', interval '1 day',     interval '-6 days',  interval '-6 days'),
      ('keep-paid',         'approved', interval '-1 day',    interval '-9 days',  interval '-9 days'),
      ('scrub-failed',      'approved', interval '-1 day',    interval '-9 days',  interval '-9 days')
    ) as t(label, status, expires, decided, sent);

  insert into credit_orders (order_id, toss_mode, user_id, pack_id, amount, paid_credits, bonus_credits, pricing_version, status, idempotency_key,
                             consented_at, terms_version, refund_policy_version, shown_amount, shown_credits, shown_credits_per_problem,
                             age_declaration, guardian_consent_id)
  select 'cr_' || md5(g.token_hash), 'test', v_user, v_pack.id, v_pack.amount, v_pack.credits, v_pack.bonus_credits, 'v',
         case when g.token_hash = 'purge-keep-paid' then 'paid' else 'failed' end, 'cf_' || g.token_hash, now(), 't', 'r',
         v_pack.amount, v_pack.credits + v_pack.bonus_credits, 10, 'minor_under_19', g.id
    from guardian_consents g where g.token_hash in ('purge-keep-paid', 'purge-scrub-failed');

  perform public.billing_guardian_consents_purge(100000);

  select string_agg(token_hash, ',' order by token_hash) into v_left
    from guardian_consents where token_hash like 'purge-%' and guardian_name = '검증';
  if v_left is distinct from 'purge-keep-approved,purge-keep-declined-new,purge-keep-expired-new,purge-keep-locked-new,purge-keep-paid' then
    raise exception 'guardian_consent_purge verify: 남은 행이 다름 → %', v_left;
  end if;
  select string_agg(token_hash, ',' order by token_hash) into v_scrubbed
    from guardian_consents where token_hash like 'purge-%' and guardian_name = '삭제됨' and guardian_contact = '';
  if v_scrubbed is distinct from 'purge-scrub-failed' then
    raise exception 'guardian_consent_purge verify: 비운 행이 다름 → %', v_scrubbed;
  end if;
  raise notice 'guardian_consent_purge verify: ok';
end;
$$;
rollback;
