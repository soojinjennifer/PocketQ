---
name: auth12-reconsent-gate
description: AUTH-12 재동의 게이트 QA 2026-12-18 - 판정 함수 위치, 경계 검증 레시피, 알려진 gap
metadata:
  type: project
---

AUTH-12 (packages/validation/src/signupConsent.ts `isConsentCurrent`/`requiredConsentVersion`, web `consentGateModeFor`, api `account.router.ts` accountClock 주입). Verdict 2026-12-18: PASS with LOW findings; re-run from scratch next time.

- Pre-cutover rule is NOT the PRD's literal "version >= 2026-10-29": it is "3 timestamps + readable YYYY-MM-DD version" (any version). Missing/garbage version pre-cutover => not current (web shows initial gate, API 204). All real users have a version (written since e4ea1843), so LOW.
- Boundary recipe without touching the repo: copy a .mts into apps/api (or apps/web) dir, run `apps/api/node_modules/.bin/tsx ./file.mts` (tsx is only in api node_modules; `npx tsx` fails in apps/web), delete afterwards. Verified -1ms/0/+1ms on both web `consentGateModeFor` and `validation`.
- Web gate clock = client `new Date()` at render; API clock = server. Skew near cutover => web gate may show while API returns 409 (handled by already-consented message). Enforcement is web-only by design (D14).
- `role="alert"` + `empty:hidden` (display:none when empty) on the gate error region: live-region announcement on first insert is not guaranteed on iOS VoiceOver; physical-device only.
- Guardian routes (/guardian-consent/*) are outside ProtectedRoute, so unaffected; all /billing/* and /settings are inside it and get gated.
- Late design-agent edits landed mid-QA (ConsentChecklist gap-2.5, SignupConsentGate empty:hidden); confirm with `find -newermt` that no src file changed after the final web test start.
