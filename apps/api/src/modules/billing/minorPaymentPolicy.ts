import { AppError } from "../../shared/errors/AppError";
import type { IdentityVerificationService } from "../../infrastructure/identity/identityVerificationService";

/**
 * 만 19세 미만 Basic(토스·Apple) 결제 열림 정책(약관 v1.2 제6조의8 제2항, POLICY §9, L1_BILLING §4.5 — 오너 결정 2026-12-20).
 *
 * 보호자 본인확인 절차를 제공하기 전에는 만 19세 미만 이용자가 Basic 결제를 **새로 시작할 수 없다**
 * (체크아웃 start·confirm·incomplete 재시도, past_due 재결제, Apple 구매 자격, 보호자 동의 요청 POST).
 * 열림 조건 = `identity.available && GUARDIAN_IDENTITY_FLOW_READY`.
 *
 * `GUARDIAN_IDENTITY_FLOW_READY`는 일부러 **코드 상수 false**다 — 지금 보호자 동의 흐름은 본인확인을 호출하지 않으므로
 * env만 바꿔서 미성년 결제를 열 수 없게 한다. 보호자 동의 화면에 본인확인(`identity.verify`)을 연결할 때 이 상수를
 * env `MINOR_BASIC_PURCHASE_ENABLED`(기본 off)로 바꾼다. 선불 충전의 `MINOR_CREDIT_PURCHASE_ENABLED`도 같은 헬퍼로 판정한다
 * (scope만 다르다).
 */
export const GUARDIAN_IDENTITY_FLOW_READY = false;

export const MINOR_PAYMENT_UNAVAILABLE_REASON = "guardian_verification_unavailable" as const;
export const MINOR_PAYMENT_UNAVAILABLE_MESSAGE = "만 19세 미만은 보호자 본인확인 절차가 준비된 뒤 결제할 수 있어요.";

export interface MinorPaymentPolicy {
  /** 만 19세 미만 Basic 결제가 열려 있는지. 성인에게는 쓰지 않는다. */
  isMinorPaymentOpen(): boolean;
  /** 미성년이고 닫혀 있으면 `403 guardian_consent_required`(`details.reason = "guardian_verification_unavailable"`). */
  assertMinorPaymentOpen(ageDeclaration: string | null | undefined): void;
}

export function minorPaymentUnavailableError(): AppError {
  return new AppError("guardian_consent_required", MINOR_PAYMENT_UNAVAILABLE_MESSAGE, 403, { reason: MINOR_PAYMENT_UNAVAILABLE_REASON });
}

/** 고정 열림/닫힘(테스트 주입용). 운영은 `createMinorPaymentPolicy`를 쓴다. */
export function fixedMinorPaymentPolicy(open: boolean): MinorPaymentPolicy {
  return {
    isMinorPaymentOpen: () => open,
    assertMinorPaymentOpen(ageDeclaration) {
      if (ageDeclaration === "minor_under_19" && !open) throw minorPaymentUnavailableError();
    },
  };
}

export function createMinorPaymentPolicy(
  identity: Pick<IdentityVerificationService, "available">,
  flowReady: boolean = GUARDIAN_IDENTITY_FLOW_READY,
): MinorPaymentPolicy {
  return fixedMinorPaymentPolicy(identity.available && flowReady);
}

/** 운영 기본과 같은 닫힘. `createBillingPhase2Deps`에 정책을 주지 않으면 이 값이다. */
export const CLOSED_MINOR_PAYMENT_POLICY: MinorPaymentPolicy = fixedMinorPaymentPolicy(false);
