import { z } from "zod";

/** 결제 3A Apple 요청 스키마(docs/API_SPEC.md "결제 3A"). z.object는 모르는 키를 버린다. */

export const applePurchaseStartSchema = z.object({
  productId: z.string().trim().min(1).max(200),
  shownAmount: z.number().int().min(0).max(10_000_000),
  displayPrice: z.string().trim().min(1).max(32),
  agreements: z.object({ terms: z.literal(true), autoRenew: z.literal(true), refund: z.literal(true) }),
});

export const appleTransactionSchema = z.object({
  signedTransaction: z.string().min(1).max(16 * 1024),
  source: z.enum(["purchase", "updates", "restore"]).optional(),
});

export const appleNotificationSchema = z.object({
  signedPayload: z.string().min(1).max(64 * 1024),
});

export const appleEnvironmentSchema = z.object({
  environment: z.enum(["Sandbox", "Production"]),
});
