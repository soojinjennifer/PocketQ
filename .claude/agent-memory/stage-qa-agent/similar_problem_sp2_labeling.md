---
name: similar-problem-sp2-labeling
description: Similar Problem DB SP-2/SP-2.1 (eval set + owner labeling HTML + label-import) QA recipes, commands, pitfalls
metadata:
  type: project
---

Paths: `apps/api/src/infrastructure/similarProblem/{evaluation,cli}`; page JS/CSS in `evaluation/labelingPage/`; manual Playwright script `apps/api/scripts/qaLabelingPage.cjs`. Real data is git-ignored under `data/aihub/71859/` (normalized.jsonl, eval/draft-s1.json). All similar CLIs are tsx-only (`pnpm -F api similar:*`).

Commands (SP-2.1 QA, 2026-12-17): root typecheck/lint/test/build + `pnpm -F api db:validate-curriculum|reference:validate-features|exam:validate-features`; Playwright: `NODE_PATH=/opt/node-tools/node_modules node apps/api/scripts/qaLabelingPage.cjs <dir outside repo>` (~6s; scenario I = real CDN is NOT VERIFIED here, proxy returns 403; I-local/I-tamper route CDN to local katex@0.18.4 dist and DO prove SRI/CSP).

Byte-identity check for SP-2 reruns: draft-s1 was generated with `--seed s1 --size 100 --pool-size 30 --eval-set-version sp2-draft-s1 --exclude-flags MISSING_PROBLEM,SHORT_STEM,CHOICES_REFERENCED_BUT_ABSENT,PLACEHOLDER_IN_TEXT,UNBALANCED_LATEX,UNKNOWN_CLASS_NAME` (default exclude-flags is empty -> different output; do not mistake that for a regression). Write rerun output to `data/aihub/71859/<tmpdir>` and delete after (output boundary only allows data/aihub inside repo).

Attack technique: itemId is free-form (`z.string().min(1)`) but queryId is regex-limited and derived from itemId, so hostile itemIds can only be candidates; build hostile corpus by renaming non-query items in corpus+draft with python. Deeply nested KaTeX (2000x \frac) throws RangeError inside renderMathInElement -> whole query falls back to plain text + notice (graceful, LOW). Page import of file with huge labeler is accepted without length cap (LOW; label-import later rejects >100 chars).

Pitfall: `ls` on data/aihub/71859/qa piped to head truncates; files there are older QA artifacts, not leaks.
