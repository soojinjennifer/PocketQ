import type { SupabaseClient } from "@supabase/supabase-js";
import type { BillingProvider, GuardianConsentScope, GuardianRelation, SubscriptionStatus } from "shared-types";
import { getSupabaseServerClient } from "../supabase/client";
import { isUniqueViolation } from "./billingCheckoutRepository";
import { isMissingFunctionError } from "./creditRepository";

/**
 * 보호자 동의 저장소(L1_BILLING §4.5, 결제 Phase 2). 토큰은 sha256 해시로만 저장·조회한다. 원문 연락처는 AES-GCM 암호문.
 * 결정·철회처럼 여러 행이 함께 바뀌는 전이는 RPC(`billing_guardian_decide`·`billing_guardian_revoke`)로 한다(F4·F11).
 */

export type GuardianConsentRowStatus = "pending" | "approved" | "declined" | "expired" | "revoked";

/** 충전 동의에서 보호자에게 보여 준 조건(`scope = 'credit_packs'`). */
export interface GuardianCreditConditions {
  packId: string;
  amount: number;
  credits: number;
  bonusCredits: number;
  creditsPerProblem: number;
  wonPerCredit: number;
  pricingVersion: string;
}

export interface GuardianConsentRecord {
  id: string;
  scope: GuardianConsentScope;
  /** scope가 credit_packs일 때만. */
  credit: GuardianCreditConditions | null;
  /** 이 동의로 결제한(승인 중 포함) 충전 주문의 credit_orders.id. */
  consumedOrderId: string | null;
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
  /** 서버가 발급한 포트원 본인인증 id(`gv_…`). 재발송·만료 때 비운다(DB 트리거). */
  identityVerificationId: string | null;
  identityVerificationIssuedAt: Date | null;
  /** 보호자 본인확인(성년 확인 포함)이 끝난 시각. 이름·전화번호·생년월일·CI는 저장하지 않는다(2026-12-24 D4). */
  identityVerifiedAt: Date | null;
  identityVerificationMethod: string | null;
  /** 한국 시간 `identityVerificationStartDay` 날짜의 본인인증 시작 횟수(재발송해도 유지). */
  identityVerificationStartCount: number;
  /** "YYYY-MM-DD"(KST). */
  identityVerificationStartDay: string | null;
}

/** 동의 조건. 구독은 플랜·금액·주기, 충전은 충전권 1건. */
export type ShownConditions =
  | { scope: "subscription"; shownPlanId: string; shownAmount: number; shownInterval: string }
  | { scope: "credit_packs"; credit: GuardianCreditConditions };

export type NewGuardianConsent = NewGuardianConsentBase & ShownConditions;

export interface NewGuardianConsentBase {
  id: string;
  userId: string;
  guardianName: string;
  guardianRelation: GuardianRelation;
  guardianContactEncrypted: string;
  guardianContactMasked: string;
  tokenHash: string;
  tokenExpiresAt: Date;
  termsVersion: string;
  sendCount: number;
  createdAt: Date;
}

export type PendingPatch = Omit<NewGuardianConsentBase, "id" | "userId" | "createdAt"> & ShownConditions;

export interface ConsentCondition {
  planId: string;
  amount: number;
  interval: string;
  /**
   * 새 결제(체크아웃·재결제·preview)에서 보호자 본인확인이 끝난 동의만 인정할지(2026-12-24 D5). 미성년 Basic이 열려 있을 때만 true.
   * 정기 갱신(SQL RPC)은 이 조건을 쓰지 않는다 — 기존 승인 동의로 계속된다.
   */
  requireIdentity?: boolean;
}

export interface GuardianDecideInput {
  tokenHash: string;
  decision: "approve" | "decline";
  revokeHash: string | null;
  /** 승인에 보호자 본인확인(identity_verified_at)이 필요한지(RPC `p_require_identity`). 거절에는 쓰지 않는다(D9). */
  requireIdentity: boolean;
}

export type IdentityIssueResult = { applied: true } | { applied: false; reason: "not_pending" | "already_verified" | "rate_limited" };

export interface GuardianRevokeResult {
  applied: boolean;
  status: GuardianConsentRowStatus | null;
  provider: BillingProvider | null;
  subscriptionStatus: SubscriptionStatus | null;
  currentPeriodEnd: Date | null;
  /** 충전 동의를 철회했을 때만: 이미 결제(승인 중 포함)했는지. */
  creditOrderPaid?: boolean;
}

export interface StudentInfo {
  nickname: string | null;
  email: string | null;
}

export interface GuardianConsentRepository {
  /** scope를 생략하면 구독 동의만 본다(충전 동의가 구독 화면·해지에 섞이지 않게). */
  getLatest(userId: string, scope?: GuardianConsentScope): Promise<GuardianConsentRecord | null>;
  findPending(userId: string, scope?: GuardianConsentScope): Promise<GuardianConsentRecord | null>;
  /** 승인됐고 본인확인을 마쳤고 아직 쓰지 않은 충전 동의(최신순). 조건 비교는 `creditGuardianConsents.ts`. */
  listUnusedCreditApprovals(userId: string, decidedAfter: Date): Promise<GuardianConsentRecord[]>;
  /** 같은 조건(플랜·금액·주기)으로 승인된 동의(L1 §4.5 "같은 조건이면 재사용"). */
  findApproved(userId: string, condition: ConsentCondition): Promise<GuardianConsentRecord | null>;
  /** 23505(학생·scope당 pending 1건)면 conflict. */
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
  /** `identityRequired`: 적용되지 않은 이유가 본인확인 미완료(행은 pending·만료 전). */
  decide(input: GuardianDecideInput): Promise<{ applied: boolean; status: GuardianConsentRowStatus | null; identityRequired?: boolean }>;
  /**
   * 본인인증 id 발급(RPC `billing_guardian_identity_issue`): pending·만료 전·미확인 행에만, KST 하루 maxPerDay회.
   * 같은 행의 이전 id는 이 id로 바뀐다(이전 id로는 완료할 수 없다).
   */
  issueIdentityVerification(id: string, identityVerificationId: string, maxPerDay: number): Promise<IdentityIssueResult>;
  /** 학생이 탈퇴한 동의(user_id null)는 null. */
  findByIdentityVerificationId(identityVerificationId: string): Promise<GuardianConsentRecord | null>;
  /** 발급한 id와 같고 아직 미확인인 pending 행만(CAS, RPC `billing_guardian_identity_mark_verified`). 적용되면 확인 시각. */
  markIdentityVerified(input: { id: string; identityVerificationId: string; method: string }): Promise<Date | null>;
  revoke(revokeHash: string): Promise<GuardianRevokeResult>;
  /**
   * 결제로 이어지지 않고 거절·만료된 요청의 보호자 정보를 지운다(처리방침 v1.1 1번 표, RPC `billing_guardian_consents_purge`). 처리한 행 수.
   * SQL(20270212000000) 적용 전이면 0.
   */
  purgeUnused(limit: number): Promise<number>;
  /** 학생 닉네임·이메일(auth.admin.getUserById). 전체 이메일은 서비스가 마스킹해서만 내보낸다. */
  getStudent(userId: string): Promise<StudentInfo | null>;
}

const LEGACY_CONSENT_COLUMNS =
  "id,user_id,guardian_name,guardian_relation,guardian_contact,guardian_contact_masked,token_hash,token_expires_at,status,shown_plan_id,shown_amount,shown_interval,terms_version,decided_at,revoked_at,send_count,last_sent_at,name_attempts,created_at";
const IDENTITY_CONSENT_COLUMNS =
  LEGACY_CONSENT_COLUMNS +
  ",identity_verification_id,identity_verification_issued_at,identity_verified_at,identity_verification_method,identity_verification_start_count,identity_verification_start_day";
const CREDIT_COLUMNS = [
  "scope",
  "shown_pack_id",
  "shown_credits",
  "shown_bonus_credits",
  "shown_credits_per_problem",
  "shown_won_per_credit",
  "shown_pricing_version",
  "consumed_order_id",
] as const;
const CONSENT_COLUMNS = `${IDENTITY_CONSENT_COLUMNS},${CREDIT_COLUMNS.join(",")}`;

function isMissingColumn(error: unknown, matches: (message: string) => boolean): boolean {
  const record = asRow(error);
  const code = record["code"];
  const message = typeof record["message"] === "string" ? record["message"] : "";
  return (code === "42703" || code === "PGRST204") && matches(message);
}

/** 충전 동의 컬럼(20270211000000_guardian_credit_consent.sql)이 아직 없을 때. */
function isMissingCreditColumn(error: unknown): boolean {
  return isMissingColumn(error, (message) => CREDIT_COLUMNS.some((column) => new RegExp(`\\b${column}\\b`).test(message)));
}

/** 본인확인 컬럼(20270209000000_guardian_identity.sql)이 아직 없을 때 PostgREST·Postgres가 돌려주는 코드. */
function isMissingIdentityColumn(error: unknown): boolean {
  return isMissingColumn(error, (message) => message.includes("identity_verif"));
}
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

function mapCredit(row: Record<string, unknown>): GuardianCreditConditions | null {
  if (row["scope"] !== "credit_packs") return null;
  return {
    packId: requireValue(str(row["shown_pack_id"]), "shown_pack_id"),
    amount: int(row["shown_amount"]),
    credits: int(row["shown_credits"]),
    bonusCredits: int(row["shown_bonus_credits"]),
    creditsPerProblem: int(row["shown_credits_per_problem"]),
    wonPerCredit: int(row["shown_won_per_credit"]),
    pricingVersion: requireValue(str(row["shown_pricing_version"]), "shown_pricing_version"),
  };
}

function mapConsent(row: Record<string, unknown>): GuardianConsentRecord {
  return {
    id: requireValue(str(row["id"]), "id"),
    scope: row["scope"] === "credit_packs" ? "credit_packs" : "subscription",
    credit: mapCredit(row),
    consumedOrderId: str(row["consumed_order_id"]),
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
    identityVerificationId: str(row["identity_verification_id"]),
    identityVerificationIssuedAt: toDate(row["identity_verification_issued_at"]),
    identityVerifiedAt: toDate(row["identity_verified_at"]),
    identityVerificationMethod: str(row["identity_verification_method"]),
    identityVerificationStartCount: int(row["identity_verification_start_count"]),
    identityVerificationStartDay: str(row["identity_verification_start_day"]),
  };
}

function firstRow(data: unknown): Record<string, unknown> | null {
  return Array.isArray(data) && data.length > 0 ? asRow(data[0]) : null;
}

/** 구독이면 새 컬럼을 쓰지 않는다(DB 기본값 scope = 'subscription') — 충전 동의 SQL 적용 전에도 구독 흐름이 그대로 동작하게. */
function conditionsRow(patch: ShownConditions): Record<string, unknown> {
  if (patch.scope === "subscription") {
    return { shown_plan_id: patch.shownPlanId, shown_amount: patch.shownAmount, shown_interval: patch.shownInterval };
  }
  const { credit } = patch;
  return {
    scope: "credit_packs",
    shown_amount: credit.amount,
    shown_pack_id: credit.packId,
    shown_credits: credit.credits,
    shown_bonus_credits: credit.bonusCredits,
    shown_credits_per_problem: credit.creditsPerProblem,
    shown_won_per_credit: credit.wonPerCredit,
    shown_pricing_version: credit.pricingVersion,
  };
}

function patchRow(patch: PendingPatch): Record<string, unknown> {
  return {
    guardian_name: patch.guardianName,
    guardian_relation: patch.guardianRelation,
    guardian_contact: patch.guardianContactEncrypted,
    guardian_contact_masked: patch.guardianContactMasked,
    token_hash: patch.tokenHash,
    token_expires_at: patch.tokenExpiresAt.toISOString(),
    ...conditionsRow(patch),
    terms_version: patch.termsVersion,
    send_count: patch.sendCount,
    name_attempts: 0,
    // 본인확인 값(id·시각·방법)은 여기서 쓰지 않는다 — 토큰이 바뀌면 DB 트리거 guardian_consents_identity_reset이 비운다(시작 횟수는 남긴다).
    // 마이그레이션 적용 전에도 이 update가 깨지지 않게 하기 위해서다.
  };
}

export function createGuardianConsentRepository(getClient: () => SupabaseClient): GuardianConsentRepository {
  // 마이그레이션 적용 전에 API가 먼저 배포돼도 기존 보호자 흐름이 깨지지 않게, 본인확인 컬럼이 없으면 예전 컬럼으로 한 번 다시 읽는다
  // (본인확인 값은 null — 미성년 Basic이 닫혀 있는 기본 상태와 같다). 매번 새 컬럼부터 시도하므로 SQL을 적용하면 재시작 없이 새 컬럼을 쓴다.
  let warnedMissing = false;
  let warnedCreditMissing = false;
  let warnedPurgeMissing = false;
  async function withColumns<T extends { error: unknown }>(run: (columns: string) => PromiseLike<T>): Promise<T> {
    let result = await run(CONSENT_COLUMNS);
    if (result.error && isMissingCreditColumn(result.error)) {
      if (!warnedCreditMissing) {
        warnedCreditMissing = true;
        console.warn("[guardianConsentRepository] 충전 동의 컬럼이 없어 구독 동의만 읽습니다(20270211000000_guardian_credit_consent.sql 적용 필요).");
      }
      result = await run(IDENTITY_CONSENT_COLUMNS);
    }
    if (result.error && isMissingIdentityColumn(result.error)) {
      if (!warnedMissing) {
        warnedMissing = true;
        console.warn("[guardianConsentRepository] 본인확인 컬럼이 없어 예전 컬럼으로 읽습니다(20270209000000_guardian_identity.sql 적용 필요).");
      }
      return run(LEGACY_CONSENT_COLUMNS);
    }
    return result;
  }

  async function findOne(column: string, value: string): Promise<GuardianConsentRecord | null> {
    const { data, error } = await withColumns((columns) => getClient().from("guardian_consents").select(columns).eq(column, value).maybeSingle());
    if (error) throw error;
    if (!data) return null;
    const row = asRow(data);
    // 학생이 탈퇴해 user_id가 null이 된 동의(FK set null)는 공개 링크에서 "없는 링크"로 본다 — 결정·철회할 대상 회원이 없다(정책 2026-12 P1b).
    if (str(row["user_id"]) === null) return null;
    return mapConsent(row);
  }

  /**
   * scope별 조회. 구독은 `shown_plan_id`가 있는 행(구독 동의는 항상 있고 충전 동의는 DB 제약으로 항상 비어 있다) — scope 컬럼이 없는
   * SQL 적용 전에도 같은 조회가 된다. 충전은 scope 컬럼으로 고르므로 적용 전에는 오류로 끝난다(fail closed).
   */
  function selectScoped(columns: string, userId: string, scope: GuardianConsentScope) {
    const query = getClient().from("guardian_consents").select(columns).eq("user_id", userId);
    return scope === "subscription" ? query.not("shown_plan_id", "is", null) : query.eq("scope", scope);
  }

  return {
    async getLatest(userId, scope = "subscription") {
      const { data, error } = await withColumns((columns) =>
        selectScoped(columns, userId, scope).order("created_at", { ascending: false }).limit(1),
      );
      if (error) throw error;
      const row = firstRow(data);
      return row ? mapConsent(row) : null;
    },

    async findPending(userId, scope = "subscription") {
      const { data, error } = await withColumns((columns) => selectScoped(columns, userId, scope).eq("status", "pending").limit(1));
      if (error) throw error;
      const row = firstRow(data);
      return row ? mapConsent(row) : null;
    },

    async findApproved(userId, condition) {
      const { data, error } = await withColumns((columns) => {
        let query = getClient()
          .from("guardian_consents")
          .select(columns)
          .eq("user_id", userId)
          .eq("status", "approved")
          .eq("shown_plan_id", condition.planId)
          .eq("shown_amount", condition.amount)
          .eq("shown_interval", condition.interval);
        // 본인확인 필요(미성년 Basic 열림)는 마이그레이션 적용 뒤에만 켠다 — 컬럼이 없으면 이 조건은 오류로 끝난다(fail closed).
        if (condition.requireIdentity === true) query = query.not("identity_verified_at", "is", null);
        return query.order("decided_at", { ascending: false }).limit(1);
      });
      if (error) throw error;
      const row = firstRow(data);
      return row ? mapConsent(row) : null;
    },

    async listUnusedCreditApprovals(userId, decidedAfter) {
      const { data, error } = await getClient()
        .from("guardian_consents")
        .select(CONSENT_COLUMNS)
        .eq("user_id", userId)
        .eq("scope", "credit_packs")
        .eq("status", "approved")
        .not("identity_verified_at", "is", null)
        .is("consumed_order_id", null)
        .gt("decided_at", decidedAfter.toISOString())
        .order("decided_at", { ascending: false })
        .limit(20);
      if (error) throw error;
      return (Array.isArray(data) ? (data as unknown[]) : []).map((row) => mapConsent(asRow(row)));
    },

    async insertPending(input) {
      const { data, error } = await withColumns((columns) =>
        getClient()
          .from("guardian_consents")
          .insert({
            id: input.id,
            user_id: input.userId,
            status: "pending",
            created_at: input.createdAt.toISOString(),
            ...patchRow(input),
          })
          .select(columns),
      );
      if (error) {
        if (isUniqueViolation(error)) return { conflict: true };
        throw error;
      }
      const row = firstRow(data);
      if (!row) throw new Error("[guardianConsentRepository] 보호자 동의 요청을 저장하지 못했습니다.");
      return { record: mapConsent(row) };
    },

    async updatePending(id, patch) {
      const { data, error } = await withColumns((columns) =>
        getClient().from("guardian_consents").update(patchRow(patch)).eq("id", id).eq("status", "pending").select(columns),
      );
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
        // 필요할 때만 넘긴다 — false면 5인자 호출이라 마이그레이션 적용 전(예전 함수)에도 그대로 동작한다.
        ...(input.requireIdentity ? { p_require_identity: true } : {}),
      });
      if (response.error) throw response.error;
      const row = asRow(response.data as unknown);
      return {
        applied: row["applied"] === true,
        status: rowStatus(row["status"]),
        ...(row["reason"] === "identity_required" ? { identityRequired: true } : {}),
      };
    },

    async issueIdentityVerification(id, identityVerificationId, maxPerDay) {
      const response = await getClient().rpc("billing_guardian_identity_issue", {
        p_id: id,
        p_verification_id: identityVerificationId,
        p_max: maxPerDay,
      });
      if (response.error) throw response.error;
      const row = asRow(response.data as unknown);
      if (row["applied"] === true) return { applied: true };
      const reason = row["reason"];
      return { applied: false, reason: reason === "already_verified" || reason === "rate_limited" ? reason : "not_pending" };
    },

    findByIdentityVerificationId(identityVerificationId) {
      return findOne("identity_verification_id", identityVerificationId);
    },

    async markIdentityVerified(input) {
      const response = await getClient().rpc("billing_guardian_identity_mark_verified", {
        p_id: input.id,
        p_verification_id: input.identityVerificationId,
        p_method: input.method,
      });
      if (response.error) throw response.error;
      const row = asRow(response.data as unknown);
      return row["applied"] === true ? toDate(row["verified_at"]) : null;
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
        ...(typeof row["credit_order_paid"] === "boolean" ? { creditOrderPaid: row["credit_order_paid"] } : {}),
      };
    },

    async purgeUnused(limit) {
      const response = await getClient().rpc("billing_guardian_consents_purge", { p_limit: limit });
      if (response.error) {
        if (!isMissingFunctionError(response.error)) throw response.error;
        if (!warnedPurgeMissing) {
          warnedPurgeMissing = true;
          console.warn("[guardianConsentRepository] billing_guardian_consents_purge가 없어 보호자 정보 삭제를 건너뜁니다(20270212000000_guardian_consent_purge.sql 적용 필요).");
        }
        return 0;
      }
      const row = asRow(response.data as unknown);
      return int(row["deleted"]) + int(row["scrubbed"]);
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
