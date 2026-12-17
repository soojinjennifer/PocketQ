---
name: notice-1-web-mvp
description: NOTICE-1 (약관 개정 고지 팝업/배너/설정행) QA 2026-12-18 - flaky test facts, moving-target pitfall, follow-ups
metadata:
  type: project
---

NOTICE-1 web MVP (features/notice/*, app/legalNotice.integration.test.tsx, public/{terms,privacy}-v*.html). Verdict STAGE PASS 2026-12-18; re-run from scratch next time.

- `src/test/setup.ts` globally mocks `features/notice/legalNotices` (LEGAL_NOTICES=[]); tests that need the real list use `vi.unmock` + `vi.useFakeTimers({toFake:["Date"]})`. Page-level SettingsPage/MyPage tests therefore never see the real row; coverage comes from legalNotice.integration + LegalNoticeDialog.test only.
- `billingPhase2.integration.test.tsx` "processing이면 3초 간격 재확인" (`expect(dialog).toHaveFocus()` ~line 377) is a PRE-EXISTING load flake: reproduced 2/4 on base f745415 (extracted with `git archive f745415 apps/web packages ... | tar -x` + symlinked node_modules, because `git worktree add` failed with "mmap failed" on the OneDrive path). Passes alone. `MyPage.figures.test.tsx` waitFor(1000ms) also flaked once under load avg >100, never in isolation. Machine load comes from OneDrive file provider; use `--exclude` of the flaky file + isolated rerun rather than treating as regression.
- Moving target: the dev/design agent kept editing notice files + shared PanelDialog (preventScroll) for ~5 minutes after QA started. Check `find ... -newermt` right before final gate runs and rerun typecheck/lint/build after the last edit.
- Running vitest from `apps/web/public` makes the OMC hook write `.omc/state` into public/ and then dist/. Stay in apps/web, delete public/.omc and dist/.omc if created.
- Follow-up (not failure): "latest-consent users skip popup" depends on AUTH-12 (CONSENT_POLICY_VERSION still 2026-10-29, hasSignupConsent ignores version). terms-v1.2.html art.59 promises re-consent after 12/30; static v1.2/v1.1 pages are labeled draft only in HTML comments with unresolved [확인 필요] (e.g. Runyour 법인명).
