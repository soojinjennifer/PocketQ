import type { Request } from "express";
import type { CheckoutGate } from "./checkoutAvailability";

/** 열린 결제 게이트(설정·키 포함). requireBillingOpen이 요청에 붙이고 핸들러가 꺼내 쓴다. */
export type OpenCheckoutGate = Extract<CheckoutGate, { open: true }>;

const gates = new WeakMap<Request, OpenCheckoutGate>();

export function setRequestBillingGate(req: Request, gate: OpenCheckoutGate): void {
  gates.set(req, gate);
}

export function getRequestBillingGate(req: Request): OpenCheckoutGate | undefined {
  return gates.get(req);
}

// 동의 증빙용 요청 정보(IP·User-Agent, 구 `requestMeta`)는 정책 2026-12 P1b로 수집하지 않는다. rate limit의 `req.ip`는 그대로 쓴다.
