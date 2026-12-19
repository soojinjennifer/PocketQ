/**
 * 정책 2026-12 P1b 4번 — 동의 기록의 IP·User-Agent 비우기 마이그레이션 정적 검사(`consentMigration.sql.test.ts`와 같은 방식).
 * 로컬 Postgres가 없어 SQL 본문에서 회귀하면 안 되는 성질(null 처리만, drop 없음, 재실행 안전)을 문자열로 확인한다.
 */
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const DIR = fileURLToPath(new URL("../../../../../supabase/migrations/", import.meta.url));
const SQL = readFileSync(`${DIR}20270204000000_consent_ip_ua_purge.sql`, "utf8");
/** 주석을 뺀 실행 문장. */
const BODY = SQL.split("\n")
  .filter((line) => !line.trimStart().startsWith("--"))
  .join("\n");

describe("20270204000000_consent_ip_ua_purge.sql", () => {
  it("한 트랜잭션이다", () => {
    expect(BODY).toMatch(/^begin;$/m);
    expect(BODY.trimEnd().endsWith("commit;")).toBe(true);
  });

  it("subscription_consents ip·user_agent를 null로, 값이 남은 행만(재실행 안전)", () => {
    expect(BODY).toMatch(/update subscription_consents\s+set ip = null,\s+user_agent = null\s+where ip is not null\s+or user_agent is not null;/);
  });

  it("guardian_consents 결정·철회 IP·UA 네 컬럼을 null로, 값이 남은 행만", () => {
    expect(BODY).toMatch(
      /update guardian_consents\s+set decided_ip = null,\s+decided_user_agent = null,\s+revoked_ip = null,\s+revoked_user_agent = null\s+where decided_ip is not null\s+or decided_user_agent is not null\s+or revoked_ip is not null\s+or revoked_user_agent is not null;/,
    );
  });

  it("컬럼·표를 지우지 않는다(D-15 1단계)", () => {
    expect(BODY).not.toMatch(/\bdrop\b/i);
    expect(BODY).not.toMatch(/\bdelete\b/i);
    expect(BODY).not.toMatch(/\balter\b/i);
    expect(BODY).not.toMatch(/\btruncate\b/i);
  });

  it("두 표에 UPDATE를 막는 트리거가 앞선 마이그레이션에 없다(주석의 확인 내용과 같다)", () => {
    const earlier = readdirSync(DIR)
      .filter((name) => name.endsWith(".sql") && name < "20270204000000")
      .map((name) => readFileSync(`${DIR}${name}`, "utf8"))
      .join("\n");
    expect(earlier).not.toMatch(/create trigger[^;]*\bon\s+(public\.)?(subscription_consents|guardian_consents)\b/i);
    expect(SQL).toContain("subscription_consents·guardian_consents에는 트리거가 없다");
  });
});
