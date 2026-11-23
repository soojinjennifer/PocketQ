import { Router } from "express";
import type { z } from "zod";
import { authenticate } from "../../middleware/authenticate";
import { rateLimiter } from "../../middleware/rate-limiter";
import { createRequireBillingOpen } from "../../middleware/require-billing-open";
import { validateRequest } from "../../middleware/validate-request";
import type { BillingPhase2Deps } from "./billingDeps";
import { guardianConsentRequestSchema } from "./billing.schemas";
import { asyncHandler, requireGate, requireUser } from "./routeHelpers";

/** 학생 쪽 보호자 동의 API(L1 §4.5·§8). 결제가 닫혀 있으면 403 billing_unavailable. */
export function createGuardianConsentRouter(deps: BillingPhase2Deps): Router {
  const router = Router();
  const requireBillingOpen = createRequireBillingOpen(deps.availability);

  router.post(
    "/billing/guardian-consents",
    authenticate,
    rateLimiter,
    requireBillingOpen,
    validateRequest(guardianConsentRequestSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof guardianConsentRequestSchema>;
      const { created, body: response } = await deps.guardian.request(requireUser(req), requireGate(req), body);
      res.status(created ? 201 : 200).json(response);
    }),
  );

  router.get(
    "/billing/guardian-consents/current",
    authenticate,
    rateLimiter,
    requireBillingOpen,
    asyncHandler(async (req, res) => {
      res.status(200).json(await deps.guardian.current(requireUser(req)));
    }),
  );

  return router;
}
