/**
 * 보호자 본인확인 마이그레이션 정적 검사(`consentMigration.sql.test.ts`와 같은 방식). SQL 본문에서 회귀하면 안 되는 보호 장치를 문자열로 확인한다.
 * 메모리 저장소(`inMemoryBillingStore`)의 issueIdentityVerification·markIdentityVerified·decide가 이 RPC들과 같은 규칙을 따른다.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { GUARDIAN_IDENTITY_DAILY_START_LIMIT } from "../../modules/billing/guardianConsentService";

const SQL = readFileSync(
  fileURLToPath(new URL("../../../../../supabase/migrations/20270209000000_guardian_identity.sql", import.meta.url)),
  "utf8",
);

function functionBody(name: string): string {
  const start = SQL.indexOf(`create or replace function public.${name}(`);
  if (start < 0) throw new Error(`${name} not found`);
  return SQL.slice(start, SQL.indexOf("$$;", start));
}

describe("20270209000000_guardian_identity.sql", () => {
  it("오너 적용 안내가 있고 한 트랜잭션이다", () => {
    expect(SQL).toContain("오너만 적용한다");
    expect(SQL).toMatch(/^begin;$/m);
    expect(SQL.trimEnd().endsWith("commit;")).toBe(true);
  });

  it("본인확인 컬럼은 id·시각·방법·시작 횟수뿐이고 개인정보 컬럼은 없다(D4)", () => {
    for (const column of [
      "identity_verification_id text",
      "identity_verification_issued_at timestamptz",
      "identity_verified_at timestamptz",
      "identity_verification_method text",
      "identity_verification_start_count int not null default 0",
      "identity_verification_start_day date",
    ]) {
      expect(SQL).toContain(`alter table guardian_consents add column if not exists ${column};`);
    }
    const columns = [...SQL.matchAll(/add column if not exists (\w+)/g)].map((m) => m[1] ?? "");
    for (const column of columns) expect(column).not.toMatch(/name|phone|birth|_ci|_di|gender/);
    expect(SQL).toMatch(
      /create unique index if not exists guardian_consents_identity_verification_id_key\s+on guardian_consents \(identity_verification_id\)\s+where identity_verification_id is not null;/,
    );
  });

  it("토큰이 바뀌거나 expired가 되면 발급·확인 값을 비운다(시작 횟수는 유지)", () => {
    const body = functionBody("guardian_consents_identity_reset");
    expect(body).toMatch(/new\.token_hash is distinct from old\.token_hash/);
    expect(body).toMatch(/new\.status = 'expired' and old\.status is distinct from 'expired'/);
    for (const column of ["identity_verification_id", "identity_verification_issued_at", "identity_verified_at", "identity_verification_method"]) {
      expect(body).toContain(`new.${column} := null;`);
    }
    expect(body).not.toContain("identity_verification_start_count :=");
    expect(SQL).toMatch(/drop trigger if exists guardian_consents_identity_reset on guardian_consents;/);
    expect(SQL).toMatch(/before update on guardian_consents\s+for each row execute function public\.guardian_consents_identity_reset\(\)/);
  });

  it("발급: pending·만료 전·미확인만, KST 날짜별 횟수, 한도 초과는 rate_limited", () => {
    const body = functionBody("billing_guardian_identity_issue");
    expect(body).toMatch(/security definer/);
    expect(body).toMatch(/now\(\) at time zone 'Asia\/Seoul'/);
    expect(body).toMatch(/status = 'pending'\s+and token_expires_at > now\(\)\s+and identity_verified_at is null/);
    expect(body).toMatch(/identity_verification_start_count < p_max/);
    for (const reason of ["not_pending", "already_verified", "rate_limited"]) expect(body).toContain(`'${reason}'`);
    expect(GUARDIAN_IDENTITY_DAILY_START_LIMIT).toBe(5);
  });

  it("완료 기록은 CAS(같은 id·미확인·pending·만료 전)", () => {
    const body = functionBody("billing_guardian_identity_mark_verified");
    expect(body).toMatch(/identity_verification_id = p_verification_id\s+and identity_verified_at is null\s+and status = 'pending'\s+and token_expires_at > now\(\)/);
  });

  it("decide: 이전 5인자 함수를 지우고 p_require_identity default false로 다시 만든다. 승인 + 필요면 identity_verified_at 필수", () => {
    const drop = SQL.indexOf("drop function if exists public.billing_guardian_decide(text, text, text, text, text);");
    const create = SQL.indexOf("create or replace function public.billing_guardian_decide(");
    expect(drop).toBeGreaterThan(-1);
    expect(create).toBeGreaterThan(drop);
    const body = functionBody("billing_guardian_decide");
    expect(body).toMatch(/p_require_identity boolean default false/);
    expect(body).toMatch(/p_decision <> 'approve' or not coalesce\(p_require_identity, false\) or identity_verified_at is not null/);
    expect(body).toContain("'identity_required'");
    // 이전 본문 유지: pending·만료 전 조건, 승인일 때만 철회 토큰 해시.
    expect(body).toMatch(/status = 'pending'\s+and token_expires_at > now\(\)/);
    expect(body).toMatch(/revoke_token_hash = case when p_decision = 'approve' then p_revoke_hash else null end/);
  });

  it("실행 권한은 service_role만", () => {
    for (const signature of [
      "billing_guardian_identity_issue(uuid, text, int)",
      "billing_guardian_identity_mark_verified(uuid, text, text)",
      "billing_guardian_decide(text, text, text, text, text, boolean)",
    ]) {
      expect(SQL).toContain(`revoke execute on function public.${signature} from public, anon, authenticated;`);
      expect(SQL).toContain(`grant execute on function public.${signature} to service_role;`);
    }
    expect(SQL).toContain("revoke execute on function public.guardian_consents_identity_reset() from public, anon, authenticated;");
  });

  it("정기 갱신 RPC는 건드리지 않는다(D5)", () => {
    expect(SQL).not.toMatch(/function public\.billing_(renewal|claim|undo)/);
  });
});
