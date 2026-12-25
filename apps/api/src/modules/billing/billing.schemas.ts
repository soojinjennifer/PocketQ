import { z } from "zod";

/**
 * 결제 Phase 2 요청 본문 스키마(docs/API_SPEC.md "결제·구독 Phase 2"). z.object는 모르는 키를 버린다 —
 * 본문에 amount 같은 가격 값을 넣어도 무시된다(L1 §8 "금액은 항상 서버가 계산").
 */

/** "YYYY-MM-DD"가 실제 달력 날짜인지(2026-02-30 등 거부). */
function isCalendarDate(value: string): boolean {
  const [year, month, day] = value.split("-").map(Number);
  if (year === undefined || month === undefined || day === undefined) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export const ageDeclarationSchema = z.object({
  declaration: z.enum(["adult_19_plus", "minor_under_19"]),
});

export const guardianConsentRequestSchema = z.object({
  guardianName: z.string().trim().min(1).max(30),
  relation: z.enum(["father", "mother", "legal_guardian"]),
  email: z.email().max(254),
});

/** 충전 1건 보호자 동의 요청(`POST /api/billing/credits/guardian-consents`). 금액은 받지 않는다. */
export const creditGuardianConsentRequestSchema = guardianConsentRequestSchema.extend({
  packId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
});

export const checkoutStartSchema = z.object({
  planId: z.literal("basic_monthly"),
  agreeRecurring: z.literal(true),
  agreeTermsRefund: z.literal(true),
  shownNextBillingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isCalendarDate, { message: "존재하지 않는 날짜입니다." }),
});

export const checkoutConfirmSchema = z.object({
  checkoutId: z.string().min(1).max(64),
  authKey: z.string().min(1).max(512),
  customerKey: z.string().min(1).max(128),
});

/** 재결제(Q-O7): 24시간 안의 같은 조건 동의가 있으면 동의 값 없이 보내도 된다. 보내면 둘 다 true여야 한다. */
export const checkoutRetrySchema = z.union([
  z.object({ agreeRecurring: z.literal(true), agreeTermsRefund: z.literal(true) }),
  z.object({ agreeRecurring: z.undefined().optional(), agreeTermsRefund: z.undefined().optional() }),
]);

export const guardianDecisionSchema = z.object({
  decision: z.enum(["approve", "decline"]),
  guardianNameConfirm: z.string().min(1).max(60),
  /** 2026-12-24 D11: 본인확인이 필요한 승인이면 true가 있어야 한다(서비스가 판정). */
  guardianRelationshipConfirmed: z.literal(true).optional(),
});

/** 서버가 발급하는 보호자 본인인증 id(`gv_` + 128비트 hex). 경로에 넣기 전 모양만 본다. */
export const GUARDIAN_IDENTITY_VERIFICATION_ID_PATTERN = /^gv_[0-9a-f]{32}$/;

// ── 결제 Phase 3 ──────────────────────────────────────────────────────────

export const cardChangeConfirmSchema = z.object({
  changeId: z.string().min(1).max(64),
  authKey: z.string().min(1).max(512),
  customerKey: z.string().min(1).max(128),
});

export const paymentsQuerySchema = z.object({
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});

export const adminRefundSchema = z.object({
  orderId: z.string().regex(/^[A-Za-z0-9_-]{6,64}$/),
  amount: z.number().int().positive().optional(),
  reason: z.string().trim().min(1).max(200),
  entitlementAction: z.enum(["revoke_now", "keep_until_period_end", "none"]),
  idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/),
});

/** `POST /api/billing/cancel-immediate`(정책 2026-12 P1): 웹이 확인 화면을 열 때 만든 키. 같은 키 재요청은 같은 결과(환불 한 번). */
export const cancelImmediateSchema = z.object({
  idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/),
  /**
   * 사용자가 확인 화면에서 본 환불 예정 금액(원)·근거. 서버가 접수 시각으로 다시 계산해 근거가 바뀌었거나 금액이 회차 10분어치를 넘게
   * 줄었으면 해지하지 않고 409 `quote_changed` + 새 견적(`details.quote`)을 돌려준다. 작은 차이는 접수 시각 금액으로 확정한다.
   * 없으면(구 웹) 비교 없이 접수한다.
   */
  expectedAmount: z.number().int().min(0).max(100_000_000).optional(),
  expectedBasis: z.enum(["full_unused", "prorated"]).optional(),
});
