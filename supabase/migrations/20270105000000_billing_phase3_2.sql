-- 결제·구독 Phase 3-2: 토스 웹훅(BILLING_DELETED)·빌링키 지문·미확정 환불 같은 키 재전송·일일 전체 대조·갱신 미리보기·결제일 지연 알림
-- 기준: 계획 .omc/plans/billing_phase3_2.md §1.1·§2·§3·§4, 토스 사실 .omc/research/toss_billing_facts.md
--
-- 적용 방법: Supabase 대시보드 > SQL Editor 에 이 파일 내용을 그대로 붙여넣어 실행한다(오너만 적용한다).
-- 선행: 1단계 두 파일 → 2단계 → 20261208000000_billing_phase3_schema.sql → 20261215000000_billing_phase3a_apple.sql 적용 완료.
-- 적용 순서(차단 조건, 위험 R1): **이 파일 → API 배포**. 새 API는 카드 저장 때 billing_methods.billing_key_fingerprint를 함께 넣는다.
--   컬럼이 없으면 지문 없이 한 번 다시 넣는 호환 경로가 있지만, 웹훅 처리·백필·재전송 기록은 이 파일이 있어야 동작한다.
-- 검증: supabase/checks/billing_phase3_2_verify.sql V1~V8.
--
-- 재실행 안전: add column if not exists, create table/index if not exists, create or replace function. 이전 단계 파일은 고치지 않는다.
-- 이 파일을 적용해도 동작은 바뀌지 않는다: 웹훅은 서버 env TOSS_WEBHOOK_SECRET이 있어야 열리고(없으면 503),
-- 갱신은 기존 스위치 3중(env·DB·dry-run)을 그대로 따른다.

begin;

-- ───────────────────────────────────────────────────────────────────────────
-- toss_webhook_events: 토스 웹훅 수신 기록(§2). 서명 검증을 통과한 것만 저장한다.
-- - dedupe_key: 'evt:' || eventId, eventId가 없으면 'body:' || sha256(원문). transmission-id는 쓰지 않는다(재전송마다 바뀜).
-- - payload: 허용 목록 필드만(eventType·createdAt·eventId·reason 등). **billingKey 원문은 넣지 않는다** — 지문만 billing_key_fingerprint에.
-- - status: received(저장 직후) → processed | ignored | failed(next_attempt_at에 재처리, 예: pending_backfill)
-- ───────────────────────────────────────────────────────────────────────────
create table if not exists toss_webhook_events (
  id uuid primary key default gen_random_uuid(),
  dedupe_key text not null unique check (char_length(dedupe_key) between 1 and 200),
  event_id text,
  event_type text,
  event_created_at timestamptz,
  billing_key_fingerprint text,
  status text not null default 'received' check (status in ('received', 'processed', 'ignored', 'failed')),
  outcome text,
  attempts int not null default 0,
  retried_count int,
  last_error text,
  next_attempt_at timestamptz,
  payload jsonb,
  received_at timestamptz not null default now(),
  processed_at timestamptz
);

create index if not exists toss_webhook_events_pending_idx
  on toss_webhook_events (status, next_attempt_at)
  where status in ('received', 'failed');

-- ───────────────────────────────────────────────────────────────────────────
-- billing_methods.billing_key_fingerprint(§2): HMAC_SHA256(HKDF(BILLING_ENCRYPTION_KEY, "billing_key_fingerprint"), billingKey) hex.
-- 빌링키는 무작위 IV AES-GCM이라 암호문으로 찾을 수 없다 → 웹훅의 billingKey로 행을 찾는 용도. null은 백필 전(tick이 채운다).
-- 위험 R7: 암호화 키를 교체하면 지문을 다시 계산해야 한다(update billing_methods set billing_key_fingerprint = null; 뒤 tick 백필).
-- ───────────────────────────────────────────────────────────────────────────
alter table billing_methods add column if not exists billing_key_fingerprint text;
create unique index if not exists billing_methods_fingerprint_key
  on billing_methods (billing_key_fingerprint)
  where billing_key_fingerprint is not null;
create index if not exists billing_methods_fingerprint_missing_idx
  on billing_methods (created_at)
  where billing_key_fingerprint is null;

-- ───────────────────────────────────────────────────────────────────────────
-- payment_refunds(§1.1): 미확정(requested·unknown) 환불은 같은 Idempotency-Key로 다시 보낸다.
-- - resend_count: 재전송 횟수, next_check_at: 다음 재전송 시각(백오프 10분→30분→2시간→6시간→24시간)
-- - last_toss_code·last_toss_status: 마지막 재전송의 토스 응답(코드·HTTP 상태), same_error_count: 같은 오류 코드 연속 횟수(5xx 3회 → 조회 판정)
-- - requested_by에는 제약이 없다: 일일 대조가 만드는 외부 취소 행은 'external:toss'다.
-- ───────────────────────────────────────────────────────────────────────────
alter table payment_refunds add column if not exists resend_count int not null default 0;
alter table payment_refunds add column if not exists next_check_at timestamptz;
alter table payment_refunds add column if not exists last_toss_code text;
alter table payment_refunds add column if not exists last_toss_status int;
alter table payment_refunds add column if not exists same_error_count int not null default 0;

create index if not exists payment_refunds_open_next_check_idx
  on payment_refunds (next_check_at)
  where status in ('requested', 'unknown');

-- payment_orders.last_full_check_at: 일일 전체 대조가 개별 결제 조회로 마지막으로 본 시각.
alter table payment_orders add column if not exists last_full_check_at timestamptz;

-- subscriptions.overdue_alerted_for: renewal_overdue 알림을 보낸 결제일(KST). 결제일당 1회만 보낸다.
alter table subscriptions add column if not exists overdue_alerted_for date;

-- ───────────────────────────────────────────────────────────────────────────
-- billing_reconcile_reports(§3): 일일 전체 대조 결과(실행일 KST 1행). 같은 날 이어서 실행(partial 재개)하면 누적한다.
-- ───────────────────────────────────────────────────────────────────────────
create table if not exists billing_reconcile_reports (
  run_date date primary key,
  window_start timestamptz,
  window_end timestamptz,
  toss_transactions int not null default 0,
  orders_compared int not null default 0,
  mismatches int not null default 0,
  auto_fixed int not null default 0,
  partial boolean not null default false,
  runs int not null default 1,
  details jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 서버 전용(L1 §7.2): RLS on + anon/authenticated 권한 회수 + 정책 없음.
do $$
declare
  t text;
begin
  foreach t in array array['toss_webhook_events', 'billing_reconcile_reports']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
    execute format('grant all on table public.%I to service_role', t);
  end loop;
end;
$$;

-- ───────────────────────────────────────────────────────────────────────────
-- RPC: 함수 하나 = 트랜잭션 하나, security definer + search_path 고정, 실행은 service_role만.
-- ───────────────────────────────────────────────────────────────────────────

-- 웹훅 저장(dedupe_key 멱등). 이미 있으면 inserted=false와 현재 상태를 돌려주고 재전송 횟수만 갱신한다.
create or replace function public.billing_record_toss_webhook(
  p_dedupe_key text,
  p_event_id text,
  p_event_type text,
  p_event_created_at timestamptz,
  p_fingerprint text,
  p_payload jsonb,
  p_retried_count int
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_status text;
  v_inserted boolean := false;
begin
  insert into toss_webhook_events (dedupe_key, event_id, event_type, event_created_at, billing_key_fingerprint, payload, retried_count, status)
  values (p_dedupe_key, p_event_id, p_event_type, p_event_created_at, p_fingerprint, p_payload, p_retried_count, 'received')
  on conflict (dedupe_key) do nothing
  returning id, status into v_id, v_status;
  if v_id is not null then
    v_inserted := true;
  else
    update toss_webhook_events
       set retried_count = greatest(coalesce(retried_count, 0), coalesce(p_retried_count, 0))
     where dedupe_key = p_dedupe_key
    returning id, status into v_id, v_status;
  end if;
  return jsonb_build_object('inserted', v_inserted, 'id', v_id, 'status', v_status);
end;
$$;

-- 웹훅 처리 종료: received·failed인 행만 바꾼다(이미 processed·ignored면 false — 동시 재전송의 늦은 쪽).
create or replace function public.billing_finish_toss_webhook(
  p_id uuid,
  p_status text,
  p_outcome text,
  p_error text,
  p_next_attempt_at timestamptz
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_status not in ('processed', 'ignored', 'failed') then
    raise exception 'invalid webhook status %', p_status using errcode = '22023';
  end if;
  update toss_webhook_events
     set status = p_status,
         outcome = p_outcome,
         last_error = p_error,
         next_attempt_at = case when p_status = 'failed' then p_next_attempt_at else null end,
         attempts = attempts + 1,
         processed_at = case when p_status in ('processed', 'ignored') then now() else processed_at end
   where id = p_id
     and status in ('received', 'failed');
  return found;
end;
$$;

-- BILLING_DELETED 반영: 지문이 같은 카드를 deleted로 바꾼다. **구독 상태는 바꾸지 않는다**(다음 claim이 no_card → past_due).
-- outcome: deleted | already | not_found | pending_backfill(일치 행이 없는데 지문이 빈 카드가 남아 있다 → 백필 뒤 재처리)
-- in_use: 진행 중 구독(incomplete·active·cancel_scheduled·past_due)이 이 카드를 쓰고 있는지.
create or replace function public.billing_mark_method_deleted(p_fingerprint text, p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_method billing_methods%rowtype;
  v_sub_id uuid;
  v_sub_status text;
begin
  if p_fingerprint is null or p_fingerprint = '' then
    raise exception 'fingerprint required' using errcode = '22023';
  end if;
  select * into v_method from billing_methods where billing_key_fingerprint = p_fingerprint for update;
  if not found then
    if exists (select 1 from billing_methods where billing_key_fingerprint is null) then
      return jsonb_build_object('outcome', 'pending_backfill');
    end if;
    return jsonb_build_object('outcome', 'not_found');
  end if;

  select id, status into v_sub_id, v_sub_status
    from subscriptions
   where billing_method_id = v_method.id
     and status in ('incomplete', 'active', 'cancel_scheduled', 'past_due')
   order by created_at desc
   limit 1;

  if v_method.status = 'deleted' then
    return jsonb_build_object('outcome', 'already', 'method_id', v_method.id, 'user_id', v_method.user_id,
                              'in_use', v_sub_id is not null, 'subscription_id', v_sub_id, 'subscription_status', v_sub_status,
                              'previous_status', v_method.status);
  end if;

  update billing_methods
     set status = 'deleted',
         deleted_at = coalesce(deleted_at, p_now)
   where id = v_method.id;

  return jsonb_build_object('outcome', 'deleted', 'method_id', v_method.id, 'user_id', v_method.user_id,
                            'in_use', v_sub_id is not null, 'subscription_id', v_sub_id, 'subscription_status', v_sub_status,
                            'previous_status', v_method.status);
end;
$$;

-- 지문 백필: 값이 null일 때만 쓴다. outcome: set | already | not_found | conflict(같은 지문이 다른 행에 있음 — 운영 확인)
create or replace function public.billing_set_method_fingerprint(p_method uuid, p_fingerprint text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_current text;
begin
  if p_fingerprint is null or p_fingerprint = '' then
    raise exception 'fingerprint required' using errcode = '22023';
  end if;
  select billing_key_fingerprint into v_current from billing_methods where id = p_method for update;
  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;
  if v_current is not null then
    return jsonb_build_object('outcome', 'already');
  end if;
  begin
    update billing_methods set billing_key_fingerprint = p_fingerprint where id = p_method and billing_key_fingerprint is null;
  exception when unique_violation then
    return jsonb_build_object('outcome', 'conflict');
  end;
  return jsonb_build_object('outcome', 'set');
end;
$$;

-- 미확정 환불 재전송 기록(§1.1). requested·unknown일 때만 바꾼다.
-- same_error_count: 같은 코드가 이어지면 +1, 코드가 바뀌면 1, 코드가 없으면(타임아웃 등) 0.
create or replace function public.billing_note_refund_resend(
  p_refund uuid,
  p_code text,
  p_http_status int,
  p_next_check_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_refund payment_refunds%rowtype;
begin
  select * into v_refund from payment_refunds where id = p_refund for update;
  if not found or v_refund.status not in ('requested', 'unknown') then
    return jsonb_build_object('applied', false, 'status', v_refund.status);
  end if;
  update payment_refunds
     set resend_count = resend_count + 1,
         last_toss_code = p_code,
         last_toss_status = p_http_status,
         same_error_count = case
           when p_code is null then 0
           when last_toss_code is not distinct from p_code then same_error_count + 1
           else 1
         end,
         next_check_at = p_next_check_at
   where id = v_refund.id
  returning * into v_refund;
  return jsonb_build_object('applied', true, 'status', v_refund.status, 'resend_count', v_refund.resend_count,
                            'same_error_count', v_refund.same_error_count);
end;
$$;

-- 토스에서 일어난 취소(콘솔·늦게 반영된 우리 요청)를 주문에 반영한다(§3, DQ-11: 주문만 — 구독은 바꾸지 않는다).
-- p_cancels: 토스 Payment.cancels 중 DONE인 것 [{transaction_key, amount, canceled_at}].
-- 토스 취소 합계가 DB canceled_amount보다 큰 만큼만, 아직 반영하지 않은 취소(거래 키 기준)를 하나씩 반영한다:
--   같은 금액의 failed(UNRESOLVED_*·REPLAY_SERVER_ERROR) 환불이 있으면 그 행을 done으로(late_matched), 없으면 'ext_'||거래키 행을 만든다(external).
-- 진행 중(requested·unknown) 환불이 있으면 아무것도 하지 않는다(in_progress).
create or replace function public.billing_sync_external_cancel(p_order uuid, p_cancels jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order payment_orders%rowtype;
  v_refund payment_refunds%rowtype;
  v_cancel jsonb;
  v_tx text;
  v_amt int;
  v_cap int;
  v_toss_total int;
  v_gap int;
  v_canceled int;
  v_created int := 0;
  v_matched int := 0;
  v_matched_ids jsonb := '[]'::jsonb;
begin
  select * into v_order from payment_orders where id = p_order for update;
  if not found then
    return jsonb_build_object('applied', false, 'reason', 'not_found');
  end if;
  if v_order.status not in ('paid', 'partial_canceled', 'canceled', 'duplicate') then
    return jsonb_build_object('applied', false, 'reason', 'not_paid', 'order_status', v_order.status, 'canceled_amount', v_order.canceled_amount);
  end if;
  if exists (select 1 from payment_refunds where payment_order_id = v_order.id and status in ('requested', 'unknown')) then
    return jsonb_build_object('applied', false, 'reason', 'in_progress', 'order_status', v_order.status, 'canceled_amount', v_order.canceled_amount);
  end if;

  v_cap := coalesce(v_order.approved_amount, v_order.amount);
  select coalesce(sum((c.value ->> 'amount')::int), 0) into v_toss_total from jsonb_array_elements(coalesce(p_cancels, '[]'::jsonb)) c;
  v_gap := least(v_toss_total, v_cap) - v_order.canceled_amount;
  if v_gap <= 0 then
    return jsonb_build_object('applied', false, 'reason', 'no_gap', 'order_status', v_order.status, 'canceled_amount', v_order.canceled_amount);
  end if;
  v_canceled := v_order.canceled_amount;

  for v_cancel in
    select c.value from jsonb_array_elements(coalesce(p_cancels, '[]'::jsonb)) c order by c.value ->> 'canceled_at' nulls last
  loop
    v_tx := v_cancel ->> 'transaction_key';
    v_amt := (v_cancel ->> 'amount')::int;
    continue when v_tx is null or v_amt is null or v_amt <= 0 or v_amt > v_gap;
    -- 이미 반영한 취소(우리 done 환불의 거래 키 또는 앞선 외부 반영 행)는 건너뛴다.
    continue when exists (
      select 1 from payment_refunds
       where payment_order_id = v_order.id
         and status = 'done'
         and (toss_transaction_key = v_tx or idempotency_key = 'ext_' || v_tx)
    );

    select * into v_refund
      from payment_refunds
     where payment_order_id = v_order.id
       and status = 'failed'
       and amount = v_amt
       and error_code in ('UNRESOLVED_RELEASED', 'UNRESOLVED_EXPIRED', 'REPLAY_SERVER_ERROR')
     order by created_at
     limit 1
     for update;
    if found then
      update payment_refunds
         set status = 'done', toss_transaction_key = v_tx, error_code = 'LATE_REFUND_MATCHED', responded_at = now()
       where id = v_refund.id;
      v_matched := v_matched + 1;
      v_matched_ids := v_matched_ids || to_jsonb(v_refund.id);
    else
      insert into payment_refunds (payment_order_id, amount, reason, requested_by, entitlement_action, idempotency_key, status,
                                   toss_transaction_key, responded_at)
      values (v_order.id, v_amt, '토스 외부 취소 반영(일일 대조)', 'external:toss', 'none', 'ext_' || v_tx, 'done', v_tx, now())
      on conflict (idempotency_key) do nothing;
      continue when not found;
      v_created := v_created + 1;
    end if;
    v_gap := v_gap - v_amt;
    v_canceled := v_canceled + v_amt;
  end loop;

  if v_created + v_matched > 0 then
    update payment_orders
       set canceled_amount = v_canceled,
           status = case
             when status = 'duplicate' then status
             when v_canceled >= v_cap then 'canceled'
             else 'partial_canceled'
           end,
           attention = case
             when status = 'duplicate' and v_canceled >= v_cap then 'duplicate_refunded'
             else attention
           end
     where id = v_order.id
    returning * into v_order;
  end if;

  return jsonb_build_object('applied', v_created + v_matched > 0, 'reason', null, 'external_created', v_created, 'late_matched', v_matched,
                            'late_matched_refund_ids', v_matched_ids, 'order_status', v_order.status, 'canceled_amount', v_order.canceled_amount);
end;
$$;

-- 일일 대조 보고서 저장(실행일 KST 1행). 같은 날 다시 실행하면(partial 재개) 건수를 누적하고 창을 넓힌다. details는 최근 200건만.
create or replace function public.billing_save_reconcile_report(
  p_run_date date,
  p_window_start timestamptz,
  p_window_end timestamptz,
  p_toss_transactions int,
  p_orders_compared int,
  p_mismatches int,
  p_auto_fixed int,
  p_partial boolean,
  p_details jsonb
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into billing_reconcile_reports (run_date, window_start, window_end, toss_transactions, orders_compared, mismatches, auto_fixed,
                                         partial, details)
  values (p_run_date, p_window_start, p_window_end, coalesce(p_toss_transactions, 0), coalesce(p_orders_compared, 0),
          coalesce(p_mismatches, 0), coalesce(p_auto_fixed, 0), coalesce(p_partial, false), coalesce(p_details, '[]'::jsonb))
  on conflict (run_date) do update
     set window_start = least(billing_reconcile_reports.window_start, excluded.window_start),
         window_end = greatest(billing_reconcile_reports.window_end, excluded.window_end),
         toss_transactions = billing_reconcile_reports.toss_transactions + excluded.toss_transactions,
         orders_compared = billing_reconcile_reports.orders_compared + excluded.orders_compared,
         mismatches = billing_reconcile_reports.mismatches + excluded.mismatches,
         auto_fixed = billing_reconcile_reports.auto_fixed + excluded.auto_fixed,
         partial = excluded.partial,
         runs = billing_reconcile_reports.runs + 1,
         details = (
           select coalesce(jsonb_agg(d.value), '[]'::jsonb)
             from (
               select value from jsonb_array_elements(billing_reconcile_reports.details || excluded.details) with ordinality e(value, n)
                order by n desc
                limit 200
             ) d
         ),
         updated_at = now();
  return true;
end;
$$;

-- 갱신 미리보기(§4, 읽기 전용): claim(billing_claim_renewal)과 같은 조건 순서로 예상 결과를 낸다.
-- 대상: 토스 active 중 청구 시각(next_billing_at + 3시간)이 [p_from, p_to)인 구독.
-- predicted: already_ordered(이 기간 주문 있음) → no_card → guardian_missing → inflight(진행 중 주문, claim의 busy) → ok
create or replace function public.billing_list_renewal_preview(p_from timestamptz, p_to timestamptz, p_limit int)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(t.item order by t.attempt_at, t.sub_id), '[]'::jsonb)
    from (
      select s.id as sub_id,
             s.next_billing_at + interval '3 hours' as attempt_at,
             jsonb_build_object(
               'subscription_id', s.id,
               'user_id', s.user_id,
               'next_billing_at', s.next_billing_at,
               'attempt_at', s.next_billing_at + interval '3 hours',
               'current_period_end', s.current_period_end,
               'plan_id', s.plan_id,
               'amount', p.amount,
               'predicted', case
                 when exists (select 1 from payment_orders o
                               where o.subscription_id = s.id and o.period_start = s.current_period_end
                                 and o.status not in ('failed', 'duplicate')) then 'already_ordered'
                 when bm.status is distinct from 'active' then 'no_card'
                 when pr.age_declaration = 'minor_under_19' and not exists (
                   select 1 from guardian_consents g
                    where g.user_id = s.user_id and g.status = 'approved' and g.shown_plan_id = s.plan_id
                      and g.shown_amount = p.amount and g.shown_interval = p."interval") then 'guardian_missing'
                 when exists (select 1 from payment_orders o
                               where o.user_id = s.user_id and o.status in ('pending', 'unknown')) then 'inflight'
                 else 'ok'
               end
             ) as item
        from subscriptions s
        join plans p on p.id = s.plan_id
        left join billing_methods bm on bm.id = s.billing_method_id
        left join profiles pr on pr.id = s.user_id
       where s.provider = 'toss'
         and s.status = 'active'
         and s.next_billing_at is not null
         and s.next_billing_at + interval '3 hours' >= p_from
         and s.next_billing_at + interval '3 hours' < p_to
       order by s.next_billing_at, s.id
       limit greatest(coalesce(p_limit, 500), 1)
    ) t;
$$;

-- 결제일 지연 알림 대상 표시(§4 renewal_overdue): 결제일(KST) 12:00이 지났는데 아직 active(그 기간 결제 미반영)인 토스 구독.
-- overdue_alerted_for를 그 결제일로 바꾼 행만 돌려준다 → 결제일당 정확히 1회(동시 tick에도).
create or replace function public.billing_claim_overdue_alerts(p_now timestamptz, p_limit int)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rows jsonb;
begin
  with due as (
    select s.id
      from subscriptions s
     where s.provider = 'toss'
       and s.status = 'active'
       and s.next_billing_at is not null
       and s.current_period_end is not null
       and s.next_billing_at + interval '12 hours' <= p_now
       and p_now < s.current_period_end
       and s.overdue_alerted_for is distinct from (s.next_billing_at at time zone 'Asia/Seoul')::date
     order by s.next_billing_at
     limit greatest(coalesce(p_limit, 50), 1)
       for update of s skip locked
  ),
  marked as (
    update subscriptions s
       set overdue_alerted_for = (s.next_billing_at at time zone 'Asia/Seoul')::date
      from due
     where s.id = due.id
    returning s.id, s.user_id, s.next_billing_at, s.overdue_alerted_for, s.current_period_end
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'subscription_id', m.id,
           'user_id', m.user_id,
           'billing_date', m.overdue_alerted_for,
           'order_status', (select o.status from payment_orders o
                             where o.subscription_id = m.id and o.period_start = m.current_period_end
                             order by o.created_at desc limit 1)
         )), '[]'::jsonb)
    into v_rows
    from marked m;
  return v_rows;
end;
$$;

revoke execute on function public.billing_record_toss_webhook(text, text, text, timestamptz, text, jsonb, int) from public, anon, authenticated;
revoke execute on function public.billing_finish_toss_webhook(uuid, text, text, text, timestamptz) from public, anon, authenticated;
revoke execute on function public.billing_mark_method_deleted(text, timestamptz) from public, anon, authenticated;
revoke execute on function public.billing_set_method_fingerprint(uuid, text) from public, anon, authenticated;
revoke execute on function public.billing_note_refund_resend(uuid, text, int, timestamptz) from public, anon, authenticated;
revoke execute on function public.billing_sync_external_cancel(uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.billing_save_reconcile_report(date, timestamptz, timestamptz, int, int, int, int, boolean, jsonb) from public, anon, authenticated;
revoke execute on function public.billing_list_renewal_preview(timestamptz, timestamptz, int) from public, anon, authenticated;
revoke execute on function public.billing_claim_overdue_alerts(timestamptz, int) from public, anon, authenticated;

grant execute on function public.billing_record_toss_webhook(text, text, text, timestamptz, text, jsonb, int) to service_role;
grant execute on function public.billing_finish_toss_webhook(uuid, text, text, text, timestamptz) to service_role;
grant execute on function public.billing_mark_method_deleted(text, timestamptz) to service_role;
grant execute on function public.billing_set_method_fingerprint(uuid, text) to service_role;
grant execute on function public.billing_note_refund_resend(uuid, text, int, timestamptz) to service_role;
grant execute on function public.billing_sync_external_cancel(uuid, jsonb) to service_role;
grant execute on function public.billing_save_reconcile_report(date, timestamptz, timestamptz, int, int, int, int, boolean, jsonb) to service_role;
grant execute on function public.billing_list_renewal_preview(timestamptz, timestamptz, int) to service_role;
grant execute on function public.billing_claim_overdue_alerts(timestamptz, int) to service_role;

commit;
