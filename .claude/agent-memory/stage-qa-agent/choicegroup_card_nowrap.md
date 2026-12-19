---
name: choicegroup-card-nowrap-qa
description: ChoiceGroup card variant (age 2-pick) nowrap/wrap QA 2026-12-20 - baseline-copy flake technique, headless Chrome layout measuring recipe
metadata:
  type: project
---

2026-12-20 ChoiceGroup card (20/28 nowrap title, `flex flex-wrap gap-2.5` + labels `flex-1 basis-0`, selected = `border-[1.5px] border-transparent peer-checked:border-brand`): STAGE PASS. The design changed mid-QA (first an @container/@sm:flex-row row, then flex-wrap) — re-read the diff before final gates (coordinator warns via message).

- Flake proof recipe that works on this OneDrive path: `git archive HEAD | tar -x -C $SCRATCH/base`, then `ln -s` the real node_modules for root, apps/web, packages/shared-types, packages/validation. Run `npx vitest run src/app --maxWorkers=8` alternating base/change 5x under load avg 100-300: `billingPhase2.integration` "processing이면 같은 authKey로 3초 간격 재확인" failed on BASE 5/5 (pre-existing load flake, sync `toHaveFocus` right after findByRole); in isolation passes 3/3 both sides. A first full web run under load avg ~100 showed "Timeout starting forks runner" with setup 935s — rerun alone passes (212 files/2101 tests).
- Layout measuring recipe: copy `apps/web/dist/assets/global-*.css` to scratch, hand-write HTML with the component's exact class strings, Chrome headless `--dump-dom --virtual-time-budget=3000` with an inline script writing getBoundingClientRect into `<pre>`; `--screenshot` for eyeball. Wrap threshold with Mac fonts: age-14 pair fits side by side at 376px, age-19 pair ("보호자 동의 후 결제할 수 있어요" 13px) fits at 376 (180.7+185.3), stacks at <=343.
- flex-wrap + `basis-0` without `min-w-0` wraps by min-content (nowrap text) — good no-breakpoint technique; contrast with `@container` which needs inline-size containment (safe only if parent width is definite).
