/**
 * 선불 크레딧 C1 마이그레이션 정적 검사. 이 저장소에는 DB 통합 테스트 틀이 없어서(로컬 Postgres 없음) SQL 본문에서
 * 회귀하면 안 되는 보호 장치를 문자열로 확인한다. 실제 동작 확인은 `supabase/checks/billing_credits_verify.sql`(V3·V4)을
 * Supabase 테스트 브랜치에서 돌린다.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SQL = readFileSync(
  fileURLToPath(new URL("../../../../../supabase/migrations/20270126000000_billing_credits.sql", import.meta.url)),
  "utf8",
);

/** `create or replace function public.<name>(` 부터 다음 `$$;`까지. */
function functionBody(name: string): string {
  const start = SQL.indexOf(`create or replace function public.${name}(`);
  if (start < 0) throw new Error(`${name} not found`);
  const end = SQL.indexOf("$$;", start);
  return SQL.slice(start, end);
}

describe("20270126000000_billing_credits.sql", () => {
  it("HIGH-1: 사용자 역할의 problems insert/update는 source_problem_id를 쓸 수 없다", () => {
    const body = functionBody("problems_guard_source_problem_id");
    expect(body).toMatch(/current_user in \('anon', 'authenticated'\)/);
    expect(body).toMatch(/new\.source_problem_id := null/);
    expect(body).toMatch(/new\.source_problem_id := old\.source_problem_id/);
    expect(SQL).toMatch(/create trigger problems_guard_source_problem_id\s+before insert or update on problems\s+for each row/);
  });

  it("HIGH-2: 원장은 UPDATE·DELETE·TRUNCATE가 막히고, 탈퇴 시 user_id null만 허용한다", () => {
    const body = functionBody("credit_ledger_append_only");
    expect(body).toMatch(/raise exception 'credit_ledger is append-only/);
    expect(body).toMatch(/\(to_jsonb\(new\) - 'user_id'\) = \(to_jsonb\(old\) - 'user_id'\)/);
    expect(SQL).toMatch(/before update or delete on credit_ledger\s+for each row execute function public\.credit_ledger_append_only\(\)/);
    expect(SQL).toMatch(/before truncate on credit_ledger\s+for each statement execute function public\.credit_ledger_append_only\(\)/);
    // 탈퇴 cascade 경로: 원장의 user_id FK는 set null(삭제 아님)
    const ledgerTable = SQL.slice(SQL.indexOf("create table if not exists credit_ledger"), SQL.indexOf("create index if not exists credit_ledger_account_created_idx"));
    expect(ledgerTable).toMatch(/user_id uuid references auth\.users\(id\) on delete set null/);
  });

  it("MEDIUM-1: 잔액·차감을 잠그는 함수는 모두 계정 → 차감 순서로 잠근다", () => {
    for (const name of ["credit_commit", "credit_release"]) {
      const body = functionBody(name);
      const account = body.indexOf("from credit_accounts where id = v_account_id for update");
      const charge = body.indexOf("from credit_charges where id = p_charge_id for update");
      expect(account, name).toBeGreaterThan(0);
      expect(charge, name).toBeGreaterThan(account);
    }
  });

  it("RPC는 service_role만 실행한다", () => {
    for (const name of [
      "credit_grant",
      "credit_hold",
      "credit_commit",
      "credit_release",
      "credit_sweep_holds",
      "credit_admin_adjust",
      "credit_chat_count",
      "credit_precall_take",
    ]) {
      expect(SQL).toMatch(new RegExp(`revoke execute on function public\\.${name}\\([^)]*\\) from public, anon, authenticated;`));
      expect(SQL).toMatch(new RegExp(`grant execute on function public\\.${name}\\([^)]*\\) to service_role;`));
    }
  });
});
