/**
 * Basic 즉시 중도해지·환불 마이그레이션(20270203000000) 정적 검사. 이 저장소에는 DB 통합 테스트 틀이 없어서(로컬 Postgres 없음)
 * 회귀하면 안 되는 보호 장치와 TS 거울(`basicRefundRules.ts`)과 같은 식을 문자열로 확인한다. 실제 동작은 파일 끝 "적용 뒤 확인" 쿼리로 본다.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SQL = readFileSync(
  fileURLToPath(new URL("../../../../../supabase/migrations/20270203000000_basic_immediate_refund.sql", import.meta.url)),
  "utf8",
);

function functionBody(name: string): string {
  const start = SQL.indexOf(`create or replace function public.${name}(`);
  if (start < 0) throw new Error(`${name} not found`);
  const end = SQL.indexOf("$$;", SQL.indexOf("$$", start) + 2);
  return SQL.slice(start, end);
}

const FUNCTIONS = [
  "billing_full_refund_deadline(timestamptz)",
  "billing_basic_cycle_refund(timestamptz, timestamptz, timestamptz, int, int, timestamptz, timestamptz)",
  "billing_termination_view(uuid, text)",
  "billing_user_terminate_and_refund(uuid, timestamptz, text)",
  "billing_record_first_paid_use(uuid, timestamptz)",
];

describe("20270203000000_basic_immediate_refund.sql", () => {
  it("한 트랜잭션이고 재실행 안전하다", () => {
    expect(SQL).toMatch(/^begin;$/m);
    expect(SQL).toMatch(/^commit;$/m);
    expect(SQL).toMatch(/alter table payment_orders add column if not exists first_paid_use_at timestamptz;/);
    expect(SQL).toMatch(/create table if not exists basic_terminations/);
    expect(SQL).toMatch(/alter table payment_refunds add column if not exists termination_id uuid references basic_terminations\(id\)/);
  });

  it("cancel_source에 user_refund를 더하고 기존 값은 모두 유지한다", () => {
    expect(SQL).toMatch(/drop constraint if exists subscriptions_cancel_source_check/);
    expect(SQL).toMatch(/cancel_source in \('user', 'guardian_revoked', 'card_deleted', 'admin', 'app_store', 'user_refund'\)/);
  });

  it("basic_terminations는 서버 전용(RLS on·anon/authenticated 회수)이고 구독당 1건·키 unique다", () => {
    expect(SQL).toMatch(/alter table public\.basic_terminations enable row level security;/);
    expect(SQL).toMatch(/revoke all on table public\.basic_terminations from anon, authenticated;/);
    expect(SQL).toMatch(/idempotency_key text not null unique/);
    expect(SQL).toMatch(/constraint basic_terminations_one_per_subscription unique \(subscription_id\)/);
  });

  it("7일 경계: 결제일 KST 날짜 + 8일 00:00 KST(배타적)", () => {
    const body = functionBody("billing_full_refund_deadline");
    expect(body).toContain("((((p_paid_at at time zone 'Asia/Seoul')::date + 8)::timestamp) at time zone 'Asia/Seoul')");
  });

  it("회차 환불 식이 TS 거울과 같다(전액 조건·초 단위 floor·올림 나눗셈·잔여 ≥ 0·미환불 상한)", () => {
    const body = functionBody("billing_basic_cycle_refund");
    expect(body).toContain("floor(extract(epoch from (p_period_end - p_period_start)))");
    expect(body).toContain("floor(extract(epoch from (p_period_end - greatest(p_now, p_period_start))))");
    expect(body).toMatch(/least\(greatest\(.*, 0\), v_total\)/);
    expect(body).toContain("if p_now < v_deadline and p_first_paid_use_at is null then");
    expect(body).toContain("(p_paid_amount::bigint * v_remaining + v_total - 1) / v_total");
    expect(body).toContain("v_amount := least(v_amount, v_unrefunded::bigint);");
    expect(body).toContain("public.billing_full_refund_deadline(coalesce(p_paid_at, p_period_start))");
  });

  it("즉시 해지 RPC: 같은 키 → 구독 잠금 → 주문 잠금 → 진행 중 환불 확인 → 접수·환불 행 → 권한 종료 순서", () => {
    const body = functionBody("billing_user_terminate_and_refund");
    expect(body).toMatch(/security definer\s+set search_path = public/);
    const keyCheck = body.indexOf("from basic_terminations where idempotency_key = p_idempotency_key");
    const subLock = body.indexOf("status in ('incomplete', 'active', 'cancel_scheduled', 'past_due')\n   for update");
    const orderLock = body.indexOf("period_end > p_now\n   order by period_start\n   for update");
    const inProgress = body.indexOf("r.status in ('requested', 'unknown')");
    const insertTerm = body.indexOf("insert into basic_terminations");
    const insertRefund = body.indexOf("insert into payment_refunds");
    const endEntitlement = body.indexOf("update subscriptions");
    for (const [label, at] of Object.entries({ keyCheck, subLock, orderLock, inProgress, insertTerm, insertRefund, endEntitlement })) {
      expect(at, label).toBeGreaterThan(0);
    }
    expect(keyCheck).toBeLessThan(subLock);
    expect(subLock).toBeLessThan(orderLock);
    expect(orderLock).toBeLessThan(inProgress);
    expect(inProgress).toBeLessThan(insertTerm);
    expect(insertTerm).toBeLessThan(insertRefund);
    expect(insertRefund).toBeLessThan(endEntitlement);
  });

  it("즉시 해지 RPC: 권한 종료(refunded·user_refund) + 다음 결제 중단 + 환불 행 requested·none·termination_id, 금액은 p_now 기준", () => {
    const body = functionBody("billing_user_terminate_and_refund");
    expect(body).toMatch(/set status = 'refunded',\s+refunded_at = p_now,\s+cancel_requested_at = p_now,\s+cancel_source = 'user_refund',\s+next_billing_at = null/);
    expect(body).toMatch(/values \(v_order\.id, v_amount,[\s\S]*'none', 'ur_' \|\| v_term\.id::text \|\| '_' \|\| v_order\.order_id, 'requested', v_term\.id\)/);
    expect(body).toMatch(/billing_basic_cycle_refund\([\s\S]*v_order\.first_paid_use_at, p_now\)/);
    expect(body).toContain("coalesce(v_order.approved_amount, v_order.amount), v_order.canceled_amount");
    // 다른 사용자의 키는 돌려주지 않는다.
    expect(body).toContain("if v_term.user_id is distinct from p_user then");
    // 토스 구독만, 기간 안만.
    expect(body).toContain("if v_sub.provider <> 'toss' then");
    expect(body).toContain("p_now >= v_sub.current_period_end");
  });

  it("첫 유료 이용 기록: 토스 진행 중 구독의 지금 회차 주문에 한 번만", () => {
    const body = functionBody("billing_record_first_paid_use");
    expect(body).toContain("s.provider = 'toss'");
    expect(body).toContain("o.status in ('paid', 'partial_canceled')");
    expect(body).toContain("o.period_start <= p_now");
    expect(body).toContain("o.period_end > p_now");
    expect(body).toContain("where id = v_order.id and first_paid_use_at is null");
  });

  it("함수 실행 권한은 service_role만", () => {
    for (const signature of FUNCTIONS) {
      expect(SQL, signature).toContain(`revoke execute on function public.${signature} from public, anon, authenticated;`);
      expect(SQL, signature).toContain(`grant execute on function public.${signature} to service_role;`);
    }
    expect(SQL).not.toMatch(/grant execute[^;]*to (anon|authenticated)/);
  });
});
