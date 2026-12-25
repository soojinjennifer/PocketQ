/** 충전 1건 보호자 동의 마이그레이션 정적 검사(`guardianIdentityMigration.sql.test.ts`와 같은 방식). 실제 동작은 supabase/checks의 확인 SQL로 본다. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CREDIT_GUARDIAN_CONSENT_USABLE_MS } from "../../modules/billing/credits/creditGuardianConsents";

const SQL = readFileSync(
  fileURLToPath(new URL("../../../../../supabase/migrations/20270211000000_guardian_credit_consent.sql", import.meta.url)),
  "utf8",
);

function functionBody(name: string): string {
  const start = SQL.indexOf(`create or replace function public.${name}(`);
  if (start < 0) throw new Error(`${name} not found`);
  return SQL.slice(start, SQL.indexOf("$$;", start));
}

describe("20270211000000_guardian_credit_consent.sql", () => {
  it("한 트랜잭션이고 다시 실행해도 된다", () => {
    expect(SQL).toMatch(/^begin;$/m);
    expect(SQL.trimEnd().endsWith("commit;")).toBe(true);
    expect(SQL).not.toMatch(/add column (?!if not exists)/);
  });

  it("쓸 수 있는 동의: 충전 범위·승인·본인확인·7일(서버 상수와 같음)", () => {
    const body = functionBody("credit_guardian_consent_usable");
    expect(body).toContain("credit_packs");
    expect(body).toContain("approved");
    expect(body).toContain("identity_verified_at");
    expect(body).toContain("interval '7 days'");
    expect(CREDIT_GUARDIAN_CONSENT_USABLE_MS).toBe(7 * 24 * 60 * 60 * 1000);
  });

  it("승인 직전에 동의를 다시 확인하고, 유효하지 않으면 주문을 닫는다", () => {
    const body = functionBody("credit_order_begin_confirm");
    expect(body).toContain("credit_guardian_consent_usable");
    expect(body).toContain("guardian_consent_invalid");
    expect(body).toContain("GUARDIAN_CONSENT_INVALID");
    expect(functionBody("credit_order_create")).toContain("guardian_consent_invalid");
  });

  it("새 함수는 anon·authenticated가 실행할 수 없다", () => {
    expect(SQL).toMatch(/revoke (all|execute) on function public\.credit_guardian_consent_usable[^;]*(anon|public)/);
  });
});
