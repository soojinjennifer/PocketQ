import { z } from "zod";

/**
 * 선불 크레딧 C2 요청 본문(docs/API_SPEC.md "선불 크레딧 C2"). 금액·크레딧은 비교에만 쓴다 — 청구·지급 값은 항상 credit_packs.
 */

const CREDIT_ORDER_ID = z.string().regex(/^cr_[0-9a-f]{32}$/);
const MONEY = z.number().int().min(0).max(100_000_000);
const CREDITS = z.number().int().min(0).max(10_000_000);
const IDEMPOTENCY_KEY = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);
const REFUND_KIND = z.enum(["withdrawal_7d", "paid_balance", "claim"]);

export const creditCheckoutStartSchema = z.object({
  packId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  agreeConditions: z.literal(true),
  agreeTermsRefund: z.literal(true),
  shownAmount: MONEY,
  shownCredits: CREDITS,
  shownCreditsPerProblem: z.number().int().min(1).max(10_000),
  shownTermsVersion: z.string().min(1).max(64),
  shownPricingVersion: z.string().min(1).max(64),
});

export const creditCheckoutConfirmSchema = z.object({
  orderId: CREDIT_ORDER_ID,
  paymentKey: z.string().min(1).max(200),
  amount: MONEY,
});

export const creditCheckoutAbortSchema = z.object({
  creditOrderId: CREDIT_ORDER_ID,
  /** 토스 fail 쿼리의 orderId(있으면). 형식이 달라도 400 대신 비교에서 걸러진다. */
  orderId: z.string().min(1).max(64).optional(),
  code: z.string().min(1).max(64).optional(),
  message: z.string().min(1).max(300).optional(),
});

export const creditAdjustSchema = z.object({
  userId: z.string().uuid(),
  delta: z.number().int().refine((n) => n !== 0 && Math.abs(n) <= 1_000_000, "delta는 0이 아닌 정수"),
  kind: z.enum(["paid", "bonus"]),
  reason: z.string().trim().min(1).max(200),
  idempotencyKey: IDEMPOTENCY_KEY,
});

export const creditRefundQuoteSchema = z.object({
  orderId: CREDIT_ORDER_ID,
  kind: REFUND_KIND,
  /** 선택: 판정 기준 시각(없으면 지금). refund와 같은 값을 넣어 미리 본다. */
  requestedAt: z.iso.datetime({ offset: true }).optional(),
});

export const creditRefundSchema = z.object({
  orderId: CREDIT_ORDER_ID,
  kind: REFUND_KIND,
  requestedAt: z.iso.datetime({ offset: true }),
  expectedAmount: MONEY.optional(),
  amount: z.number().int().positive().max(100_000_000).optional(),
  reclaim: z.object({ paidCredits: CREDITS, bonusCredits: CREDITS }).optional(),
  reason: z.string().trim().min(1).max(200),
  idempotencyKey: IDEMPOTENCY_KEY,
});
