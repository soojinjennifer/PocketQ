import { randomBytes, randomUUID } from "node:crypto";
import type {
  GuardianConsentCurrentResponse,
  GuardianConsentRequestResponse,
  GuardianConsentView,
  GuardianDecisionResponse,
  GuardianIdentityCompleteResponse,
  GuardianIdentityStartResponse,
  GuardianIdentityStatus,
  GuardianRelation,
  GuardianRevokeResponse,
} from "shared-types";
import type { BillingCheckoutRepository, PlanRecord } from "../../infrastructure/persistence/billingCheckoutRepository";
import type { GuardianConsentRecord, GuardianConsentRepository } from "../../infrastructure/persistence/guardianConsentRepository";
import { GuardianNotifierSendError, type GuardianNotifier } from "../../infrastructure/notify/guardianNotifier";
import { IdentityVerificationError, type IdentityVerificationResult } from "../../infrastructure/identity/identityVerifier";
import { DISABLED_IDENTITY_VERIFICATION, type IdentityVerificationService } from "../../infrastructure/identity/identityVerificationService";
import { AppError } from "../../shared/errors/AppError";
import type { AuthenticatedUser } from "../../shared/types/auth-user";
import type { OpenCheckoutGate } from "./billingContext";
import { guardianPaymentConsentEvent, NOOP_BILLING_CONSENT_RECORDER, type BillingConsentRecorder } from "./billingConsentEvents";
import { GUARDIAN_IDENTITY_VERIFICATION_ID_PATTERN } from "./billing.schemas";
import { PLAN_ID } from "./checkoutService";
import { kstDayNumber } from "./kstTime";
import { maskEmail, maskName, normalizeNameForCompare } from "./maskers";
import { billingAlert } from "./opsAlert";
import type { MinorPaymentPolicy } from "./minorPaymentPolicy";
import { createSecretBox, guardianContactAad } from "./secretBox";
import { generateLinkToken, isLinkTokenShape, sha256Hex } from "./tokens";

/**
 * 만 19세 미만 보호자(법정대리인) 동의(L1_BILLING §4.5, 계획 Q-O4·Q-O5·F11).
 * - 토큰: randomBytes(32) base64url, sha256 해시만 저장, 유효 7일. 동의 링크 원문은 발송기로만 나간다(응답·로그 금지). 철회 토큰 원문은 발송기와 승인 응답(revokeToken, 1회)으로만 나간다(로그 금지).
 * - 재발송: 60초 쿨다운, KST 하루 5회(초과 429). pending이 있으면 정보 수정 + 토큰 재발급 — 발송 성공 뒤에만 저장해
 *   성공하면 이전 링크 무효, 실패하면 이전 링크 유지(오너 D3).
 * - 보호자 이름 재입력 대조(공백 정규화), 5회 실패 시 링크 만료. 철회 링크는 동의 완료 안내 메일과 승인 응답에서만 준다(조회·재결정으로는 다시 얻을 수 없음).
 * - 보호자 본인확인(2026-12-24 D1~D11, 미성년 Basic이 열려 있을 때만): 동의 토큰으로 본인인증 id를 발급(`gv_` + 128비트 hex, 30분,
 *   동의 1건당 KST 하루 5회) → 포트원 SDK → id로 완료(포트원 재조회, VERIFIED·id·채널 일치, 만 19세 이상). 이름 대조는 하지 않고(D4)
 *   저장하는 것은 id·확인 시각·방법뿐이다. 승인은 본인확인 + 관계 확인(`guardianRelationshipConfirmed`)이 있어야 한다. 거절은 필요 없다(D9).
 */

export const GUARDIAN_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const GUARDIAN_RESEND_COOLDOWN_MS = 60_000;
export const GUARDIAN_DAILY_SEND_LIMIT = 5;
export const GUARDIAN_NAME_MAX_ATTEMPTS = 5;
/** 보호자 본인인증: 동의 1건당 KST 하루 시작 횟수(2026-12-24 D7). */
export const GUARDIAN_IDENTITY_DAILY_START_LIMIT = 5;
/** 발급한 본인인증 id의 유효 시간(D7). */
export const GUARDIAN_IDENTITY_TTL_MS = 30 * 60 * 1000;
/**
 * `guardian_consents.identity_verification_method`·`consent_events.verification_method` 값. 포트원 응답의 인증 수단(휴대폰·간편인증)은
 * 읽지 않으므로 채널 단위로만 남긴다(D1·D4).
 */
export const GUARDIAN_IDENTITY_METHOD = "portone_kg_inicis_unified";

/** 보호자 화면 고정 문구(L1 §4.5 "보호자 화면" 열). 문구는 오너 검토 대상. */
export const GUARDIAN_SERVICE_NAME = "수풀잉";
export const GUARDIAN_CANCEL_GUIDE =
  "다음 결제일 전에 구독을 해지하면 이후 결제는 진행되지 않아요. 웹(카드) 결제는 수풀잉 설정에서, App Store 결제는 App Store 구독 관리에서 해지할 수 있어요.";
export const GUARDIAN_MINOR_CONTRACT_NOTICE =
  "보호자(법정대리인)가 동의하고 맺은 계약은 미성년자라는 이유로 취소할 수 없어요(민법 제5조).";

export interface GuardianRequestInput {
  guardianName: string;
  relation: GuardianRelation;
  email: string;
}

export interface GuardianConsentServiceDeps {
  repo: BillingCheckoutRepository;
  guardianRepo: GuardianConsentRepository;
  notifier: GuardianNotifier;
  clock: () => Date;
  /** 정책 2026-12 P1b: 보호자 결정·철회의 `consent_events` 기록(12/30부터). 생략하면 남기지 않는다. */
  consentEvents?: BillingConsentRecorder;
  /**
   * 만 19세 미만 Basic 결제 열림 정책(약관 v1.2 제6조의8 제2항). 닫혀 있으면 학생의 보호자 동의 요청(POST)을 받지 않는다 —
   * 본인확인 없이 받은 동의로는 결제를 열 수 없기 때문이다. 보호자 공개 링크(조회·결정)·철회는 그대로 둔다.
   */
  minorPayment: MinorPaymentPolicy;
  /** 보호자 본인확인(포트원 V2 본인인증). 생략하면 닫힘 — 본인확인이 필요한 정책이면 시작·완료가 503이다. */
  identity?: Pick<IdentityVerificationService, "available" | "publicConfig" | "verify">;
}

export interface GuardianDecisionInput {
  decision: "approve" | "decline";
  guardianNameConfirm: string;
  guardianRelationshipConfirmed?: true | undefined;
}

export interface GuardianConsentService {
  request(user: AuthenticatedUser, gate: OpenCheckoutGate, input: GuardianRequestInput): Promise<{ created: boolean; body: GuardianConsentRequestResponse }>;
  current(user: AuthenticatedUser): Promise<GuardianConsentCurrentResponse>;
  view(token: string, gate: OpenCheckoutGate): Promise<GuardianConsentView>;
  decide(token: string, gate: OpenCheckoutGate, input: GuardianDecisionInput): Promise<GuardianDecisionResponse>;
  revoke(token: string): Promise<GuardianRevokeResponse>;
  /** 보호자 본인인증 시작: 서버가 id를 발급한다(동의 토큰 = 권한). */
  startIdentity(token: string): Promise<GuardianIdentityStartResponse>;
  /** 보호자 본인인증 완료: 포트원 재조회로 확인하고 성년만 기록한다(id = 권한, D3). */
  completeIdentity(identityVerificationId: string): Promise<GuardianIdentityCompleteResponse>;
}

function sendErrorCode(error: unknown): string {
  return error instanceof GuardianNotifierSendError ? error.kind : "unknown";
}

/**
 * 발송 실패 운영 알림. 둘 다 사용자 id 없이 kind(·업체 코드)·단계로만 묶는다 — 설정·업체 장애면 모든 요청이 같은 원인이라
 * 사용자마다 따로 내지 않는다(학생은 503을 받고 다시 시도할 수 있다).
 * - 거부·인증(설정 문제, 다시 해도 같다) → critical `guardian_mail_rejected`(같은 키는 즉시 → 10분 → 1시간 … 억제).
 * - 일시 실패(timeout·network·server·invalid_response·알 수 없음) → warn `guardian_mail_failed`(10분 창 집계).
 */
function alertMailFailure(error: unknown, step: string): void {
  if (error instanceof GuardianNotifierSendError && (error.kind === "rejected" || error.kind === "auth")) {
    billingAlert("guardian_mail_rejected", { code: error.code ? `${error.kind}:${error.code}` : error.kind, step });
    return;
  }
  billingAlert("guardian_mail_failed", { code: sendErrorCode(error), step });
}

const TOKEN_INVALID = () => new AppError("guardian_token_invalid", "링크를 찾을 수 없어요.", 404);
const TOKEN_EXPIRED = () => new AppError("guardian_token_expired", "링크가 만료됐어요. 학생에게 동의 요청을 다시 보내 달라고 해 주세요.", 410);
const IDENTITY_UNAVAILABLE = () =>
  new AppError("identity_verification_unavailable", "지금은 보호자 본인확인을 할 수 없어요. 잠시 후 다시 시도해 주세요.", 503);
const IDENTITY_NOT_FOUND = () => new AppError("guardian_token_invalid", "본인인증 요청을 찾을 수 없어요. 처음부터 다시 시도해 주세요.", 404);
const IDENTITY_NOT_VERIFIED = (reason: string) =>
  new AppError("identity_not_verified", "본인인증이 완료되지 않았어요. 다시 시도해 주세요.", 409, { reason });
const IDENTITY_ALREADY_VERIFIED = () => new AppError("conflict", "이미 본인확인을 마쳤어요.", 409, { reason: "identity_already_verified" });

/** 업체 조회 실패 중 "그 인증이 없다/모양이 틀리다"는 미완료로, 나머지(설정·인증·장애·시간 초과)는 503으로 본다. */
function isNotVerifiedKind(error: IdentityVerificationError): boolean {
  return error.kind === "not_found" || error.kind === "invalid_id";
}

export function createGuardianConsentService({
  repo,
  guardianRepo,
  notifier,
  clock,
  consentEvents = NOOP_BILLING_CONSENT_RECORDER,
  minorPayment,
  identity = DISABLED_IDENTITY_VERIFICATION,
}: GuardianConsentServiceDeps): GuardianConsentService {
  /** 승인·새 결제에 보호자 본인확인이 필요한지(미성년 Basic이 열려 있을 때, D5·D11). */
  function identityRequired(): boolean {
    return minorPayment.requiresGuardianIdentity();
  }

  function identityStatus(record: GuardianConsentRecord): GuardianIdentityStatus {
    const required = identityRequired();
    const config = required && identity.available ? identity.publicConfig : null;
    return {
      required,
      verified: record.identityVerifiedAt !== null,
      ...(config ? { storeId: config.storeId, channelKey: config.channelKey } : {}),
    };
  }

  async function requirePlan(): Promise<PlanRecord> {
    const plan = await repo.getPlan(PLAN_ID);
    if (!plan?.isActive) throw new AppError("billing_unavailable", "지금은 구독을 신청할 수 없어요.", 403);
    return plan;
  }

  function isExpiredPending(record: GuardianConsentRecord, now: Date): boolean {
    return record.status === "pending" && record.tokenExpiresAt.getTime() <= now.getTime();
  }

  /** 토큰으로 찾고, 만료된 pending은 expired로 바꾼다. 없음 404 / 만료 410. */
  async function loadByToken(token: string): Promise<GuardianConsentRecord> {
    if (!isLinkTokenShape(token)) throw TOKEN_INVALID();
    const record = await guardianRepo.findByTokenHash(sha256Hex(token));
    if (!record) throw TOKEN_INVALID();
    if (isExpiredPending(record, clock())) {
      await guardianRepo.markExpired(record.id);
      throw TOKEN_EXPIRED();
    }
    if (record.status === "expired") throw TOKEN_EXPIRED();
    return record;
  }

  return {
    async request(user, gate, input) {
      const profile = await repo.getProfile(user.id);
      if (profile?.ageDeclaration !== "minor_under_19") {
        throw new AppError("age_declaration_required", "보호자 동의는 만 19세 미만으로 신고한 경우에만 요청할 수 있어요.", 409);
      }
      // 발송기 503·승인 동의 조기 반환보다 먼저 막는다(동의가 이미 있어도 결제는 열리지 않는다).
      minorPayment.assertMinorPaymentOpen(profile.ageDeclaration);
      const plan = await requirePlan();
      // 본인확인이 필요한 동안에는 본인확인 없이 받은 예전 승인 동의로 "이미 동의함"을 돌려주지 않는다(D5) — 새 동의 요청을 보낸다.
      const approved = await guardianRepo.findApproved(user.id, {
        planId: plan.id,
        amount: plan.amount,
        interval: plan.interval,
        requireIdentity: identityRequired(),
      });
      if (approved) {
        return {
          created: false,
          body: {
            status: "approved",
            guardianNameMasked: maskName(approved.guardianName),
            contactMasked: approved.guardianContactMasked,
            expiresAt: null,
            resendAvailableAt: null,
            relation: approved.guardianRelation,
            requestedAt: null,
          },
        };
      }
      if (!notifier.available) {
        throw new AppError("guardian_notifier_unavailable", "지금은 보호자 동의 요청을 보낼 수 없어요. 잠시 후 다시 시도해 주세요.", 503);
      }

      const now = clock();
      let pending = await guardianRepo.findPending(user.id);
      if (pending && isExpiredPending(pending, now)) {
        await guardianRepo.markExpired(pending.id);
        pending = null;
      }
      const sameDay = pending?.lastSentAt ? kstDayNumber(pending.lastSentAt) === kstDayNumber(now) : false;
      if (pending?.lastSentAt && now.getTime() - pending.lastSentAt.getTime() < GUARDIAN_RESEND_COOLDOWN_MS) {
        const resendAvailableAt = new Date(pending.lastSentAt.getTime() + GUARDIAN_RESEND_COOLDOWN_MS).toISOString();
        throw new AppError("rate_limited", "잠시 후 다시 보낼 수 있어요.", 429, { resendAvailableAt });
      }
      if (pending && sameDay && pending.sendCount >= GUARDIAN_DAILY_SEND_LIMIT) {
        throw new AppError("rate_limited", "오늘은 더 보낼 수 없어요. 내일 다시 시도해 주세요.", 429);
      }

      const token = generateLinkToken();
      const email = input.email.trim();
      const expiresAt = new Date(now.getTime() + GUARDIAN_TOKEN_TTL_MS);
      const box = createSecretBox(gate.config.encryptionKey);
      const base = {
        guardianName: input.guardianName.trim(),
        guardianRelation: input.relation,
        guardianContactMasked: maskEmail(email),
        tokenHash: sha256Hex(token),
        tokenExpiresAt: expiresAt,
        shownPlanId: plan.id,
        shownAmount: plan.amount,
        shownInterval: plan.interval,
        termsVersion: gate.settings.paidTermsVersion,
      };

      const student = await guardianRepo.getStudent(user.id);
      const deliver = async (): Promise<void> => {
        try {
          await notifier.sendConsentRequest({
            to: email,
            studentNickname: student?.nickname ?? null,
            link: `${gate.config.webOrigin}/guardian-consent/${token}`,
            expiresAt,
          });
        } catch (error) {
          console.error("[guardianConsent] 동의 요청 발송 실패", error instanceof Error ? error.name : "unknown");
          alertMailFailure(error, "consent_request");
          throw new AppError("guardian_notifier_unavailable", "보호자에게 안내를 보내지 못했어요. 잠시 후 다시 시도해 주세요.", 503);
        }
      };
      const conflict = () => new AppError("conflict", "보호자 동의 요청을 처리하고 있어요. 잠시 후 다시 시도해 주세요.", 409);

      let record: GuardianConsentRecord | null = null;
      if (pending) {
        // 재발송·정보 수정(오너 D3): 새 토큰·정보는 발송에 성공한 뒤에만 저장한다. 발송이 실패하면 이전 pending 행과
        // 이전 링크가 그대로 유효하다. 발송 뒤 행이 그사이 pending이 아니게 됐으면(이전 링크로 결정 등) 409 — 새 링크는 무효다.
        const patch = {
          ...base,
          guardianContactEncrypted: box.seal(email, guardianContactAad(pending.id)),
          sendCount: pending.sendCount,
        };
        await deliver();
        record = await guardianRepo.updatePending(pending.id, patch);
        if (!record) throw conflict();
      } else {
        // 처음 요청: 행을 먼저 만들어 학생당 pending 1건(23505)을 확보한 뒤 보낸다 — 동시 요청이 둘 다 메일을 보내지 않게.
        // 발송이 실패해도 그 토큰은 아무에게도 가지 않았으므로 지킬 "이전 링크"가 없다. 다음 요청이 이 행을 새 토큰으로 갱신한다.
        const id = randomUUID();
        const inserted = await guardianRepo.insertPending({
          id,
          userId: user.id,
          createdAt: now,
          ...base,
          guardianContactEncrypted: box.seal(email, guardianContactAad(id)),
          sendCount: 0,
        });
        if ("record" in inserted) record = inserted.record;
        if (!record) throw conflict();
        await deliver();
      }
      const sendCount = sameDay && pending ? pending.sendCount + 1 : 1;
      await guardianRepo.markSent(record.id, sendCount, now);

      return {
        created: true,
        body: {
          status: "pending",
          guardianNameMasked: maskName(record.guardianName),
          contactMasked: record.guardianContactMasked,
          expiresAt: expiresAt.toISOString(),
          resendAvailableAt: new Date(now.getTime() + GUARDIAN_RESEND_COOLDOWN_MS).toISOString(),
          relation: record.guardianRelation,
          requestedAt: now.toISOString(),
        },
      };
    },

    async current(user) {
      const latest = await guardianRepo.getLatest(user.id);
      if (!latest) return { status: "none" };
      const now = clock();
      let status = latest.status;
      if (isExpiredPending(latest, now)) {
        await guardianRepo.markExpired(latest.id);
        status = "expired";
      }
      return {
        status,
        guardianNameMasked: maskName(latest.guardianName),
        ...(latest.guardianContactMasked ? { contactMasked: latest.guardianContactMasked } : {}),
        relation: latest.guardianRelation,
        requestedAt: (latest.lastSentAt ?? latest.createdAt).toISOString(),
        ...(latest.decidedAt ? { decidedAt: latest.decidedAt.toISOString() } : {}),
        ...(status === "pending" ? { expiresAt: latest.tokenExpiresAt.toISOString() } : {}),
        ...(status === "pending" && latest.lastSentAt
          ? { resendAvailableAt: new Date(latest.lastSentAt.getTime() + GUARDIAN_RESEND_COOLDOWN_MS).toISOString() }
          : {}),
      };
    },

    async view(token, gate) {
      const record = await loadByToken(token);
      const [student, plan] = await Promise.all([
        guardianRepo.getStudent(record.userId),
        record.shownPlanId ? repo.getPlan(record.shownPlanId) : Promise.resolve(null),
      ]);
      return {
        state: record.status,
        service: GUARDIAN_SERVICE_NAME,
        studentNickname: student?.nickname ?? null,
        studentEmailMasked: student?.email ? maskEmail(student.email) : null,
        plan: {
          name: plan?.name ?? "Basic",
          amount: record.shownAmount ?? plan?.amount ?? 0,
          interval: "month",
        },
        paymentMethods: ["card", "app_store"],
        cancelGuide: GUARDIAN_CANCEL_GUIDE,
        refundNotice: gate.settings.refundNotice,
        refundPolicyUrl: gate.settings.refundPolicyUrl,
        termsVersion: record.termsVersion ?? gate.settings.paidTermsVersion,
        minorContractNotice: GUARDIAN_MINOR_CONTRACT_NOTICE,
        guardianNameMasked: maskName(record.guardianName),
        ...(record.decidedAt ? { decidedAt: record.decidedAt.toISOString() } : {}),
        ...(record.status === "revoked" && record.revokedAt ? { revokedAt: record.revokedAt.toISOString() } : {}),
        identity: identityStatus(record),
      };
    },

    async decide(token, gate, input) {
      const record = await loadByToken(token);
      if (record.status !== "pending") {
        throw new AppError("conflict", "이미 처리된 링크예요.", 409, { state: record.status });
      }
      // 2026-12-24 D11: 본인확인이 필요한 승인은 이름 대조(시도 횟수 소모)보다 먼저 확인한다. 거절은 본인확인 없이 된다(D9).
      const requireIdentity = input.decision === "approve" && identityRequired();
      if (requireIdentity) {
        if (record.identityVerifiedAt === null) {
          throw new AppError("guardian_identity_required", "동의하기 전에 보호자 본인확인을 해 주세요.", 403, { reason: "identity_not_verified" });
        }
        if (input.guardianRelationshipConfirmed !== true) {
          throw new AppError("guardian_identity_required", "학생의 법정대리인인지 확인해 주세요.", 403, { reason: "relationship_not_confirmed" });
        }
      }
      if (normalizeNameForCompare(input.guardianNameConfirm) !== normalizeNameForCompare(record.guardianName)) {
        const attempts = await guardianRepo.recordNameMismatch(record.id, GUARDIAN_NAME_MAX_ATTEMPTS);
        // null: 그사이 pending이 아니게 됐다(병렬 오답으로 만료됐거나 결정됨).
        if (attempts === null) {
          const latest = await guardianRepo.findByTokenHash(record.tokenHash);
          if (!latest || latest.status === "expired" || latest.status === "pending") throw TOKEN_EXPIRED();
          throw new AppError("conflict", "이미 처리된 링크예요.", 409, { state: latest.status });
        }
        if (attempts >= GUARDIAN_NAME_MAX_ATTEMPTS) throw TOKEN_EXPIRED();
        const remaining = GUARDIAN_NAME_MAX_ATTEMPTS - attempts;
        throw new AppError("validation_error", "보호자 이름이 요청한 정보와 달라요. 다시 확인해 주세요.", 400, { remainingAttempts: remaining });
      }

      const revokeToken = input.decision === "approve" ? generateLinkToken() : null;
      const decided = await guardianRepo.decide({
        tokenHash: record.tokenHash,
        decision: input.decision,
        revokeHash: revokeToken ? sha256Hex(revokeToken) : null,
        requireIdentity,
      });
      if (!decided.applied) {
        // 그사이 본인확인이 비워졌다(재발송으로 토큰이 바뀐 경우는 위 token 조회에서 걸리므로 드물다).
        if (decided.identityRequired) {
          throw new AppError("guardian_identity_required", "동의하기 전에 보호자 본인확인을 해 주세요.", 403, { reason: "identity_not_verified" });
        }
        if (decided.status === "expired" || decided.status === "pending") throw TOKEN_EXPIRED();
        throw new AppError("conflict", "이미 처리된 링크예요.", 409, { state: decided.status });
      }
      const state = input.decision === "approve" ? "approved" : "declined";
      // 결정이 적용된 뒤에만 남긴다. 실패해도 결정은 유효하다(`billingConsentEvents` 실패 정책).
      await consentEvents.record(
        guardianPaymentConsentEvent({
          studentUserId: record.userId,
          guardianConsentId: record.id,
          decision: input.decision,
          // 승인에 쓴 본인확인(있으면): 방법·포트원 본인인증 id만(이름·전화번호·CI 없음, D4).
          ...(input.decision === "approve" && record.identityVerifiedAt !== null && record.identityVerificationId
            ? { verificationMethod: record.identityVerificationMethod ?? GUARDIAN_IDENTITY_METHOD, verificationReference: record.identityVerificationId }
            : {}),
        }),
        { userId: record.userId, step: `guardian_${input.decision}` },
      );

      let sent = false;
      try {
        const to = createSecretBox(gate.config.encryptionKey).open(record.guardianContactEncrypted, guardianContactAad(record.id));
        await notifier.sendDecisionReceipt({
          to,
          decision: state,
          ...(revokeToken ? { revokeLink: `${gate.config.webOrigin}/guardian-consent/revoke/${revokeToken}` } : {}),
        });
        sent = true;
      } catch (error) {
        console.error("[guardianConsent] 동의 결과 안내 발송 실패", error instanceof Error ? error.name : "unknown");
        if (state === "approved") {
          // 철회 링크가 보호자에게 가지 않았다(L1 §4.5 철회 수단) — 오너 수동 대응(docs/DEPLOYMENT.md 런북).
          billingAlert("guardian_receipt_failed", { userId: record.userId, code: sendErrorCode(error), step: "approved_receipt" });
        } else {
          alertMailFailure(error, "declined_receipt");
        }
      }
      // RPC는 시각을 돌려주지 않아 다시 읽는다. 읽기가 실패해도 결정은 이미 적용됐으므로 응답 시각으로 대신한다.
      const decidedRecord = await guardianRepo.findByTokenHash(record.tokenHash).catch(() => null);
      const decidedAt = (decidedRecord?.decidedAt ?? clock()).toISOString();
      // 철회 토큰 평문은 이 승인 응답에만 한 번 실린다(Q-16 A안) — 저장소엔 해시만, 메일 링크와 같은 값. 로그·알림에는 넣지 않는다.
      return { state, revokeAvailable: revokeToken !== null && sent, decidedAt, ...(revokeToken ? { revokeToken } : {}) };
    },

    async revoke(token) {
      if (!isLinkTokenShape(token)) throw TOKEN_INVALID();
      // 학생이 탈퇴한 동의(user_id null)는 철회 링크도 "없는 링크"(404) — view·decide와 같다. 철회 RPC는 user_id를 보지 않으므로 먼저 확인한다.
      const linked = await guardianRepo.findByRevokeHash(sha256Hex(token));
      if (!linked) throw TOKEN_INVALID();
      const result = await guardianRepo.revoke(sha256Hex(token));
      if (!result.applied) {
        if (result.status === null) throw TOKEN_INVALID();
        throw new AppError("conflict", result.status === "revoked" ? "이미 철회된 동의예요." : "철회할 수 없는 상태예요.", 409, { state: result.status });
      }
      const revokedRecord = await guardianRepo.findByRevokeHash(sha256Hex(token)).catch(() => null);
      if (revokedRecord) {
        await consentEvents.record(
          guardianPaymentConsentEvent({ studentUserId: revokedRecord.userId, guardianConsentId: revokedRecord.id, decision: "withdraw" }),
          { userId: revokedRecord.userId, step: "guardian_withdraw" },
        );
      } else {
        billingAlert("consent_record_failed", { step: "guardian_withdraw", detail: "철회는 적용됐지만 동의 기록을 다시 읽지 못해 consent_events를 남기지 못함" });
      }
      return {
        state: "revoked",
        provider: result.provider,
        revokedAt: (revokedRecord?.revokedAt ?? clock()).toISOString(),
        ...(result.subscriptionStatus === "cancel_scheduled" && result.currentPeriodEnd
          ? { usableUntil: result.currentPeriodEnd.toISOString() }
          : {}),
      };
    },

    async startIdentity(token) {
      const record = await loadByToken(token);
      if (record.status !== "pending") throw new AppError("conflict", "이미 처리된 링크예요.", 409, { state: record.status });
      const config = identity.available ? identity.publicConfig : null;
      if (!identityRequired() || !config) throw IDENTITY_UNAVAILABLE();
      if (record.identityVerifiedAt !== null) throw IDENTITY_ALREADY_VERIFIED();

      // 128비트 난수(hex). 포트원 id 허용 문자([A-Za-z0-9_-])·경로 검사(GUARDIAN_IDENTITY_VERIFICATION_ID_PATTERN)와 맞다.
      const identityVerificationId = `gv_${randomBytes(16).toString("hex")}`;
      const issued = await guardianRepo.issueIdentityVerification(record.id, identityVerificationId, GUARDIAN_IDENTITY_DAILY_START_LIMIT);
      if (!issued.applied) {
        if (issued.reason === "rate_limited") throw new AppError("rate_limited", "오늘은 본인인증을 더 시작할 수 없어요. 내일 다시 시도해 주세요.", 429);
        if (issued.reason === "already_verified") throw IDENTITY_ALREADY_VERIFIED();
        const latest = await guardianRepo.findByTokenHash(record.tokenHash);
        if (!latest || latest.status === "pending" || latest.status === "expired") throw TOKEN_EXPIRED();
        throw new AppError("conflict", "이미 처리된 링크예요.", 409, { state: latest.status });
      }
      return { identityVerificationId, storeId: config.storeId, channelKey: config.channelKey };
    },

    async completeIdentity(identityVerificationId) {
      if (!GUARDIAN_IDENTITY_VERIFICATION_ID_PATTERN.test(identityVerificationId)) throw IDENTITY_NOT_FOUND();
      const record = await guardianRepo.findByIdentityVerificationId(identityVerificationId);
      if (!record) throw IDENTITY_NOT_FOUND();
      const now = clock();
      if (isExpiredPending(record, now)) {
        await guardianRepo.markExpired(record.id);
        throw TOKEN_EXPIRED();
      }
      if (record.status === "expired") throw TOKEN_EXPIRED();
      if (record.status !== "pending") throw new AppError("conflict", "이미 처리된 링크예요.", 409, { state: record.status });
      if (record.identityVerifiedAt !== null) throw IDENTITY_ALREADY_VERIFIED();
      const issuedAt = record.identityVerificationIssuedAt;
      if (!issuedAt || now.getTime() - issuedAt.getTime() > GUARDIAN_IDENTITY_TTL_MS) {
        throw new AppError("identity_verification_expired", "본인인증 시간이 지났어요. 다시 시도해 주세요.", 410);
      }
      if (!identityRequired() || !identity.available) throw IDENTITY_UNAVAILABLE();

      let result: IdentityVerificationResult;
      try {
        result = await identity.verify(identityVerificationId);
      } catch (error) {
        if (error instanceof IdentityVerificationError && isNotVerifiedKind(error)) throw IDENTITY_NOT_VERIFIED("not_found");
        // 오류 종류·상태 코드만 남긴다(응답 본문·시크릿·id 없음).
        const code = error instanceof IdentityVerificationError ? `${error.kind}${error.status !== null ? `:${error.status}` : ""}` : "unknown";
        console.error("[guardianConsent] 보호자 본인확인 조회 실패", code);
        const configProblem =
          error instanceof IdentityVerificationError && (error.kind === "auth" || error.kind === "not_configured" || error.kind === "disabled");
        billingAlert(configProblem ? "guardian_identity_config_invalid" : "guardian_identity_provider_failed", { code, step: "identity_complete" });
        throw IDENTITY_UNAVAILABLE();
      }
      // 어댑터가 id·채널 키·VERIFIED 상태를 이미 대조했다. 여기서는 결과 id가 요청한 id와 같은지 한 번 더 본다.
      if (!result.verified || result.referenceId !== identityVerificationId) throw IDENTITY_NOT_VERIFIED("not_verified");
      if (result.isAdult === false) {
        throw new AppError("guardian_not_adult", "만 19세 이상인 법정대리인만 동의할 수 있어요.", 403);
      }
      if (result.isAdult !== true) throw IDENTITY_NOT_VERIFIED("birth_date_unreadable");

      const verifiedAt = await guardianRepo.markIdentityVerified({
        id: record.id,
        identityVerificationId,
        method: GUARDIAN_IDENTITY_METHOD,
      });
      if (!verifiedAt) {
        // 그사이 재발송·다시 시작(id 교체)·결정·만료·다른 완료 요청이 먼저 끝났다.
        const latest = await guardianRepo.findByIdentityVerificationId(identityVerificationId);
        if (latest?.identityVerifiedAt) throw IDENTITY_ALREADY_VERIFIED();
        throw IDENTITY_NOT_FOUND();
      }
      return { verified: true, verifiedAt: verifiedAt.toISOString() };
    },
  };
}
