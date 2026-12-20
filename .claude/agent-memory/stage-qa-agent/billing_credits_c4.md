---
name: billing-credits-c4
description: Credit top-up web C4 QA (2026-12-20, base 426930e) - gate counts, returnTo allow-list tsx probe recipe, residual gaps (stubbed Toss SDK, no real device, settings DOM-equality baseline is not HEAD)
metadata:
  type: project
---

Stage C4 (uncommitted, branch feat/billing-credits): `features/billing/credits/*`, `shared/api/billingCredits.ts`, `pages/billing/Credit*`, `app/routes.tsx` 3 routes (only 12B behind `CreditsOpenGate`), `app/billingCredits.integration.test.tsx` (real `createMemoryRouter(routeConfig)` + `AuthProvider`, stubs only API modules + tossSdk), server `balance.problems`.

Gate at this stage: api 146 files/2523 tests, web 224 files/2192 tests, typecheck/lint/build green (only the pre-existing Logo.tsx react-refresh warning). No flake hit.

Recipes that worked:
- Allow-list probe: scratch `.mts` outside repo importing `creditChargeReturn.ts` by absolute path, run with `apps/api/node_modules/.bin/tsx`; fed `__proto__`, `constructor`, `//evil.com`, query/hash variants - all rejected. Only direct-index helpers (`creditReturnBack`, `creditReturnButtonLabel`) mis-handle `"constructor"` but callers always pass resolved values (unreachable).
- Existing-test-unmodified check: `git diff --name-only | grep -E 'test|spec'` (only the api routes test changed, for the intended `problems` field).

Gaps to re-check next time (not PASS records): real Toss SDK `requestPayment` + iPad redirect never run (stubbed); E2E ⑤ "settings DOM equal" compares off-state vs a 404-error baseline, not vs HEAD (equality holds by construction since `CreditSettingsRow` returns null); docs/COMPONENT_MAP.md `TitledPage` row already had 8 cols at HEAD (pipes in union type) and C4 edit made it 9 vs 5-col header - recurring doc-table pipe bug class.

**Why:** same bug-class families as C1/C2 (doc drift, stub-only verification).
**How to apply:** at the 12A/12D stage (Figma pending) re-verify entry points (402 modal, aiErrorKind `credits_exhausted`) from scratch; check COMPONENT_MAP table column counts with awk -F'|' when a stage edits long rows.
