import { randomUUID } from "node:crypto";
import type {
  GuardianConsentCurrentResponse,
  GuardianConsentRequestResponse,
  GuardianConsentView,
  GuardianDecisionResponse,
  GuardianRelation,
  GuardianRevokeResponse,
} from "shared-types";
import type { BillingCheckoutRepository, PlanRecord } from "../../infrastructure/persistence/billingCheckoutRepository";
import type { GuardianConsentRecord, GuardianConsentRepository } from "../../infrastructure/persistence/guardianConsentRepository";
import type { GuardianNotifier } from "../../infrastructure/notify/guardianNotifier";
import { AppError } from "../../shared/errors/AppError";
import type { AuthenticatedUser } from "../../shared/types/auth-user";
import type { OpenCheckoutGate, RequestMeta } from "./billingContext";
import { PLAN_ID } from "./checkoutService";
import { kstDayNumber } from "./kstTime";
import { maskEmail, maskName, normalizeNameForCompare } from "./maskers";
import { createSecretBox, guardianContactAad } from "./secretBox";
import { generateLinkToken, isLinkTokenShape, sha256Hex } from "./tokens";

/**
 * 만 19세 미만 보호자(법정대리인) 동의(L1_BILLING §4.5, 계획 Q-O4·Q-O5·F11).
 * - 토큰: randomBytes(32) base64url, sha256 해시만 저장, 유효 7일. 링크 원문은 발송기로만 나간다(응답·로그 금지).
 * - 재발송: 60초 쿨다운, KST 하루 5회(초과 429). pending이 있으면 정보 수정 + 토큰 재발급(이전 링크 무효).
 * - 보호자 이름 재입력 대조(공백 정규화), 5회 실패 시 링크 만료. 철회 링크는 동의 완료 안내로만 보낸다.
 */

export const GUARDIAN_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const GUARDIAN_RESEND_COOLDOWN_MS = 60_000;
export const GUARDIAN_DAILY_SEND_LIMIT = 5;
export const GUARDIAN_NAME_MAX_ATTEMPTS = 5;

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
}

export interface GuardianConsentService {
  request(user: AuthenticatedUser, gate: OpenCheckoutGate, input: GuardianRequestInput): Promise<{ created: boolean; body: GuardianConsentRequestResponse }>;
  current(user: AuthenticatedUser): Promise<GuardianConsentCurrentResponse>;
  view(token: string, gate: OpenCheckoutGate): Promise<GuardianConsentView>;
  decide(token: string, gate: OpenCheckoutGate, input: { decision: "approve" | "decline"; guardianNameConfirm: string }, meta: RequestMeta): Promise<GuardianDecisionResponse>;
  revoke(token: string, meta: RequestMeta): Promise<GuardianRevokeResponse>;
}

const TOKEN_INVALID = () => new AppError("guardian_token_invalid", "링크를 찾을 수 없어요.", 404);
const TOKEN_EXPIRED = () => new AppError("guardian_token_expired", "링크가 만료됐어요. 학생에게 동의 요청을 다시 보내 달라고 해 주세요.", 410);

export function createGuardianConsentService({ repo, guardianRepo, notifier, clock }: GuardianConsentServiceDeps): GuardianConsentService {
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
      const plan = await requirePlan();
      const approved = await guardianRepo.findApproved(user.id, { planId: plan.id, amount: plan.amount, interval: plan.interval });
      if (approved) {
        return {
          created: false,
          body: {
            status: "approved",
            guardianNameMasked: maskName(approved.guardianName),
            contactMasked: approved.guardianContactMasked,
            expiresAt: null,
            resendAvailableAt: null,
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

      let record: GuardianConsentRecord | null = null;
      if (pending) {
        record = await guardianRepo.updatePending(pending.id, {
          ...base,
          guardianContactEncrypted: box.seal(email, guardianContactAad(pending.id)),
          sendCount: pending.sendCount,
        });
      } else {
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
      }
      if (!record) throw new AppError("conflict", "보호자 동의 요청을 처리하고 있어요. 잠시 후 다시 시도해 주세요.", 409);

      const student = await guardianRepo.getStudent(user.id);
      try {
        await notifier.sendConsentRequest({
          to: email,
          studentNickname: student?.nickname ?? null,
          link: `${gate.config.webOrigin}/guardian-consent/${token}`,
          expiresAt,
        });
      } catch (error) {
        console.error("[guardianConsent] 동의 요청 발송 실패", error instanceof Error ? error.name : "unknown");
        throw new AppError("guardian_notifier_unavailable", "보호자에게 안내를 보내지 못했어요. 잠시 후 다시 시도해 주세요.", 503);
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
      };
    },

    async decide(token, gate, input, meta) {
      const record = await loadByToken(token);
      if (record.status !== "pending") {
        throw new AppError("conflict", "이미 처리된 링크예요.", 409, { state: record.status });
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
        ip: meta.ip,
        userAgent: meta.userAgent,
        revokeHash: revokeToken ? sha256Hex(revokeToken) : null,
      });
      if (!decided.applied) {
        if (decided.status === "expired" || decided.status === "pending") throw TOKEN_EXPIRED();
        throw new AppError("conflict", "이미 처리된 링크예요.", 409, { state: decided.status });
      }
      const state = input.decision === "approve" ? "approved" : "declined";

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
      }
      return { state, revokeAvailable: revokeToken !== null && sent };
    },

    async revoke(token, meta) {
      if (!isLinkTokenShape(token)) throw TOKEN_INVALID();
      const result = await guardianRepo.revoke(sha256Hex(token), meta.ip, meta.userAgent);
      if (!result.applied) {
        if (result.status === null) throw TOKEN_INVALID();
        throw new AppError("conflict", result.status === "revoked" ? "이미 철회된 동의예요." : "철회할 수 없는 상태예요.", 409, { state: result.status });
      }
      return {
        state: "revoked",
        provider: result.provider,
        ...(result.subscriptionStatus === "cancel_scheduled" && result.currentPeriodEnd
          ? { usableUntil: result.currentPeriodEnd.toISOString() }
          : {}),
      };
    },
  };
}
