import type { Request } from "express";
import type { CreditAccessMode } from "../getEntitlement";

/**
 * requireEntitlement가 정한 이번 요청의 크레딧 처리 방식(C1)을 요청에 붙인다. 없으면 차감 없음
 * (Basic·무료 운영·체험·크레딧 스위치 off·판정 실패 허용 O2). 전역 Request 증강 대신 WeakMap을 쓴다(`request-user.ts`와 같은 이유).
 */
const modes = new WeakMap<Request, CreditAccessMode>();

export function setRequestCreditMode(req: Request, mode: CreditAccessMode): void {
  modes.set(req, mode);
}

export function getRequestCreditMode(req: Request): CreditAccessMode | undefined {
  return modes.get(req);
}
