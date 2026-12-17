---
name: billing-credits-c1
description: Prepaid-credit C1 server stage QA (2026-12-17) - env limits, bug classes found in plpgsql/RLS review, doc-vs-code drift pattern
metadata:
  type: project
---

Stage C1 (branch feat/billing-credits, uncommitted): migration `supabase/migrations/20270126000000_billing_credits.sql`, `apps/api/src/modules/billing/credits/*`, `apps/api/src/infrastructure/persistence/creditRepository.ts`, fake store `apps/api/src/test-support/fakeCreditRepository.ts`.

Environment facts: no local Postgres/psql/pglite/docker/pglast/sqlglot on this machine, so any new plpgsql migration can only be reviewed by reading, never executed. Say "SQL unverified by execution" explicitly. Gates: api `pnpm test` = 121 files/2031 tests, web (run separately with `VITE_SUPABASE_URL=http://localhost:54321 VITE_SUPABASE_ANON_KEY=placeholder pnpm test`) = 185 files/1860 tests, typecheck/lint/build green.

Bug classes worth rechecking in any future plpgsql/RLS stage:
- Hidden FK key-share lock: an RPC that locks only a child row (`select ... for update` on credit_charges) then INSERTs a row with an FK to a parent (credit_accounts) needs `FOR KEY SHARE` on the parent, which conflicts with another RPC's `FOR UPDATE` on that parent. Combined with a second RPC that locks parent then child -> deadlock (credit_commit vs credit_release/sweep). Fake in-memory stores cannot catch this.
- User-writable column feeding a billing decision: `problems_insert_own` RLS lets an authenticated user INSERT own rows via PostgREST with any column value, so `problems.source_problem_id` (read by reopen to inherit a charge key) is attacker-controlled -> free solves. Always check existing RLS insert/update policies when a new column on a user-owned table is later trusted by server billing logic.
- Spec says "append-only ledger enforced by DB trigger" but migration had no trigger - check doc claims of triggers/constraints against actual SQL.
- L1 section 7 table/column names and pack ids drifted from the migration (credit_10k vs credit_10000, paid_balance vs lots, etc.) because docs were written in parallel by another agent - diff doc names against SQL every credit stage.
- RPC called on every tick with no schema guard: `credit_sweep_holds` missing before SQL applied raises `job_failed` alert each tick; "API first is safe" claims need this nuance.

**Why:** found during C1 QA; each is a pattern, not a one-off.
**How to apply:** at C2 (Toss charge, `credit_grant` caller) and later, re-verify from scratch; do not treat this as a PASS record.

## 2026-12-18 re-check (verdict: PASS w/ doc-drift + owner-run items)
- Prior HIGH-1/2, MEDIUM-1/3, (h) precall rule, LOW-1 all re-verified by reading SQL/TS (trigger uses `current_user in ('anon','authenticated')`, API client is service_role; ledger trigger allows only user_id->null UPDATE; commit/release lock account->charge). Throwaway-branch functional test results were reported by the coordinator, not re-run by me.
- Gate counts then: api 122 files/2052 tests; web 191 files/1906 tests; typecheck/lint/build green.
- Recurring pattern: owner decisions (Q34 TTL 30min, Q35 payment_failed first) landed in code before docs; L1 Q34/Q35 rows + "10분" wording (L1:654, L0 BILL-17 AC) still said "결정 필요" / contradicted code. Re-grep Q-ids and "10분" every credit stage.
- Residual LOW: `credit_sweep_holds` loops `credit_release` in ONE transaction, so one poison hold (corrupt lot_allocations) rolls back the whole sweep every tick. creditMigration.sql.test.ts is string-matching only.
