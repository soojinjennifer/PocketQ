import type { SupabaseClient } from "@supabase/supabase-js";
import type { BillingProvider, GuardianRelation, SubscriptionStatus } from "shared-types";
import { getSupabaseServerClient } from "../supabase/client";
import { isUniqueViolation } from "./billingCheckoutRepository";

/**
 * 보호자 동의 저장소(L1_BILLING §4.5, 결제 Phase 2). 토큰은 sha256 해시로만 저장·조회한다. 원문 연락처는 AES-GCM 암호문.
 * 결정·철회처럼 여러 행이 함께 바뀌는 전이는 RPC(`billing_guardian_decide`·`billing_guardian_revoke`)로 한다(F4·F11).
 */

export type GuardianConsentRowStatus = "pending" | "approved" | "declined" | "expired" | "revoked";

export interface GuardianConsentRecord {
  id: string;
  userId: string;
  guardianName: string;
  guardianRelation: GuardianRelation;
  /** AES-GCM 암호문(`v1:…`). */
  guardianContactEncrypted: string;
  guardianContactMasked: string | null;
  tokenHash: string;
  tokenExpiresAt: Date;
  status: GuardianConsentRowStatus;
  shownPlanId: string | null;
  shownAmount: number | null;
  shownInterval: string | null;
  termsVersion: string | null;
  decidedAt: Date | null;
  revokedAt: Date | null;
  sendCount: number;
  lastSentAt: Date | null;
  nameAttempts: number;
  createdAt: Date;
}

export interface NewGuardianConsent {
  id: string;
  userId: string;
  guardianName: string;
  guardianRelation: GuardianRelation;
  guardianContactEncrypted: string;
  guardianContactMasked: string;
  tokenHash: string;
  tokenExpiresAt: Date;
  shownPlanId: string;
  shownAmount: number;
  shownInterval: string;
  termsVersion: string;
  sendCount: number;
  createdAt: Date;
}

export type PendingPatch = Omit<NewGuardianConsent, "id" | "userId" | "createdAt">;

export interface ConsentCondition {
  planId: string;
  amount: number;
  interval: string;
}

export interface GuardianDecideInput {
  tokenHash: string;
  decision: "approve" | "decline";
  revokeHash: string | null;
}

export interface GuardianRevokeResult {
  applied: boolean;
  status: GuardianConsentRowStatus | null;
  provider: BillingProvider | null;
  subscriptionStatus: SubscriptionStatus | null;
  currentPeriodEnd: Date | null;
}

export interface StudentInfo {
  nickname: string | null;
  email: string | null;
}

export interface GuardianConsentRepository {
  getLatest(userId: string): Promise<GuardianConsentRecord | null>;
  findPending(userId: string): Promise<GuardianConsentRecord | null>;
  /** 같은 조건(플랜·금액·주기)으로 승인된 동의(L1 §4.5 "같은 조건이면 재사용"). */
  findApproved(userId: string, condition: ConsentCondition): Promise<GuardianConsentRecord | null>;
  /** 23505(학생당 pending 1건)면 conflict. */
  insertPending(input: NewGuardianConsent): Promise<{ record: GuardianConsentRecord } | { conflict: true }>;
  /** pending인 행만 수정(정보 수정·토큰 재발급 — 이전 토큰 무효). */
  updatePending(id: string, patch: PendingPatch): Promise<GuardianConsentRecord | null>;
  markSent(id: string, sendCount: number, sentAt: Date): Promise<void>;
  /** pending → expired(조건부). */
  markExpired(id: string): Promise<void>;
  findByTokenHash(tokenHash: string): Promise<GuardianConsentRecord | null>;
  findByRevokeHash(revokeHash: string): Promise<GuardianConsentRecord | null>;
  /**
   * 이름 불일치 1회 기록 — RPC `billing_guardian_name_mismatch`가 `name_attempts = name_attempts + 1`을 원자적으로 하고
   * maxAttempts에 닿으면 같은 UPDATE로 expired로 바꾼다(병렬 오답도 하나씩 센다). pending이 아니면 null.
   */
  recordNameMismatch(id: string, maxAttempts: number): Promise<number | null>;
  decide(input: GuardianDecideInput): Promise<{ applied: boolean; status: GuardianConsentRowStatus | null }>;
  revoke(revokeHash: string): Promise<GuardianRevokeResult>;
  /** 학생 닉네임·이메일(auth.admin.getUserById). 전체 이메일은 서비스가 마스킹해서만 내보낸다. */
  getStudent(userId: string): Promise<StudentInfo | null>;
}

const CONSENT_COLUMNS =
  "id,user_id,guardian_name,guardian_relation,guardian_contact,guardian_contact_masked,token_hash,token_expires_at,status,shown_plan_id,shown_amount,shown_interval,terms_version,decided_at,revoked_at,send_count,last_sent_at,name_attempts,created_at";
const ROW_STATUSES: readonly GuardianConsentRowStatus[] = ["pending", "approved", "declined", "expired", "revoked"];
const SUBSCRIPTION_STATUSES: readonly SubscriptionStatus[] = ["incomplete", "active", "cancel_scheduled", "past_due", "expired", "refunded"];

function asRow(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function toDate(value: unknown): Date | null {
  if (typeof value !== "string" || value === "") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function str(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function int(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function requireValue<T>(value: T | null, field: string): T {
  if (value === null) throw new Error(`[guardianConsentRepository] ${field} 값이 올바르지 않습니다.`);
  return value;
}

function rowStatus(value: unknown): GuardianConsentRowStatus | null {
  return typeof value === "string" && (ROW_STATUSES as readonly string[]).includes(value) ? (value as GuardianConsentRowStatus) : null;
}

function relation(value: unknown): GuardianRelation {
  if (value === "father" || value === "mother" || value === "legal_guardian") return value;
  throw new Error("[guardianConsentRepository] guardian_relation 값이 올바르지 않습니다.");
}

function mapConsent(row: Record<string, unknown>): GuardianConsentRecord {
  return {
    id: requireValue(str(row["id"]), "id"),
    userId: requireValue(str(row["user_id"]), "user_id"),
    guardianName: requireValue(str(row["guardian_name"]), "guardian_name"),
    guardianRelation: relation(row["guardian_relation"]),
    guardianContactEncrypted: requireValue(str(row["guardian_contact"]), "guardian_contact"),
    guardianContactMasked: str(row["guardian_contact_masked"]),
    tokenHash: requireValue(str(row["token_hash"]), "token_hash"),
    tokenExpiresAt: requireValue(toDate(row["token_expires_at"]), "token_expires_at"),
    status: requireValue(rowStatus(row["status"]), "status"),
    shownPlanId: str(row["shown_plan_id"]),
    shownAmount: typeof row["shown_amount"] === "number" ? row["shown_amount"] : null,
    shownInterval: str(row["shown_interval"]),
    termsVersion: str(row["terms_version"]),
    decidedAt: toDate(row["decided_at"]),
    revokedAt: toDate(row["revoked_at"]),
    sendCount: int(row["send_count"]),
    lastSentAt: toDate(row["last_sent_at"]),
    nameAttempts: int(row["name_attempts"]),
    createdAt: requireValue(toDate(row["created_at"]), "created_at"),
  };
}

function firstRow(data: unknown): Record<string, unknown> | null {
  return Array.isArray(data) && data.length > 0 ? asRow(data[0]) : null;
}

function patchRow(patch: PendingPatch): Record<string, unknown> {
  return {
    guardian_name: patch.guardianName,
    guardian_relation: patch.guardianRelation,
    guardian_contact: patch.guardianContactEncrypted,
    guardian_contact_masked: patch.guardianContactMasked,
    token_hash: patch.tokenHash,
    token_expires_at: patch.tokenExpiresAt.toISOString(),
    shown_plan_id: patch.shownPlanId,
    shown_amount: patch.shownAmount,
    shown_interval: patch.shownInterval,
    terms_version: patch.termsVersion,
    send_count: patch.sendCount,
    name_attempts: 0,
  };
}

export function createGuardianConsentRepository(getClient: () => SupabaseClient): GuardianConsentRepository {
  async function findOne(column: string, value: string): Promise<GuardianConsentRecord | null> {
    const { data, error } = await getClient().from("guardian_consents").select(CONSENT_COLUMNS).eq(column, value).maybeSingle();
    if (error) throw error;
    if (!data) return null;
    const row = asRow(data);
    // 학생이 탈퇴해 user_id가 null이 된 동의(FK set null)는 공개 링크에서 "없는 링크"로 본다 — 결정·철회할 대상 회원이 없다(정책 2026-12 P1b).
    if (str(row["user_id"]) === null) return null;
    return mapConsent(row);
  }

  return {
    async getLatest(userId) {
      const { data, error } = await getClient()
        .from("guardian_consents")
        .select(CONSENT_COLUMNS)
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .limit(1);
      if (error) throw error;
      const row = firstRow(data);
      return row ? mapConsent(row) : null;
    },

    async findPending(userId) {
      const { data, error } = await getClient()
        .from("guardian_consents")
        .select(CONSENT_COLUMNS)
        .eq("user_id", userId)
        .eq("status", "pending")
        .limit(1);
      if (error) throw error;
      const row = firstRow(data);
      return row ? mapConsent(row) : null;
    },

    async findApproved(userId, condition) {
      const { data, error } = await getClient()
        .from("guardian_consents")
        .select(CONSENT_COLUMNS)
        .eq("user_id", userId)
        .eq("status", "approved")
        .eq("shown_plan_id", condition.planId)
        .eq("shown_amount", condition.amount)
        .eq("shown_interval", condition.interval)
        .order("decided_at", { ascending: false })
        .limit(1);
      if (error) throw error;
      const row = firstRow(data);
      return row ? mapConsent(row) : null;
    },

    async insertPending(input) {
      const { data, error } = await getClient()
        .from("guardian_consents")
        .insert({
          id: input.id,
          user_id: input.userId,
          status: "pending",
          created_at: input.createdAt.toISOString(),
          ...patchRow(input),
        })
        .select(CONSENT_COLUMNS);
      if (error) {
        if (isUniqueViolation(error)) return { conflict: true };
        throw error;
      }
      const row = firstRow(data);
      if (!row) throw new Error("[guardianConsentRepository] 보호자 동의 요청을 저장하지 못했습니다.");
      return { record: mapConsent(row) };
    },

    async updatePending(id, patch) {
      const { data, error } = await getClient()
        .from("guardian_consents")
        .update(patchRow(patch))
        .eq("id", id)
        .eq("status", "pending")
        .select(CONSENT_COLUMNS);
      if (error) throw error;
      const row = firstRow(data);
      return row ? mapConsent(row) : null;
    },

    async markSent(id, sendCount, sentAt) {
      const { error } = await getClient()
        .from("guardian_consents")
        .update({ send_count: sendCount, last_sent_at: sentAt.toISOString() })
        .eq("id", id);
      if (error) throw error;
    },

    async markExpired(id) {
      const { error } = await getClient().from("guardian_consents").update({ status: "expired" }).eq("id", id).eq("status", "pending");
      if (error) throw error;
    },

    findByTokenHash(tokenHash) {
      return findOne("token_hash", tokenHash);
    },

    findByRevokeHash(revokeHash) {
      return findOne("revoke_token_hash", revokeHash);
    },

    async recordNameMismatch(id, maxAttempts) {
      const response = await getClient().rpc("billing_guardian_name_mismatch", { p_id: id, p_max: maxAttempts });
      if (response.error) throw response.error;
      const row = asRow(response.data as unknown);
      return row["applied"] === true ? int(row["name_attempts"]) : null;
    },

    async decide(input) {
      const response = await getClient().rpc("billing_guardian_decide", {
        p_token_hash: input.tokenHash,
        p_decision: input.decision,
        // IP·브라우저 정보는 저장하지 않는다(정책 2026-12 P1b). RPC 시그니처는 유지하고 null을 넘긴다.
        p_ip: null,
        p_ua: null,
        p_revoke_hash: input.revokeHash,
      });
      if (response.error) throw response.error;
      const row = asRow(response.data as unknown);
      return { applied: row["applied"] === true, status: rowStatus(row["status"]) };
    },

    async revoke(revokeHash) {
      const response = await getClient().rpc("billing_guardian_revoke", {
        p_revoke_hash: revokeHash,
        // IP·브라우저 정보는 저장하지 않는다(정책 2026-12 P1b). RPC 시그니처는 유지하고 null을 넘긴다.
        p_ip: null,
        p_ua: null,
      });
      if (response.error) throw response.error;
      const row = asRow(response.data as unknown);
      const provider = row["provider"];
      const subscriptionStatus = row["subscription_status"];
      return {
        applied: row["applied"] === true,
        status: rowStatus(row["status"]),
        provider: provider === "toss" || provider === "apple" ? provider : null,
        subscriptionStatus:
          typeof subscriptionStatus === "string" && (SUBSCRIPTION_STATUSES as readonly string[]).includes(subscriptionStatus)
            ? (subscriptionStatus as SubscriptionStatus)
            : null,
        currentPeriodEnd: toDate(row["current_period_end"]),
      };
    },

    async getStudent(userId) {
      const { data, error } = await getClient().auth.admin.getUserById(userId);
      if (error || !data.user) return null;
      const metadata = asRow(data.user.user_metadata);
      const nickname = typeof metadata["nickname"] === "string" && metadata["nickname"].trim() !== "" ? metadata["nickname"].trim() : null;
      return { nickname, email: data.user.email ?? null };
    },
  };
}

let defaultRepository: GuardianConsentRepository | undefined;

export function getDefaultGuardianConsentRepository(): GuardianConsentRepository {
  defaultRepository ??= createGuardianConsentRepository(getSupabaseServerClient);
  return defaultRepository;
}
