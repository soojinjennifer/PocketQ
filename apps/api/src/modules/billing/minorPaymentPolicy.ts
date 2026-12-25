import { AppError } from "../../shared/errors/AppError";
import type { IdentityVerificationService } from "../../infrastructure/identity/identityVerificationService";

/**
 * 만 19세 미만 결제 열림 정책(약관 v1.2 제6조의8 제2항, POLICY §9, L1_BILLING §4.5 — 오너 결정 2026-12-20·2026-12-24).
 *
 * 보호자 본인확인(포트원 V2 본인인증, KG이니시스 통합인증)을 거친 보호자 동의가 있어야 만 19세 미만이 결제를 **새로 시작할 수 있다**
 * (체크아웃 start·confirm·incomplete 재시도, past_due 재결제, 보호자 동의 요청 POST).
 *
 * 결제 범위(scope)마다 따로 판정한다(2026-12-24 D6):
 * - Basic(토스) = `identity.available && MINOR_BASIC_PURCHASE_ENABLED`(env, 정확히 "true", 기본 off). 열리면 새 승인·새 결제에
 *   보호자 본인확인이 필요하다(`requiresGuardianIdentity`).
 * - Apple 구매 자격 = 항상 닫힘(미성년 Apple 구매는 열지 않는다 — D6).
 * - 선불 충전 = `identity.available && MINOR_CREDIT_PURCHASE_ENABLED`(기본 off, 2026-12-25). 충전 1건마다 본인확인을 거친 보호자 동의가 필요하다
 *   (L1 §6B.8, `credits/creditGuardianConsents.ts`).
 */

export const MINOR_PAYMENT_UNAVAILABLE_REASON = "guardian_verification_unavailable" as const;
export const MINOR_PAYMENT_UNAVAILABLE_MESSAGE = "만 19세 미만은 보호자 본인확인 절차가 준비된 뒤 결제할 수 있어요.";

export interface MinorPaymentPolicy {
  /** 만 19세 미만 결제가 열려 있는지. 성인에게는 쓰지 않는다. */
  isMinorPaymentOpen(): boolean;
  /**
   * 보호자 승인과 새 결제에 보호자 본인확인(`identity_verified_at`)이 필요한지(2026-12-24 D5·D11). 운영은 `isMinorPaymentOpen()`과 같다 —
   * 열려 있으면 본인확인 없이 받은 예전 승인 동의로는 새 결제를 할 수 없다. 정기 갱신은 이 값과 무관하다.
   */
  requiresGuardianIdentity(): boolean;
  /** 미성년이고 닫혀 있으면 `403 guardian_consent_required`(`details.reason = "guardian_verification_unavailable"`). */
  assertMinorPaymentOpen(ageDeclaration: string | null | undefined): void;
}

export function minorPaymentUnavailableError(): AppError {
  return new AppError("guardian_consent_required", MINOR_PAYMENT_UNAVAILABLE_MESSAGE, 403, { reason: MINOR_PAYMENT_UNAVAILABLE_REASON });
}

/**
 * 고정 열림/닫힘(테스트 주입용). 운영은 `createMinorPaymentPolicies`를 쓴다.
 * `identityRequired` 기본값은 `open`(운영과 같다). 테스트는 예전 이메일 동의 흐름을 보려고 false로 줄 수 있다.
 */
export function fixedMinorPaymentPolicy(open: boolean, identityRequired: boolean = open): MinorPaymentPolicy {
  return {
    isMinorPaymentOpen: () => open,
    requiresGuardianIdentity: () => identityRequired,
    assertMinorPaymentOpen(ageDeclaration) {
      if (ageDeclaration === "minor_under_19" && !open) throw minorPaymentUnavailableError();
    },
  };
}

/** 운영 기본과 같은 닫힘. `createBillingPhase2Deps`에 정책을 주지 않으면 이 값이다. */
export const CLOSED_MINOR_PAYMENT_POLICY: MinorPaymentPolicy = fixedMinorPaymentPolicy(false);

/** 미성년 결제 정책: 본인확인 서비스 사용 가능 **그리고** 그 범위의 env 스위치. */
export function createMinorPaymentPolicy(
  identity: Pick<IdentityVerificationService, "available">,
  purchaseEnabled: boolean,
): MinorPaymentPolicy {
  return fixedMinorPaymentPolicy(identity.available && purchaseEnabled);
}

export interface MinorPurchaseSwitches {
  /** env MINOR_BASIC_PURCHASE_ENABLED. */
  basic: boolean;
  /** env MINOR_CREDIT_PURCHASE_ENABLED(보호자 연락처 암호화 키가 없으면 부르는 쪽이 false로 넘긴다). */
  credits: boolean;
}

export interface MinorPaymentPolicies {
  /** Basic(토스) 체크아웃·재결제·preview·보호자 동의 요청·보호자 화면 본인확인. */
  basic: MinorPaymentPolicy;
  /** Apple 구매 자격(`purchase-eligibility`·`purchase-start`). 항상 닫힘(D6). */
  apple: MinorPaymentPolicy;
  /** 선불 충전과 충전 1건 보호자 동의. */
  credits: MinorPaymentPolicy;
}

export function createMinorPaymentPolicies(
  identity: Pick<IdentityVerificationService, "available">,
  switches: MinorPurchaseSwitches,
): MinorPaymentPolicies {
  return {
    basic: createMinorPaymentPolicy(identity, switches.basic),
    apple: CLOSED_MINOR_PAYMENT_POLICY,
    credits: createMinorPaymentPolicy(identity, switches.credits),
  };
}
