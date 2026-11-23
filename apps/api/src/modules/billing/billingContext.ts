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

/** 동의 증빙용 요청 정보(L1 §7.1 subscription_consents.ip·user_agent). */
export interface RequestMeta {
  ip: string | null;
  userAgent: string | null;
}

export function requestMeta(req: Request): RequestMeta {
  const userAgent = req.header("user-agent");
  return {
    ip: req.ip ?? null,
    userAgent: userAgent ? userAgent.slice(0, 512) : null,
  };
}
