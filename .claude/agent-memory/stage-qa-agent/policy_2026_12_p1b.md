---
name: policy-2026-12-p1b-qa
description: 2026-12-20 P1b QA (overseas consent withdrawal gate, S02 signup, consent_events for billing, IP/UA stop) — STAGE PASS, structure + residual risks
metadata:
  type: project
---

2026-12-20 P1b (uncommitted tree, 115 files) 결과 STAGE PASS. 게이트 수치: api vitest 137 files/2337 tests, web 210 files/2083 tests, typecheck/lint/build 통과(lint 경고 1건은 미변경 Logo.tsx 기존).

**구조(검증 완료)**
- AI 7경로 체인: `authenticate → requireOverseasConsent → requireEntitlement(PerProblem) → rateLimiter …` 전부 코드로 확인. 어댑터 쓰는 라우터는 이 7개뿐(problems.router는 어댑터 없음).
- 게이트 신뢰 방향: 가입 메타 `overseas_ai_processing`은 "decline"일 때만 차단에 쓰고 "agree"는 게이트가 무시. 서버 기록(agree)이 있으면 메타 decline도 이김.
- 철회 서비스 순서: readState(막힘 재검사, 실패 시 503 fail-closed) → consent_events 2행(키에 userId 포함) → deleteUser. userId는 토큰에서만.
- 결제 consent_events: `billingConsentEvents.ts` 레코더가 CUTOVER 전 0건·throw 안 함. retry 두 경로는 `const consentId = await repo.insertConsent`. IP/UA는 repo 레벨에서 null 리터럴만 남음(req.ip는 rate limit 키로만).
- SQL purge: subscription_consents/guardian_consents에는 트리거 없음(grep으로 확인), where not null이라 재실행 안전.

**잔여 위험(재검토용)**
- D-2 fail-open: 동의 조회 실패 시 철회자도 AI 통과(오너 기본값 확인 대기).
- 철회 막힘 판정이 `incomplete`+pending/unknown 주문(첫 결제 진행 중)과 readState~deleteUser 사이 동시 결제 시작은 못 봄(LOW, 좁은 창). toss `active`+기간 경과는 renewal이 기간 *안*에서 일어나므로(listDueRenewals) 실제 위험 아님 — 처음 의심했다가 코드로 기각.
- syncSignup 늦은 실행이 사용자의 이후 agree/withdraw를 덮을 수 있음(키 고정이라 한 번뿐, LOW). 사용자 편집 메타로 self-agree 이벤트 위조는 가능하나 본인 동의라 보안 영향 없음.
- pendingSignupConsent는 sessionStorage 탭 단위(사용자 비귀속) — 30분 TTL, `/login` 소셜은 clear, 동의 완료 계정은 ProtectedRoute effect가 clear. 이메일 로그인 경로는 clear 안 함(LOW).
- `retry_past_due` 경로의 consent_events 기록은 테스트 없음(코드만 확인).
- `persistenceOff.baseline.test`가 consent_events 호출을 비교에서 뺌(게이트가 요청마다 Supabase 1회 조회) — 의도된 좁은 필터.
- 실행 못 함: SQL(docker 없음), 실제 OAuth·iPad·반응형(jsdom만).

**기법**: 백그라운드 `( … ) &` 로 게이트를 돌리면 같은 Bash 호출의 다른 출력이 사라질 수 있음 — 백그라운드 명령은 단독 호출로.

**수정 라운드(2026-12-20, 8bfb62e 위 무커밋)** — 결과 STAGE CONDITIONAL PASS(MEDIUM 1·LOW 다수). 수치: api 138 files/2355, web 212 files/2096, typecheck·lint·build 통과.
- 확인된 안전: 환불·결제 RPC(billing_apply_refund/request_refund/recover_paid_order 등)는 user_id를 안 봄 → null 주문 OK. 모든 FK `on delete set null`(credits 일부 cascade). 운영 매퍼에서 requireStr(user_id)는 신규 카드 insert 경로 하나만 남음. 갱신은 listDueRenewals가 기간 *안*만 반환하므로 null-user active 구독은 사실상 청구 대상에 안 옴.
- 발견: `readOverseasConsentReturn`의 `RETURN_LABEL: Record<string,string>` 일반 객체 조회라 `?returnTo=constructor|__proto__|toString`이 허용 목록을 통과(외부 URL은 차단돼 열린 리디렉트는 아님, tsx로 실측). 테스트에 프로토타입 키 케이스 없음 → 같은 패턴(객체 리터럴을 허용 목록으로 쓰는 곳)은 `Object.hasOwn`/Map인지 항상 확인.
- 발견: 보호자 revoke 공개 링크는 service가 RPC를 직접 불러 findOne 필터를 거치지 않음 → 탈퇴 학생 링크가 404가 아니라 200 + consent_record_failed 알림(view·decide만 404). inMemory revoke도 deletedUsers 미반영, 테스트 없음.
- `findInflightOrder`는 `.limit(1)`이라 pending/unknown 주문이 여러 개면 다른 구독의 주문이 걸려 payment_in_progress를 놓칠 수 있음(LOW).
- login notice는 sessionStorage가 아니라 모듈 변수 + router state; LoginPage가 뜨면 clear. 사용자 간 누수 경로 없음(새로고침 시 소멸).
- `SubscriptionRequiredModal.test.tsx` 닫기 테스트 플레이크는 단독 실행 ~22회 중 1회 재현(미변경 파일, 이번 라운드와 무관).
