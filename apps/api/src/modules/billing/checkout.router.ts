import { Router } from "express";
import type { CheckoutPreviewResponse } from "shared-types";
import type { z } from "zod";
import { authenticate } from "../../middleware/authenticate";
import { rateLimiter } from "../../middleware/rate-limiter";
import { createRequireBillingOpen } from "../../middleware/require-billing-open";
import { validateRequest } from "../../middleware/validate-request";
import { requestMeta } from "./billingContext";
import type { BillingPhase2Deps } from "./billingDeps";
import { ageDeclarationSchema, checkoutConfirmSchema, checkoutRetrySchema, checkoutStartSchema } from "./billing.schemas";
import { asyncHandler, requireGate, requireUser } from "./routeHelpers";

/**
 * 구독 신청·첫 결제 API(결제 Phase 2, L1 §8, docs/API_SPEC.md). requireEntitlement는 붙이지 않는다(만료 사용자가 결제해야 하므로).
 * 체인: authenticate → rateLimiter → requireBillingOpen → validate → handler.
 * checkout-preview만 예외로 닫혀 있어도 200 `{ available: false }`를 준다(웹이 CTA를 숨기는 데 쓴다).
 */
export function createCheckoutRouter(deps: BillingPhase2Deps): Router {
  const router = Router();
  const requireBillingOpen = createRequireBillingOpen(deps.availability);

  router.get(
    "/billing/checkout-preview",
    authenticate,
    rateLimiter,
    asyncHandler(async (req, res) => {
      const user = requireUser(req);
      const gate = await deps.availability.check();
      const body: CheckoutPreviewResponse = gate.open ? await deps.checkout.preview(user, gate) : { available: false };
      res.status(200).json(body);
    }),
  );

  router.post(
    "/billing/age-declaration",
    authenticate,
    rateLimiter,
    requireBillingOpen,
    validateRequest(ageDeclarationSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof ageDeclarationSchema>;
      res.status(200).json(await deps.ageDeclaration.declare(requireUser(req), body.declaration));
    }),
  );

  router.post(
    "/billing/checkout/start",
    authenticate,
    rateLimiter,
    requireBillingOpen,
    validateRequest(checkoutStartSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof checkoutStartSchema>;
      const result = await deps.checkout.start(
        requireUser(req),
        requireGate(req),
        { planId: body.planId, shownNextBillingDate: body.shownNextBillingDate },
        requestMeta(req),
      );
      res.status(200).json(result);
    }),
  );

  router.post(
    "/billing/checkout/confirm",
    authenticate,
    rateLimiter,
    requireBillingOpen,
    validateRequest(checkoutConfirmSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof checkoutConfirmSchema>;
      res.status(200).json(await deps.checkout.confirm(requireUser(req), requireGate(req), body));
    }),
  );

  router.post(
    "/billing/retry",
    authenticate,
    rateLimiter,
    requireBillingOpen,
    validateRequest(checkoutRetrySchema),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof checkoutRetrySchema>;
      const agreed = body.agreeRecurring === true && body.agreeTermsRefund === true;
      res.status(200).json(await deps.checkout.retry(requireUser(req), requireGate(req), requestMeta(req), agreed));
    }),
  );

  return router;
}
