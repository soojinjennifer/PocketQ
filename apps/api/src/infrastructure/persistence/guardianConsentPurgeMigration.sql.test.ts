/** 보호자 동의 요청 삭제 마이그레이션 정적 검사. 실제 동작은 supabase/checks/guardian_consent_purge_verify.sql로 본다. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CREDIT_GUARDIAN_CONSENT_USABLE_MS } from "../../modules/billing/credits/creditGuardianConsents";

const SQL = readFileSync(
  fileURLToPath(new URL("../../../../../supabase/migrations/20270212000000_guardian_consent_purge.sql", import.meta.url)),
  "utf8",
);

describe("20270212000000_guardian_consent_purge.sql", () => {
  it("결제에 쓴 동의와 진행 중·결제된 주문의 동의는 고르지 않는다", () => {
    expect(SQL).toContain("g.consumed_order_id is null");
    expect(SQL).toContain("from subscription_consents s where s.guardian_consent_id = g.id");
    expect(SQL).toContain("o.status not in ('failed', 'expired')");
  });

  it("쓰지 않은 충전 동의는 쓸 수 있는 기간이 지난 뒤에만 지운다", () => {
    const days = Number(/g\.decided_at < now\(\) - interval '(\d+) days'/.exec(SQL)?.[1]);
    expect(days * 24 * 60 * 60 * 1000).toBeGreaterThan(CREDIT_GUARDIAN_CONSENT_USABLE_MS);
  });

  it("service_role만 실행한다", () => {
    expect(SQL).toContain("revoke execute on function public.billing_guardian_consents_purge(int) from public, anon, authenticated;");
    expect(SQL).toContain("grant execute on function public.billing_guardian_consents_purge(int) to service_role;");
  });
});
