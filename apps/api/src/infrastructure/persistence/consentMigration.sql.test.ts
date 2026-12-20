/**
 * 동의 이력 마이그레이션 정적 검사(`creditMigration.sql.test.ts`와 같은 방식). 로컬 Postgres가 없어 SQL 본문에서 회귀하면 안 되는
 * 보호 장치를 문자열로 확인한다.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CONSENT_RETENTION_CLASSES, CONSENT_TYPES } from "validation";

const SQL = readFileSync(
  fileURLToPath(new URL("../../../../../supabase/migrations/20270202000000_consent_events.sql", import.meta.url)),
  "utf8",
);

function functionBody(name: string): string {
  const start = SQL.indexOf(`create or replace function public.${name}(`);
  if (start < 0) throw new Error(`${name} not found`);
  return SQL.slice(start, SQL.indexOf("$$;", start));
}

function tableBody(name: string): string {
  const start = SQL.indexOf(`create table if not exists ${name} (`);
  if (start < 0) throw new Error(`${name} not found`);
  return SQL.slice(start, SQL.indexOf("\n);", start));
}

describe("20270202000000_consent_events.sql", () => {
  it("한 트랜잭션이다", () => {
    expect(SQL).toMatch(/^begin;$/m);
    expect(SQL.trimEnd().endsWith("commit;")).toBe(true);
  });

  it("consent_events에 필요한 컬럼이 있고 IP·User-Agent 컬럼은 없다", () => {
    const table = tableBody("consent_events");
    for (const column of [
      "event_id uuid primary key",
      "subject_user_id uuid references auth.users(id) on delete set null",
      "pending_subject_id text",
      "actor_type text not null",
      "guardian_reference text",
      "consent_type text not null",
      "document_version text not null",
      "document_ref text",
      "scope jsonb not null",
      "occurred_at timestamptz not null default now()",
      "action text not null",
      "verification_method text",
      "verification_reference text",
      "linked_order_id text",
      "linked_subscription_id text",
      "retention_class text not null",
      "idempotency_key text not null",
    ]) {
      expect(table, column).toContain(column);
    }
    expect(table).not.toMatch(/\bip\b|ip_address|user_agent|useragent/i);
    expect(SQL).toMatch(/create unique index if not exists consent_events_idempotency_key_idx on consent_events \(idempotency_key\)/);
  });

  it("동의 유형·보관 등급 check가 validation 목록과 같다", () => {
    const table = tableBody("consent_events");
    // credit_purchase는 C2 마이그레이션(20270206000000_billing_credits_c2.sql)이 check를 다시 만들며 더한다(creditC2Migration.sql.test.ts).
    for (const type of CONSENT_TYPES.filter((t) => t !== "credit_purchase")) expect(table).toContain(`'${type}'`);
    for (const retention of CONSENT_RETENTION_CLASSES) expect(table).toContain(`'${retention}'`);
    expect(table).toMatch(/action in \('agree', 'decline', 'withdraw'\)/);
    expect(table).toMatch(/actor_type in \('self', 'guardian'\)/);
  });

  it("삽입 시각은 서버 시각으로 덮어쓴다", () => {
    expect(functionBody("consent_events_check_insert")).toMatch(/new\.occurred_at := now\(\)/);
  });

  it("UPDATE·DELETE·TRUNCATE를 막고, 탈퇴 set null과 파기 함수만 예외다", () => {
    const body = functionBody("consent_events_append_only");
    expect(body).toMatch(/raise exception 'consent_events is append-only/);
    expect(body).toMatch(/\(to_jsonb\(new\) - 'subject_user_id'\) = \(to_jsonb\(old\) - 'subject_user_id'\)/);
    expect(body).toMatch(/current_setting\('consent_events\.purging', true\) = 'on'/);
    expect(SQL).toMatch(/before update or delete on consent_events\s+for each row execute function public\.consent_events_append_only\(\)/);
    expect(SQL).toMatch(/before truncate on consent_events\s+for each statement execute function public\.consent_events_append_only\(\)/);
  });

  it("파기 함수는 security definer이고 트랜잭션 로컬 설정만 켠다, service_role만 실행", () => {
    const body = functionBody("consent_events_purge_expired");
    expect(body).toMatch(/security definer/);
    expect(body).toMatch(/set search_path = public/);
    expect(body).toMatch(/set_config\('consent_events\.purging', 'on', true\)/);
    expect(body).toMatch(/interval '5 years'/);
    expect(body).toMatch(/interval '5 days'/);
    expect(SQL).toMatch(/revoke execute on function public\.consent_events_purge_expired\(timestamptz\) from public, anon, authenticated;/);
    expect(SQL).toMatch(/grant execute on function public\.consent_events_purge_expired\(timestamptz\) to service_role;/);
  });

  it("RLS를 켜고 클라이언트 권한을 모두 회수한다. service_role은 consent_events에 select·insert만", () => {
    for (const table of ["consent_events", "legal_notice_deliveries"]) {
      expect(SQL).toContain(`alter table public.${table} enable row level security;`);
      expect(SQL).toContain(`revoke all on table public.${table} from anon, authenticated;`);
    }
    // service_role의 기본 권한을 먼저 모두 회수한 뒤 select·insert만 다시 준다(순서 중요).
    const revokeServiceRole = SQL.indexOf("revoke all on table public.consent_events from service_role;");
    const grantServiceRole = SQL.indexOf("grant select, insert on table public.consent_events to service_role;");
    expect(revokeServiceRole).toBeGreaterThan(-1);
    expect(grantServiceRole).toBeGreaterThan(revokeServiceRole);
    expect(SQL).not.toMatch(/grant [a-z, ]*(update|delete)[a-z, ]* on table public\.consent_events/);
    expect(SQL).not.toMatch(/create policy/);
  });

  it("legal_notice_deliveries: (notice_id, user_id) 고유, 원문 주소 없음, 탈퇴 시 삭제", () => {
    const table = tableBody("legal_notice_deliveries");
    expect(table).toMatch(/unique \(notice_id, user_id\)/);
    expect(table).toContain("user_id uuid not null references auth.users(id) on delete cascade");
    expect(table).toContain("email_hash text");
    expect(table).toMatch(/status in \('sending', 'sent', 'retry', 'failed'\)/);
    for (const column of ["attempted_at timestamptz", "sent_at timestamptz", "error text"]) expect(table).toContain(column);
    expect(table).not.toMatch(/\bemail text|email_address/);
  });
});
