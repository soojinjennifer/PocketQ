---
name: minor-payment-policy-block
description: 2026-12-20 만 19세 미만 Basic 결제 차단(minorPaymentPolicy) QA 결과, 우회 경로 점검 목록과 검증 레시피
metadata:
  type: project
---

2026-12-20 STAGE PASS(LOW만): `apps/api/src/modules/billing/minorPaymentPolicy.ts`, 코드 상수 `GUARDIAN_IDENTITY_FLOW_READY=false`.

**검증 레시피(재사용)**: prod 닫힘 증명은 api에서 `./node_modules/.bin/tsx <scratchpad>.mts`로 `createIdentityVerificationService({enabled:true,...})` + `createMinorPaymentPolicy(svc).isMinorPaymentOpen()` 직접 실행 → false. `createBillingPhase2Deps`는 `minorPayment` 생략 시 CLOSED 기본(안전 방향), 하네스(`billingPhase2Harness`)만 기본 열림. prod 호출처는 `app.ts → createDefaultBillingDeps` 하나뿐.

**우회 경로 체크리스트**: checkout start/confirm(prepareConfirm)/retry(assertEligible)/retryPastDue/preview(guardianBlocker·appleGuardianBlocker)/guardian POST/apple eligibility(check+purchaseStart 모두 evaluate 경유). 의도적 미변경: appleSync.markMinor(이미 Apple이 청구한 사후 표식), 갱신·해지취소 RPC, 카드변경. 크레딧 C1은 차감 전용이라 충전 라우트 자체가 없음.

**한계/잔여**: createDefaultBillingDeps 배선을 직접 단언하는 테스트는 없음(CLOSED 기본값 덕에 위험은 낮음). 확인 SQL의 `scope` 컬럼은 마이그레이션에 없음, ①은 provider='toss'만 봐 Apple 미성년 제외.

**Why:** 같은 패턴(하네스 기본 열림 vs 운영 기본 닫힘)이 반복될 수 있어 prod 호출처 grep + tsx 실행으로 확인.
**How to apply:** 정책/게이트류 변경 QA 시 "prod에서 어떤 생성자가 쓰이는가"를 먼저 grep.
