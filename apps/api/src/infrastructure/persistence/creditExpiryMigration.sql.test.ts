/**
 * 크레딧 이용 기간 1년 마이그레이션 정적 검사(로컬 Postgres 없음 — creditC2Migration.sql.test.ts와 같은 방식).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (name: string) => readFileSync(fileURLToPath(new URL(`../../../../../supabase/migrations/${name}`, import.meta.url)), "utf8");
const SQL = read("20270208000000_credit_expiry_1y.sql");
const C2 = read("20270206000000_billing_credits_c2.sql");

function functionBody(sql: string, name: string): string {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  if (start < 0) throw new Error(`${name} not found`);
  return sql.slice(start, sql.indexOf("$$;", start));
}

describe("20270208000000_credit_expiry_1y.sql", () => {
  it("한 트랜잭션이고 원장 유형에 expire를 더한다(기존 유형 유지)", () => {
    expect(SQL.trimStart().startsWith("--")).toBe(true);
    expect(SQL).toContain("\nbegin;\n");
    expect(SQL.trimEnd().endsWith("commit;")).toBe(true);
    expect(SQL).toContain("'refund_hold', 'refund', 'refund_release', 'expire'");
  });

  it("충전 지급 lot은 승인 시각 + 1년, 나머지 본문은 C2와 같다", () => {
    const body = functionBody(SQL, "credit_order_apply_paid");
    expect(body).toContain("v_expires := coalesce(p_approved_at, now()) + interval '1 year';");
    expect(body.match(/v_expires, v_key/g)).toHaveLength(2);
    const normalized = body.replace(/\n {2}-- 이용 기간:[^\n]*\n {2}v_expires := [^\n]*\n/, "\n").replace("  v_expires timestamptz;\n", "").replaceAll("v_expires, v_key", "null, v_key");
    expect(normalized).toBe(functionBody(C2, "credit_order_apply_paid"));
  });

  it("credit_hold는 잔액 판정 전에 그 계정 만료를 정리하고, 나머지는 C2와 같다", () => {
    const body = functionBody(SQL, "credit_hold");
    const expireAt = body.indexOf("perform public.credit_expire_account(v_account.id);");
    expect(expireAt).toBeGreaterThan(0);
    expect(expireAt).toBeLessThan(body.indexOf("v_account.balance < p_credits"));
    const normalized = body.replace(/\n {2}-- 이용 기간[^\n]*\n {2}if v_has_account then\n[^\n]*\n[^\n]*\n {2}end if;\n/, "");
    expect(normalized).toBe(functionBody(C2, "credit_hold"));
  });

  it("만료 정리는 계정을 먼저 잠그고(잠금 순서 accounts → lots), 기간 지난 lot만 0으로 만들며 원장에 남긴다", () => {
    const body = functionBody(SQL, "credit_expire_account");
    expect(body.indexOf("from credit_accounts where id = p_account_id for update")).toBeLessThan(body.indexOf("from credit_lots"));
    expect(body).toContain("expires_at <= now()");
    expect(body).toContain("'expire'");
  });

  it("새 함수는 service_role만 실행한다", () => {
    for (const sig of ["credit_expire_account(uuid)", "credit_expire_lots(int)"]) {
      expect(SQL).toContain(`revoke execute on function public.${sig} from public, anon, authenticated;`);
      expect(SQL).toContain(`grant execute on function public.${sig} to service_role;`);
    }
  });
});
