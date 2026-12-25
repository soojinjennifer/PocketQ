import { CONSENT_CUTOVER_AT, findConsentDocument, TERMS_V1_2_DOCUMENT_VERSION, type ConsentAction } from "validation";
import {
  ConsentStoreUnavailableError,
  type ConsentRepository,
  type NewConsentEvent,
} from "../../infrastructure/persistence/consentRepository";
import { billingAlert } from "./opsAlert";

/**
 * 결제·Apple·보호자 동의의 서버 동의 이력(`consent_events`, POLICY §5·§6) 기록(정책 2026-12 P1b).
 *
 * - 약관 v1.2 시행(`CONSENT_CUTOVER_AT`, 2026-12-30 00:00 KST)부터만 남긴다. 그 전 결제는 `subscription_consents`·`guardian_consents`만.
 * - 실패 정책(D-14 기본값): 테이블 없음(마이그레이션 적용 전) → console.warn 후 진행 / 기타 오류 → 진행 + `[billing-alert] consent_record_failed`.
 *   결제·동의 흐름은 막지 않는다 — 원장 증빙(`subscription_consents` 등)은 이미 남았다. 이 기록기는 던지지 않는다.
 * - 같은 멱등 키 재시도(duplicate)는 조용히 건너뛴다.
 * - 이름·연락처·IP·브라우저 정보는 넣지 않는다. 보호자 동의는 `guardianReference = guardian_consents.id`만.
 */

const CUTOVER_MS = Date.parse(CONSENT_CUTOVER_AT);

export interface BillingConsentRecorder {
  record(event: NewConsentEvent, alert: { userId: string | null; step: string }): Promise<void>;
}

/** 저장소가 없으면(기본 미주입) 아무것도 하지 않는다. */
export const NOOP_BILLING_CONSENT_RECORDER: BillingConsentRecorder = { record: () => Promise.resolve() };

export function createBillingConsentRecorder(
  repository: Pick<ConsentRepository, "insertEvents"> | null | undefined,
  clock: () => Date,
): BillingConsentRecorder {
  if (!repository) return NOOP_BILLING_CONSENT_RECORDER;
  return {
    async record(event, alert) {
      if (clock().getTime() < CUTOVER_MS) return;
      try {
        await repository.insertEvents([event]);
      } catch (error) {
        if (error instanceof ConsentStoreUnavailableError) {
          console.warn(`[billing] consent_events 테이블이 없어 동의 이력을 남기지 않았습니다(step: ${alert.step}).`);
          return;
        }
        billingAlert("consent_record_failed", {
          userId: alert.userId,
          step: alert.step,
          detail: error instanceof Error ? error.message.slice(0, 120) : "unknown",
        });
      }
    },
  };
}

const PAID_DOCUMENT = findConsentDocument("paid_subscription", TERMS_V1_2_DOCUMENT_VERSION);
const GUARDIAN_DOCUMENT = findConsentDocument("guardian_payment", TERMS_V1_2_DOCUMENT_VERSION);

export interface PaidSubscriptionConsentInput {
  userId: string;
  subscriptionConsentId: string;
  shownAmount: number;
  interval: string;
  provider: "toss" | "apple";
}

/** 유료 구독(정기결제·약관·환불) 동의. 키 `paid:{subscriptionConsentId}` — `subscription_consents` 1행당 1건. */
export function paidSubscriptionConsentEvent(input: PaidSubscriptionConsentInput): NewConsentEvent {
  return {
    subjectUserId: input.userId,
    actorType: "self",
    consentType: "paid_subscription",
    documentVersion: TERMS_V1_2_DOCUMENT_VERSION,
    documentRef: PAID_DOCUMENT?.ref ?? null,
    scope: {
      subscriptionConsentId: input.subscriptionConsentId,
      shownAmount: input.shownAmount,
      interval: input.interval,
      provider: input.provider,
    },
    action: "agree",
    retentionClass: PAID_DOCUMENT?.retentionClass ?? "transaction_5y",
    idempotencyKey: `paid:${input.subscriptionConsentId}`,
  };
}

export type GuardianConsentDecision = "approve" | "decline" | "withdraw";

/**
 * 보호자 결제 동의(승인·거절·철회). 대상은 학생(회원), 행위자는 보호자. `guardianReference`는 `guardian_consents.id`뿐(이름·연락처 금지).
 * 키 `guardian:{id}:{decision}` — 한 동의 요청당 결정·철회 각 1건.
 * 본인확인을 거친 승인이면 `verificationMethod`(채널 단위 값)·`verificationReference`(포트원 본인인증 id)를 남긴다(2026-12-24 D4 — 개인정보 없음).
 */
export function guardianPaymentConsentEvent(input: {
  studentUserId: string;
  guardianConsentId: string;
  decision: GuardianConsentDecision;
  verificationMethod?: string;
  verificationReference?: string;
  /** 충전 동의면 그 충전 조건(개인정보 없음). 구독 동의는 생략. */
  credit?: { packId: string; amount: number; credits: number; bonusCredits: number };
}): NewConsentEvent {
  const action: ConsentAction = input.decision === "approve" ? "agree" : input.decision === "decline" ? "decline" : "withdraw";
  return {
    subjectUserId: input.studentUserId,
    actorType: "guardian",
    guardianReference: input.guardianConsentId,
    consentType: "guardian_payment",
    documentVersion: TERMS_V1_2_DOCUMENT_VERSION,
    documentRef: GUARDIAN_DOCUMENT?.ref ?? null,
    scope: input.credit
      ? {
          purpose: "credit_packs",
          packId: input.credit.packId,
          amount: input.credit.amount,
          credits: input.credit.credits,
          bonusCredits: input.credit.bonusCredits,
        }
      : {},
    action,
    ...(input.verificationMethod ? { verificationMethod: input.verificationMethod } : {}),
    ...(input.verificationReference ? { verificationReference: input.verificationReference } : {}),
    retentionClass: GUARDIAN_DOCUMENT?.retentionClass ?? "transaction_5y",
    idempotencyKey: `guardian:${input.guardianConsentId}:${input.decision}`,
  };
}
