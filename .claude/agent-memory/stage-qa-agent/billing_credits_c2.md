---
name: billing-credits-c2
description: Credit top-up server C2 QA (2026-12-20) - gate counts, prod-closed proof recipe, RPC-param/mapper cross-check script idea, recurring gaps (SQL unexecuted, new HTTP adapter untested, L0/L1 table lag)
metadata:
  type: project
---

Stage C2 (branch feat/billing-credits, uncommitted, base 93558ba): `apps/api/src/modules/billing/credits/*` (checkout/admin/ops/webhook/settlement/refundRules/paymentConfig/router), `infrastructure/persistence/creditOrderRepository.ts`, `infrastructure/payments/toss/tossPaymentClient.ts` (+ `createTossRequest` extracted from tossHttpClient.ts, Basic client reuses it), migration `supabase/migrations/20270206000000_billing_credits_c2.sql`, `supabase/checks/billing_credits_c2_verify.sql`.

Gate at this stage: api 144 files/2466 tests, web 212 files/2110 tests, typecheck/lint/build green (Logo.tsx react-refresh warning is pre-existing). No flake hit this run. Still no psql/pg/supabase CLI (docker binary exists but not exercised) -> SQL read-only review again.

Recipes that worked (reuse):
- Prod-closed proof: `cd apps/api && env -u TOSS_PAYMENT_SECRET_KEY ... ./node_modules/.bin/tsx <scratch>.mts` importing `createDefaultBillingDeps` and calling `deps.credits.gate.check()` -> `{open:false,reason:"payment_keys_missing"}`; with valid test keys but no DB -> `credits_disabled`; `webhook.enabled=false`. tick has no `creditOrders` key because `creditOps` is null when paymentConfig not ok (billingDeps.ts).
- Python cross-check of repository `rpc("name",{p_*})` arg names vs `create or replace function ... (p_*)` in the migration, and mapper `row["key"]` vs `credit_order_json` keys / table columns: all matched. Cheap way to catch a PostgREST name mismatch when SQL can't run.
- tsx + stub `fetchImpl` against `createTossPaymentHttpClient` to confirm URL/method/Basic auth/Idempotency-Key/body (adapter had no unit test).

Findings pattern (not a PASS record): SQL never executed; real HTTP adapter untested by repo; `credit_orders.toss_mode` recorded but never read nor tested (L1 says it separates test orders at live switch); L0 BILL-15/17/20 AC table rows and L1 §6B.4/§6B.8/§7.1 text lag the 12/19 changelog + implementation (API_SPEC "구현과 초안의 차이" is the only up-to-date place); `.env.example` lacks new TOSS_PAYMENT_* names; refunds stuck >14 days have only an alert (with backoff), no admin close path.

**Why:** same bug-class families as C1 (doc drift, unexecuted SQL).
**How to apply:** at C3/C4/guardian-scope stages re-verify from scratch; when guardian scope migration lands, re-check `credit_orders_minor_guardian_required` constraint + always-403 minor path.
