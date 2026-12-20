/**
 * 선불 크레딧 C2 마이그레이션 정적 검사(로컬 Postgres 없음 — creditMigration.sql.test.ts와 같은 방식). SQL 본문에서 회귀하면 안 되는
 * 보호 장치를 문자열로 확인한다. 실제 동작은 `supabase/checks/billing_credits_c2_verify.sql`을 Supabase 테스트 브랜치에서 돌려 확인한다.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CONSENT_TYPES } from "validation";

const SQL = readFileSync(
  fileURLToPath(new URL("../../../../../supabase/migrations/20270206000000_billing_credits_c2.sql", import.meta.url)),
  "utf8",
);
const VERIFY = readFileSync(fileURLToPath(new URL("../../../../../supabase/checks/billing_credits_c2_verify.sql", import.meta.url)), "utf8");

function functionBody(name: string): string {
  const start = SQL.indexOf(`create or replace function public.${name}(`);
  if (start < 0) throw new Error(`${name} not found`);
  return SQL.slice(start, SQL.indexOf("$$;", start));
}

function tableBody(name: string): string {
  const start = SQL.indexOf(`create table if not exists ${name} (`);
  if (start < 0) throw new Error(`${name} not found`);
  return SQL.slice(start, SQL.indexOf(");\n", start));
}

const RPCS = [
  "credit_order_json",
  "credit_hold",
  "credit_order_create",
  "credit_order_begin_confirm",
  "credit_order_apply_paid",
  "credit_order_mark_failed",
  "credit_order_mark_unknown",
  "credit_order_expire_pending",
  "credit_refund_request",
  "credit_refund_apply",
  "credit_reconcile_report",
  "credit_auto_remainder_request",
];

describe("20270206000000_billing_credits_c2.sql", () => {
  it("한 트랜잭션(begin/commit)이고 이전 단계 파일을 고치지 않는다(재실행 안전 구문)", () => {
    expect(SQL.trimStart().split("\n").some((l) => l.trim() === "begin;")).toBe(true);
    expect(SQL.trimEnd().endsWith("commit;")).toBe(true);
    expect(SQL).toMatch(/alter table billing_settings add column if not exists credit_refund_notice text;/);
    expect(SQL).not.toMatch(/drop table/i);
  });

  it("credit_orders: cr_ + 32hex, 8개 상태, 탈퇴 시 user_id set null, 미성년은 보호자 동의 필수", () => {
    const table = tableBody("credit_orders");
    expect(table).toContain("check (order_id ~ '^cr_[0-9a-f]{32}$')");
    for (const status of ["pending", "confirming", "paid", "failed", "unknown", "expired", "canceled", "partial_canceled"]) expect(table).toContain(`'${status}'`);
    expect(table).toMatch(/user_id uuid references auth\.users\(id\) on delete set null/);
    expect(table).toMatch(/credit_orders_minor_guardian_required check \(age_declaration is distinct from 'minor_under_19' or guardian_consent_id is not null\)/);
    expect(table).not.toMatch(/\bip\b|user_agent/);
  });

  it("credit_refunds: 수수료 0, 3종 kind(+2차 apple_refund), 주문당 진행 중 환불 1건", () => {
    const table = tableBody("credit_refunds");
    expect(table).toMatch(/fee_amount int not null default 0 check \(fee_amount = 0\)/);
    for (const kind of ["withdrawal_7d", "paid_balance", "claim"]) expect(table).toContain(`'${kind}'`);
    expect(SQL).toMatch(/create unique index if not exists credit_refunds_active_order_key on credit_refunds \(credit_order_id\) where status in \('requested', 'unknown'\)/);
  });

  it("원장 유형에 refund_hold·refund·refund_release, consent_type에 validation 목록 전부(credit_purchase 포함)", () => {
    expect(SQL).toMatch(/check \(entry_type in \('grant', 'hold', 'commit', 'release', 'admin_grant', 'admin_revoke', 'refund_hold', 'refund', 'refund_release'\)\)/);
    const consent = SQL.slice(SQL.indexOf("consent_events_consent_type_check check"), SQL.indexOf("end if;", SQL.indexOf("consent_events_consent_type_check check")));
    for (const type of CONSENT_TYPES) expect(consent).toContain(`'${type}'`);
  });

  it("FIFO: credit_hold은 충전 거래(created_at, 주문/지급 키) 순서, 한 거래 안에서 유상 먼저", () => {
    const body = functionBody("credit_hold");
    expect(body).toMatch(/order by created_at asc,\s+coalesce\(credit_order_id::text, grant_key\) asc,\s+case kind when 'paid' then 0 else 1 end,\s+id asc/);
    expect(body).not.toMatch(/order by case kind when 'paid' then 0 else 1 end, created_at/);
  });

  it("주문 생성은 사용자별 advisory 잠금, 승인 중 주문이 있으면 만들지 않는다, 금액·크레딧은 credit_packs 값", () => {
    const body = functionBody("credit_order_create");
    expect(body).toMatch(/pg_advisory_xact_lock\(hashtextextended\('credit_order:' \|\| p_user::text, 0\)\)/);
    expect(body).toMatch(/status in \('confirming', 'unknown'\)/);
    expect(body).toMatch(/v_pack\.amount, v_pack\.credits, v_pack\.bonus_credits/);
    expect(body).toMatch(/'cf_' \|\| p_order_id/);
  });

  it("지급은 멱등: 이미 paid면 duplicate, 금액 불일치는 지급 없음, 원장 grant 키 = credit_order:{id}, 계정 → 주문 잠금 순서", () => {
    const body = functionBody("credit_order_apply_paid");
    expect(body).toMatch(/if v_order\.status in \('paid', 'canceled', 'partial_canceled'\) then\s+return jsonb_build_object\('outcome', 'duplicate'/);
    expect(body).toMatch(/if p_total_amount is distinct from v_order\.amount then\s+return jsonb_build_object\('outcome', 'amount_mismatch'/);
    expect(body).toMatch(/v_key := 'credit_order:' \|\| v_order\.id::text/);
    const account = body.indexOf("from credit_accounts where user_id = v_user for update");
    const order = body.indexOf("from credit_orders where order_id = p_order_id for update");
    expect(account).toBeGreaterThan(0);
    expect(order).toBeGreaterThan(account);
  });

  it("승인 시작은 pending에서만(CAS), unknown 표시는 confirming에서만", () => {
    expect(functionBody("credit_order_begin_confirm")).toMatch(/if v_order\.status <> 'pending' then/);
    expect(functionBody("credit_order_mark_unknown")).toMatch(/if v_order\.status <> 'confirming' then/);
  });

  it("승인 시작은 paymentKey를 저장하지 않는다(apply_paid만 저장) — 사용자 입력이 고유 열을 차지하지 않게", () => {
    const body = functionBody("credit_order_begin_confirm");
    expect(SQL).toMatch(/create or replace function public\.credit_order_begin_confirm\(p_order_id text\)/);
    expect(body).not.toMatch(/payment_key/);
    expect(functionBody("credit_order_apply_paid")).toMatch(/payment_key = coalesce\(p_payment_key, payment_key\)/);
  });

  it("주문 생성: 보여 준 금액·총 크레딧이 충전권과 다르면 conditions_changed, 판매 중지 충전권은 pack_not_found", () => {
    const body = functionBody("credit_order_create");
    expect(body).toMatch(/where id = p_pack_id and is_active/);
    expect(body).toMatch(/p_shown_amount is distinct from v_pack\.amount or p_shown_credits is distinct from v_pack\.credits \+ v_pack\.bonus_credits/);
    expect(body).toContain("'outcome', 'conditions_changed'");
  });

  it("환불 요청: 같은 키가 다른 주문·종류에 쓰였으면 key_conflict(잠금 전·후 두 곳)", () => {
    const body = functionBody("credit_refund_request");
    expect(body.match(/v_existing\.credit_order_id <> v_order\.id or v_existing\.kind <> p_kind/g)).toHaveLength(2);
  });

  it("환불 요청: 잠근 뒤 멱등 재확인, 진행 중·차감 예약·견적 변경·초과 검사, 회수 수량만 refund_hold", () => {
    const body = functionBody("credit_refund_request");
    for (const outcome of ["existing", "key_conflict", "order_not_found", "order_not_refundable", "refund_in_progress", "hold_active", "quote_changed", "exceeds", "requested"]) {
      expect(body).toContain(`'outcome', '${outcome}'`);
    }
    expect(body).toMatch(/'refund_hold', -v_total, -p_reclaim_paid, -p_reclaim_bonus/);
    const account = body.indexOf("from credit_accounts where id = v_account_id for update");
    const order = body.indexOf("from credit_orders where id = v_order.id for update");
    expect(account).toBeGreaterThan(0);
    expect(order).toBeGreaterThan(account);
  });

  it("환불 반영: done은 delta 0 원장 + 주문 canceled/partial_canceled, failed는 같은 lot 복구(refund_release)", () => {
    const body = functionBody("credit_refund_apply");
    expect(body).toMatch(/'refund', 0, 0, 0, v_balance/);
    expect(body).toMatch(/then 'canceled' else 'partial_canceled' end/);
    expect(body).toMatch(/update credit_lots set remaining_credits = remaining_credits \+ v_alloc\.credits where id = v_alloc\.lot_id/);
    expect(body).toMatch(/'refund_release', v_total/);
  });

  it("RLS deny-all, RPC는 모두 security definer + search_path 고정 + service_role만 실행", () => {
    expect(SQL).toMatch(/alter table public\.credit_orders enable row level security;/);
    expect(SQL).toMatch(/alter table public\.credit_refunds enable row level security;/);
    expect(SQL).toMatch(/revoke all on table public\.credit_orders from anon, authenticated;/);
    for (const name of RPCS) {
      const body = functionBody(name);
      expect(body, name).toMatch(/security definer/);
      expect(body, name).toMatch(/set search_path = public, pg_temp\n/);
      expect(SQL, name).toMatch(new RegExp(`revoke execute on function public\\.${name}\\([^)]*\\) from public, anon, authenticated;`));
      expect(SQL, name).toMatch(new RegExp(`grant execute on function public\\.${name}\\([^)]*\\) to service_role;`));
    }
  });

  it("남은 금액 자동 취소: kind auto_remainder, 키 cra_||order_id(주문당 1건), 지급된 주문 거부, 보내기 전만 금액 갱신, 반영 때 주문·원장 불변", () => {
    expect(SQL).toMatch(/kind in \('withdrawal_7d', 'paid_balance', 'claim', 'apple_refund', 'auto_remainder'\)/);
    const body = functionBody("credit_auto_remainder_request");
    expect(body).toMatch(/v_key := 'cra_' \|\| v_order\.order_id/);
    expect(body).toMatch(/from credit_orders where order_id = p_order_id for update/);
    expect(body).toContain("'outcome', 'order_granted'");
    expect(body).toMatch(/if v_refund\.status = 'requested' and v_refund\.refund_amount <> p_amount then/);
    expect(body).not.toMatch(/credit_ledger/);
    expect(functionBody("credit_refund_apply")).toMatch(/if v_refund\.kind <> 'auto_remainder' then\s+update credit_orders/);
    // 재실행 안전: 이미 적용된 테이블의 kind 제약도 바꾼다.
    expect(SQL).toMatch(/alter table credit_refunds drop constraint if exists credit_refunds_kind_check;\s+alter table credit_refunds add constraint credit_refunds_kind_check\s+check \(kind in \('withdrawal_7d', 'paid_balance', 'claim', 'apple_refund', 'auto_remainder'\)\);/);
    // 늦은 지급 차단: 지급 전 취소 주문은 apply_paid가 canceled_before_grant(금액 검사·지급보다 앞).
    const paid = functionBody("credit_order_apply_paid");
    expect(paid).toMatch(/v_order\.failure_code = 'TOSS_CANCELED_BEFORE_GRANT'\s+or exists \(select 1 from credit_refunds where credit_order_id = v_order\.id and kind = 'auto_remainder'\)/);
    expect(paid.indexOf("'canceled_before_grant'")).toBeLessThan(paid.indexOf("insert into credit_lots"));
  });

  it("guardian scope 변경은 이 파일에 없다(별도 마이그레이션)", () => {
    expect(SQL).not.toMatch(/alter table (public\.)?guardian_consents/);
    expect(SQL).not.toMatch(/consumed_order_id\s+uuid/);
  });

  it("검증 SQL은 쓰기 블록을 rollback으로 감싼다", () => {
    expect(VERIFY).toMatch(/rollback;/);
    expect(VERIFY).not.toMatch(/^\s*commit;/m);
  });
});
