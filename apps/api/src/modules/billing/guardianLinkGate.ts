import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { GuardianConsentRepository } from "../../infrastructure/persistence/guardianConsentRepository";
import { AppError } from "../../shared/errors/AppError";
import type { CheckoutAvailability, OpenCheckoutSettings } from "./checkoutAvailability";
import { DEFAULT_CREDIT_REFUND_POLICY_URL, type CreditGateService, type OpenCreditGate } from "./credits/creditCheckoutService";
import { isLinkTokenShape, sha256Hex } from "./tokens";

/** 보호자 동의 요청·조회·결정에 필요한 값. 구독 결제 게이트(OpenCheckoutGate)도 이 모양이다. */
export interface GuardianGate {
  config: { encryptionKey: Buffer; webOrigin: string };
  settings: Pick<OpenCheckoutSettings, "paidTermsVersion" | "refundNotice" | "refundPolicyUrl">;
}

/** 열린 충전 게이트 → 보호자 게이트. 환불 문구는 크레딧 환불 요약을 쓴다. */
export function creditGuardianGate(gate: OpenCreditGate, encryptionKey: Buffer): GuardianGate {
  return {
    config: { encryptionKey, webOrigin: gate.config.webOrigin },
    settings: {
      paidTermsVersion: gate.checkout.paidTermsVersion,
      refundNotice: gate.refundNotice,
      refundPolicyUrl: gate.checkout.refundPolicyUrl ?? DEFAULT_CREDIT_REFUND_POLICY_URL,
    },
  };
}

export type GuardianLinkTarget = { consentToken: string } | { identityVerificationId: string };

export interface GuardianLinkGate {
  /** 닫혀 있으면 null(공개 API는 404 — 링크가 있는지 알려 주지 않는다). */
  resolve(target: GuardianLinkTarget): Promise<GuardianGate | null>;
}

/**
 * 보호자 공개 링크의 열림 판정. 동의 범위마다 결제 게이트가 다르다: 구독 = 구독 결제 열림(`requireBillingOpen`), 충전 = 크레딧 충전 열림.
 * 그래서 Basic 구독을 열지 않고 충전만 열어도 충전 동의 링크는 동작한다. 충전이 설정되지 않았으면(키 없음) DB를 읽지 않고 예전과 같다.
 */
export function createGuardianLinkGate({
  availability,
  creditGate,
  creditEncryptionKey,
  guardianRepo,
}: {
  availability: CheckoutAvailability;
  creditGate: CreditGateService;
  /** 충전 일반결제가 설정됐을 때의 보호자 연락처 암호화 키. 없으면 충전 동의 링크는 닫힘. */
  creditEncryptionKey: Buffer | null;
  guardianRepo: Pick<GuardianConsentRepository, "findByTokenHash" | "findByIdentityVerificationId">;
}): GuardianLinkGate {
  return {
    async resolve(target) {
      if (creditEncryptionKey) {
        const record =
          "consentToken" in target
            ? isLinkTokenShape(target.consentToken)
              ? await guardianRepo.findByTokenHash(sha256Hex(target.consentToken))
              : null
            : await guardianRepo.findByIdentityVerificationId(target.identityVerificationId);
        if (record?.scope === "credit_packs") {
          const gate = await creditGate.check(record.userId);
          return gate.open ? creditGuardianGate(gate, creditEncryptionKey) : null;
        }
      }
      const gate = await availability.check();
      return gate.open ? gate : null;
    },
  };
}

const gates = new WeakMap<Request, GuardianGate>();

export function requireGuardianGate(req: Request): GuardianGate {
  const gate = gates.get(req);
  if (!gate) throw linkInvalidError();
  return gate;
}

function linkInvalidError(): AppError {
  return new AppError("guardian_token_invalid", "링크를 찾을 수 없어요.", 404);
}

/** 닫힘·판정 실패는 모두 404 `guardian_token_invalid`. */
export function createRequireGuardianLinkOpen(linkGate: GuardianLinkGate, targetOf: (req: Request) => GuardianLinkTarget): RequestHandler {
  return async function requireGuardianLinkOpen(req: Request, _res: Response, next: NextFunction): Promise<void> {
    let gate: GuardianGate | null;
    try {
      gate = await linkGate.resolve(targetOf(req));
    } catch (error) {
      console.error("[guardianLinkGate] 열림 판정 실패 — 닫힘으로 봅니다", error instanceof Error ? error.message : "unknown");
      gate = null;
    }
    if (!gate) {
      next(linkInvalidError());
      return;
    }
    gates.set(req, gate);
    next();
  };
}
