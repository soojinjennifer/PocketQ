# L1 PRD: 수풀잉(PocketQ) 가입 연령·가입 동의·재동의·만 14세 미만 법정대리인 동의 가입 (AUTH)

| 항목 | 내용 |
|---|---|
| PRD 레벨 | **Level 1** (하위 PRD) |
| 상위 PRD | [`docs/PRD_WHYMATH.md`](../PRD_WHYMATH.md) §4.1 회원가입 및 로그인 (AUTH) |
| 요구사항 ID | `AUTH-11` ~ `AUTH-13` (L0 §4.1에 정의, 이 문서는 상세 명세). AUTH-4의 만 14세 미만 수집 예외도 여기서 상세화한다 |
| 상태 | 오너 승인(2026-12-17) — 근거 `.omc/plans/under14_reconsent_plan.md`(plan-agent), 결정 D1~D19 기본안 승인(§10). 코드 대조(plan-agent)는 각 단계 착수 때 한다 |
| 문서 버전 | v1.0 (2026-12-17, 신설) — 가입 연령 2택, 동의 게이트 상태 전이, 재동의 버전 규칙(AUTH-12, 12/30), 만 14세 미만 보호자 동의 가입(AUTH-13, 목표 1/15), 데이터·API·화면·메일·일정·법률 확인 |
| 작성일 | 2026-12-17 |
| 대상 | plan-agent → design-agent → development-agent → stage-qa-agent |
| 기준 시간대 | 한국 표준시(KST, UTC+9). DB에는 `timestamptz`(UTC)로 저장하고, 시행 시각·기한 계산과 화면 표시는 KST로 한다 |
| 관련 문서 | 가입 동의 게이트 현재 설계·검수: [`docs/SIGNUP_CONSENT_DESIGN.md`](../SIGNUP_CONSENT_DESIGN.md). 결제 보호자 동의 흐름: [`L1_BILLING.md`](L1_BILLING.md) §4.5·§6B.8. 약관·방침 초안: `.omc/plans/terms_v1_2_draft.md`, `.omc/plans/privacy_v1_1_draft.md` |

> 계층 규칙은 [`docs/prd/README.md`](README.md)를 따른다. 이 문서는 L0의 결정을 바꾸지 않는다. L0와 충돌하면 L0가 이기고, 충돌 내용은 §10 미결정 사항에 올린다. 기존 게이트 화면·체크리스트·미성년자 팝업의 레이아웃과 토큰은 `docs/SIGNUP_CONSENT_DESIGN.md`가 기준이며 여기서 다시 쓰지 않는다. 보호자 링크·토큰·메일·철회 인프라는 L1_BILLING §4.5를 재사용하고 차이만 적는다.

### 0. 요구사항 ID ↔ 상세 섹션

| ID | 요구사항 (L0 §4.1 요약) | 상세 섹션 |
|---|---|---|
| AUTH-4 (예외) | 만 14세 미만 연령 구분·보호자 이름·관계·이메일·가입 동의 기록 수집(처리방침 v1.1 시행 뒤) | §5, §9 |
| AUTH-11 | 가입 연령 2택(기본 없음)과 약관·방침 필수 동의, 1/15 전 만 14세 미만 "준비 중" | §2, §3, §7 |
| AUTH-12 | 기존 회원 재동의(12/30 00:00 KST, 시각 기반 필요 버전, 거부 시 삭제·로그아웃) | §3, §4.1, §4.2, §6, §7 |
| AUTH-13 | 만 14세 미만 법정대리인 동의 가입(이메일 링크, 승인 전 서버 403, 5일 미승인 삭제, 철회 시 삭제) | §3, §4.3~§4.6, §5, §6, §7, §8 |
| 관련: BILL-11 | 만 14세 미만 가입자는 결제 때 자동 `minor_under_19`, 가입·결제 보호자 동의 분리, 보호자 이메일 미리 채움 | §4.4, L1_BILLING §4.5 |
| 관련: BILL-12, NOTICE-1 | 재동의는 시행 시각에 열림, 최신 버전 동의자는 고지 팝업 숨김(배너는 1/29까지) | §4.1, §4.2 |

---

## 1. 배경과 범위

### 1.1 배경
- 2026-10-26부터 가입할 때 "(필수) 만 14세 이상입니다"와 약관·방침 동의를 받았다(AUTH-11 v1). 만 14세 미만은 가입할 수 없고, 미만이라고 답하면 계정을 지울 수 있었다.
- 대상 학년은 중학교 1학년부터다. 중학교 1학년은 생일 전까지 만 12~13세이므로, "만 14세 이상만"으로는 주 대상의 일부가 가입할 수 없다. 오너는 만 14세 미만도 법정대리인 동의를 받아 가입하게 하기로 했다(2026-12-17).
- 약관 v1.2·처리방침 v1.1이 2026-12-30에 시행된다. 오너는 공지 계획의 DN-10("재동의 없음")을 바꿔 기존 회원에게 시행 시각에 재동의를 받기로 했다(2026-12-17).

### 1.2 목표
- G1. 12/30 00:00 KST부터 개정 약관·방침에 동의하지 않은 기존 회원은 서비스를 쓰기 전에 다시 동의하거나 떠난다(AUTH-12).
- G2. 만 14세 미만은 보호자가 동의한 경우에만 서비스를 쓴다. 승인 전에는 서버가 AI·문제 생성을 막는다(AUTH-13).
- G3. 승인되지 않은 만 14세 미만 계정과 보호자 정보는 5일 안에 지운다.
- G4. 약관·방침 문안은 12/23 고지에 넣고, 기능은 1/15에 연다. 그 사이에도 문안이 사실과 어긋나지 않는다("법정대리인 동의를 받은 경우에만 가입할 수 있다").

### 1.3 이번 범위에서 하지 않는 것
- 휴대폰 본인인증·문자 통지 같은 다른 확인 방법(법률 확인 결과 이메일 링크가 부족할 때만 추가, D2).
- 가입 보호자 동의와 결제 보호자 동의를 한 화면에서 함께 받는 통합 화면(2차, D6).
- 재동의 여부의 서버 API 강제(MVP는 웹 게이트, D14). 만 14세 미만 승인 대기만 서버가 막는다.
- 학생이 직접 연령 구분을 "미만 → 이상"으로 바꾸는 기능(관리자 처리, D12).
- 학생 정보 자동 생일 계산(생년월일은 받지 않는다. 연령 구분만 받는다).

---

## 2. 가입 연령 구분 (age band)

| 값 | 화면 선택지 | 의미 |
|---|---|---|
| `14_plus` | "만 14세 이상이에요" | 본인 동의로 가입. 결제할 때 만 19세 이상/미만을 따로 묻는다(L1_BILLING §4.5 1단계) |
| `under_14` | "만 14세 미만이에요" | 법정대리인 동의가 있어야 이용(AUTH-13). 결제 때 연령을 다시 묻지 않고 `minor_under_19`로 본다(§4.4) |

- **묻는 곳:** 신규 이메일 가입(`/register` 폼), 소셜·기존 무동의 사용자의 가입 동의 게이트, 재동의 게이트(AUTH-12, 다시 묻는다 — D11).
- **기본 선택 없음.** 둘 중 하나를 고르기 전에는 가입·시작 버튼이 비활성이다. 두 선택지는 같은 모양의 라디오(2택)로 보여주고, 어느 쪽도 강조하지 않는다.
- **저장:** `14_plus`는 지금처럼 `user_metadata.age14_confirmed_at`에 시각을 남기고, 1/15부터 `profiles.signup_age_band`에도 쓴다. `under_14`는 처리방침 v1.1 시행(12/30) 뒤, AUTH-13 오픈(1/15) 뒤에만 `profiles.signup_age_band`에 쓴다(서버만 쓸 수 있다, §5.1).
- **바꾸기(D12):** `under_14` → `14_plus`는 학생이 직접 바꿀 수 없다. 만 14세가 지났다는 문의를 받으면 관리자가 확인해 바꾼다(MVP는 `docs/DEPLOYMENT.md` 런북 SQL, API 없음). `14_plus` → `under_14`는 사실을 알게 되면 관리자가 바꾸고 AUTH-13 대기 상태로 보낸다(또는 계정 삭제 — 약관 제4조 제2항).
- 1/15 전에 만 14세 미만을 고르면 값을 저장하지 않고 "보호자 동의 가입 준비 중" 안내만 보여준다(§3, §7 AUTH-G1).

---

## 3. 동의 게이트 상태와 전이

보호 화면(`/grade-setup`, `/solve`, `/mypage`, `/camera`, `/camera/preview`, 설정·결제 화면 등 AUTH-6 대상)에 들어갈 때 웹이 아래 순서로 상태를 정한다. 판정 함수는 순수 함수(`deriveConsentGateState(user, profileStatus, now, flags)`)로 두고 단위 테스트한다. 만 14세 미만 상태는 서버 `profiles`(§5.1)가 기준이고, 웹은 `GET /api/account/signup-status`(§6)로 받는다.

| 순서 | 상태 | 조건 | 게이트 화면 | 서버 |
|---|---|---|---|---|
| 1 | `under14_expired` | `signup_guardian_status`가 `expired`·`revoked`이거나, `pending`·`declined`인데 기한(`signup_guardian_deadline_at`)이 지남 | "보호자 동의를 받지 못해 계정이 삭제돼요"(삭제 예정 안내, 로그아웃만) | AI·문제 생성 403. 정기 작업이 삭제(§4.6) |
| 2 | `under14_rejected` | `declined`, 기한 전 | "보호자가 동의하지 않았어요" + 다시 요청하기(정보 수정)·삭제하고 나가기·로그아웃 | 403 |
| 3 | `under14_pending` | `pending`, 기한 전 | 보호자 동의 대기(AUTH-G4): 보낸 곳·기한·다시 보내기·정보 수정·삭제하고 나가기·로그아웃 | 403 |
| 4 | `initial` | 동의 기록 없음(`user_metadata`·`signup_consents` 모두) | 가입 동의 게이트(AUTH-G1): 연령 2택 + 약관·방침 2항목 | 재동의·최초 동의는 서버 강제 없음(D14) |
| 5 | `reconsent` | 동의 기록은 있으나 `isConsentCurrent(version, now)`가 거짓 | 재동의 게이트(AUTH-G2): 연령 2택 + 약관·방침 2항목 + 비교 링크 + 탈퇴하기·로그아웃 | 강제 없음(D14) |
| 6 | `approved` | 최신 버전 동의(만 14세 이상), 또는 `under_14`이고 `signup_guardian_status = 'approved'`이며 학생 확인 기록이 최신 버전 | 게이트 없음, 원래 화면 | 통과 |

- 상태 1~3은 1/15 AUTH-13 오픈 뒤에만 생긴다. 그 전에는 `under_14` 값을 저장하지 않으므로 4~6만 있다.
- `initial`·`reconsent`에서 만 14세 미만을 고르면: 1/15 전에는 "보호자 동의 가입 준비 중" 팝업(삭제하고 나가기 / 취소), 1/15 뒤에는 보호자 정보 입력(AUTH-G3)으로 간다.
- 게이트는 경로를 바꾸지 않고 같은 경로에서 보여준다(기존 `SignupConsentGate` 방식). `approved`가 되면 원래 화면이 이어진다.

**전이**

| 사건 | 전 | 후 | 처리 |
|---|---|---|---|
| 만 14세 이상 + 두 항목 동의 | `initial`·`reconsent` | `approved` | `user_metadata`에 동의 시각·버전, 이력 배열에 추가(§4.1). 1/15부터 `signup_consents`에도 기록 |
| 만 14세 미만 + 보호자 정보 제출(1/15 뒤) | `initial`·`reconsent` | `under14_pending` | `profiles` 열·`guardian_consents(scope='signup', pending)` 생성, 요청 메일 발송, 기한 = 최초 요청 + 5일 |
| 다시 보내기·정보 수정 | `under14_pending`·`under14_rejected` | `under14_pending` | 이전 토큰 폐기, 새 토큰 발송. **기한은 늘지 않는다**(최초 요청 기준, D5) |
| 보호자 동의 | `under14_pending` | `approved` | 결과·시각·보여준 안내 버전 저장(IP·UA는 저장하지 않음, 2026-12-20 오너 결정), `profiles.age_declaration = 'minor_under_19'`, 완료 메일(철회 링크) |
| 보호자 거절 | `under14_pending` | `under14_rejected` | 거절 메일. 보호자 정보는 기한에 함께 삭제 |
| 기한 지남(미승인) | `under14_pending`·`under14_rejected` | `under14_expired` → 삭제 | 정기 작업이 계정·학습 기록·보호자 정보 삭제(§4.6) |
| 보호자 철회 | `approved`(만 14세 미만) | `under14_expired`(`revoked`) → 삭제 | 즉시 AI·문제 생성 403, 정기 작업이 계정 삭제. 진행 중 결제는 §10 Q-A3 |
| 삭제하고 나가기·탈퇴하기 | `initial`·`reconsent`·`under14_*` | (계정 없음) | `DELETE /api/account/unconsented`, `/login` 이동 |
| 로그아웃 | `reconsent`·`under14_*` | 다음 로그인 때 같은 상태 | 기록 변경 없음 |

---

## 4. 상세 흐름

### 4.1 재동의 버전 규칙 (AUTH-12)

- **필요 버전은 시각으로 정한다(D9).** `packages/validation`에 웹·서버 공용 함수를 둔다.

| 함수 | 규칙 |
|---|---|
| `requiredConsentVersion(now)` | `now < 2026-12-30T00:00:00+09:00` → `"2026-10-29"`, 그 이후 → `"2026-12-30"` |
| `isConsentCurrent(userVersion, now)` | `userVersion`이 `requiredConsentVersion(now)`보다 이전이 아니면 참. 버전은 `YYYY-MM-DD` 문자열 비교 |

- **`CONSENT_POLICY_VERSION`**(`apps/web/src/features/auth/signupConsent.ts`, 지금 `"2026-10-29"`)을 **12/22 배포에서 `"2026-12-30"`으로 올린다.** 12/22 뒤 가입자는 개정 약관·방침(게시 중인 v1.2·v1.1)에 동의한 것으로 기록되고, 12/30에 재동의 게이트를 보지 않는다.
- 12/22~12/29 가입자가 버전 `2026-12-30`에 동의해도 그 기간에 실제로 적용되는 약관은 v1.1이다(약관 v1.2 맨 위 "시행 예정" 안내). 게이트 화면의 "보기" 링크는 `/terms-v1.2.html`·`/privacy-v1.1.html`을 연다(`shared/lib/legal/legalRevision.ts`).
- 서버의 `hasSignupConsentMetadata`(`DELETE /api/account/unconsented` 판정)에 버전 비교를 더한다: 동의 기록이 없거나 **구버전이면** 자가 삭제를 허용하고, 최신 버전이면 409로 거부한다.
- **기록(D8):** 12/30 단계에서는 `user_metadata`에 이력 배열 `consent_history: [{ version, agreed_at, age_band, source }]`(`source`: `register` / `gate` / `reconsent`)를 두고 동의할 때마다 하나 더한다. 기존 필드(`age14_confirmed_at`, `terms_agreed_at`, `privacy_agreed_at`, `consent_policy_version`)는 최신 동의로 갱신한다. 이력이 없는 기존 사용자는 처음 재동의할 때 기존 필드 값을 첫 항목으로 옮긴 뒤 새 항목을 더한다. 1/15부터 서버 `signup_consents`(§5.3)에 기록하고, 오픈 때 `user_metadata` 이력을 한 번 옮긴다(`user_metadata`는 사용자가 고칠 수 있어 증빙으로 약하다 — §9).
- **고지 팝업과의 관계(NOTICE-1, D16):** 최신 버전 동의자(12/22 뒤 가입자, 재동의 완료자)에게는 고지 팝업을 띄우지 않는다. 마이페이지 배너는 버전과 관계없이 2027-01-29까지 둔다. 판정은 `user_metadata.consent_policy_version`만 읽는다(API·DB 변경 없음).
- 재동의는 결제·크레딧 상태를 바꾸지 않는다. 다만 재동의 전에는 게이트가 보호 화면(결제 화면 포함)을 가리므로 웹에서 결제를 시작할 수 없다.

### 4.2 재동의 게이트 (AUTH-12, Figma AUTH-G2)

- 제목·설명: 약관·방침이 2026년 12월 30일에 바뀌었고, 계속 쓰려면 다시 동의해야 한다는 안내. "바뀐 내용 비교" 링크 2개(`/terms-v1.2-changes.html`, `/privacy-v1.1-changes.html`, 새 탭).
- ~~재동의 게이트~~ 2026-12-19 폐지(일괄 재동의 없음, L0 AUTH-12). 개정본(2026-12-30~) 가입 입력: 연령 2택(§2) + "(필수) 이용약관(v1.2)", "(필수) 개인정보 수집·이용", "(필수) 국외 이전 — 저장", "(선택) 국외 이전 — AI 처리"(처리방침 전체 동의 체크박스 없음, L0 AUTH-11). 레이아웃·체크리스트·토큰은 `SignupConsentGate`(`mode="reconsent"`)를 재사용한다(`docs/SIGNUP_CONSENT_DESIGN.md` §2·§3).
- 거부 경로: "탈퇴하기"(확인 팝업 → 계정·학습 기록 삭제 → `/login`)와 "로그아웃". 유료 이용권이 있는 회원의 탈퇴 안내는 약관 v1.2 제11조 제2항 문구를 확인 팝업에 보여준다(웹 Basic은 이후 결제 없음, Apple은 App Store 해지 필요, 크레딧 잔액 소멸).
- 만 14세 미만 선택: 1/15 전 "보호자 동의 가입 준비 중" 팝업(삭제하고 나가기 / 취소), 1/15 뒤 AUTH-G3.

### 4.3 만 14세 미만 가입 흐름 (AUTH-13, 목표 1/15)

| 단계 | 학생 화면 | 보호자 화면 | 서버 |
|---|---|---|---|
| 1. 연령 선택 | 가입 게이트(또는 `/register`)에서 "만 14세 미만이에요" + 약관·방침 확인 | — | 오픈 스위치·처리방침 시행 확인. 닫혀 있으면 "준비 중" |
| 2. 보호자 정보 입력 (AUTH-G3) | 보호자 이름, 관계(부·모·그 밖의 법정대리인), 보호자 이메일. "보호자에게 동의를 받아야 쓸 수 있어요"처럼 쉬운 말로 안내하고, 수집 항목·목적·5일 안 미승인 시 삭제를 함께 보여준다 | — | `profiles` 열 갱신, `guardian_consents(scope='signup', pending)` 생성, 1회용 토큰(128비트 이상, 해시만 저장), 요청 메일 발송. 기한 = 최초 요청 + 5일 |
| 3. 대기 (AUTH-G4) | "보호자 동의를 기다리고 있어요" + 보낸 곳(마스킹)·기한·다시 보내기·정보 수정·삭제하고 나가기·로그아웃 | — | 다시 보내기 쿨다운은 결제 보호자 동의와 같은 값 |
| 4. 보호자 동의 (BILL-6A 가입 변형) | — | 링크를 열면: 서비스명, 학생 닉네임과 마스킹 이메일, 수집 항목·목적·보관 기간, 처리 위탁·국외 이전(Runyour·OpenAI·Supabase·Render, D19), 법정대리인의 권리(열람·정정·삭제·철회), 철회하면 이용이 멈추고 계정이 삭제된다는 점. 보호자 이름 확인 후 "동의합니다" / "동의하지 않습니다" | 결과·시각·보여준 안내 버전 저장(IP·UA는 저장하지 않음, 2026-12-20 오너 결정), 토큰 폐기. 승인 시 `profiles.signup_guardian_status = 'approved'`, `age_declaration = 'minor_under_19'` |
| 5. 이용 시작 | 게이트가 풀리고 `/grade-setup`(학년 미설정) 또는 원래 화면 | 완료 화면(BILL-6B 가입 변형), 완료 메일(철회 링크) | 403 해제 |

**규칙**
- 학생당 `scope='signup'`인 `pending`은 1건이다. 정보를 고치거나 다시 보내면 이전 토큰을 폐기한다.
- 토큰 유효 기간은 기한(최초 요청 + 5일)과 같다. 결제 보호자 동의의 7일과 다르다.
- 가입 보호자 동의는 결제 열림 여부(`checkout_opens_at`·긴급 닫기)와 관계없이 열린다(L1_BILLING §4.5 예외). 대신 AUTH-13 오픈 스위치(§5.4)와 처리방침 v1.1 시행 시각을 확인한다.
- 보호자 이메일은 동의 요청·기록·완료·거절·철회 안내에만 쓴다. 결제 보호자 동의 입력 칸 미리 채우기(§4.4)는 같은 보호자에게 결제 동의를 요청하는 용도라 이 범위 안으로 본다(법률 확인 §9-4).
- 보호자 링크·화면은 로그인 없이 열고, URL에 보호자·학생 개인정보를 넣지 않는다(L1_BILLING §4.5와 같음).

### 4.4 결제와의 관계 (BILL-11)

- 만 14세 미만 가입자(`signup_age_band = 'under_14'`, 승인됨)는 결제·충전을 시작할 때 연령 질문(`AgeDeclarationDialog`)을 건너뛰고 `minor_under_19`로 저장한다.
- 가입 보호자 동의(`scope='signup'`)는 결제 동의를 대신하지 않는다. 결제(`subscription`)·충전(`credit_packs`) 보호자 동의를 L1_BILLING §4.5·§6B.8대로 따로 받는다(D6). 가입 동의만 있으면 결제·충전 API는 `403 guardian_consent_required`다.
- 결제 보호자 정보 입력(BILL-5A) 칸에는 가입 보호자의 이름·관계·이메일을 미리 채운다. 학생이 고칠 수 있다.

### 4.5 서버 강제 (AUTH-13)

- `profiles.signup_age_band = 'under_14'`이고 `signup_guardian_status`가 `approved`가 아니면, AI·문제 생성 경로(인식·줄 인식, 문제 생성, 풀이, 진단, 이어풀기, 후속 질문, 추천 질문, 풀이 작업 — `require-entitlement`를 거는 모든 라우터)는 `403 guardian_consent_required`(`details.scope = "signup"`, `details.status`)를 돌려준다. 이 검사는 이용 권한 판정(402)보다 먼저 한다.
- 결제·충전 시작 API도 같은 조건이면 403이다.
- 허용: `GET /api/account/signup-status`, 가입 보호자 동의 요청·재발송·수정, `DELETE /api/account/unconsented`, 보호자 공개 라우트(토큰). 학습 기록이 없으므로 조회 API는 빈 결과다.
- 재동의(AUTH-12)는 서버가 강제하지 않는다(D14). 웹 게이트를 우회한 API 직접 호출은 12/30 단계에서 막지 않는다(위험으로 기록, §10 Q-A1).

### 4.6 5일 만료·삭제 작업

- 정기 작업을 기존 Render Cron(10분 간격, L1_BILLING Q14)에 더한다. 기한(`signup_guardian_deadline_at`)이 지났는데 `approved`가 아닌 계정, `revoked`인 계정을 찾아 삭제한다.
- 삭제 범위: 계정(`auth.users`)과 학습 기록(기존 FK cascade), `scope='signup'`인 미승인 `guardian_consents` 행 전체(보호자 이름·이메일 포함). 승인 뒤 철회한 가입 동의 기록의 보관 여부·기간은 법률 확인(D13)으로 정하고, 정해지기 전에는 개인정보 열(이름·연락처)을 비운 행만 남긴다.
- 결제 기록이 있는 계정은 결제 테이블의 `on delete set null`·분리 보관 규칙(L1_BILLING §7.1)을 그대로 따른다.
- 멱등: 같은 작업을 두 번 돌려도 결과가 같다. 작업은 삭제 건수와 실패를 운영 로그에 남긴다.
- 삭제 전 안내 메일은 보내지 않는다(메일 3종만, §7.2). 대기 화면에 기한을 늘 보여준다.

---

## 5. 데이터 모델

### 5.1 `profiles` 열 추가 (1/15, 서버만 쓴다)

| 컬럼 | 타입 | 설명 |
|---|---|---|
| signup_age_band | text null | `14_plus` / `under_14`. 1/15 전 가입자는 null(= `user_metadata.age14_confirmed_at`로 판단) |
| signup_guardian_status | text null | `pending` / `approved` / `declined` / `expired` / `revoked`. `under_14`일 때만 값이 있다 |
| signup_guardian_requested_at | timestamptz null | 최초 요청 시각(재발송·수정으로 바뀌지 않음) |
| signup_guardian_deadline_at | timestamptz null | 최초 요청 + 5일 |
| signup_guardian_consent_id | uuid null | 현재 `guardian_consents`(`scope='signup'`) 행 |

- 본인 SELECT는 지금처럼 허용하고, 위 열의 UPDATE는 `authenticated`에 막는다(열 권한 또는 트리거). 서버 판정(§4.5)은 이 열만 본다. 열 이름은 구현 계획 때 확정한다.
- 기존 `profiles.age_declaration`(결제 연령 신고)은 그대로 둔다. 만 14세 미만 승인 때 서버가 `minor_under_19`로 쓴다.

### 5.2 `guardian_consents.scope` (결제 C2 마이그레이션과 통합, D7)

- `scope text not null default 'subscription'`, 값 `subscription` / `credit_packs` / `signup`. 결제 쪽 `credit_packs` 추가(L1_BILLING §7.1, C2 예정)와 **같은 마이그레이션**에서 만든다.
- 부분 고유 인덱스(학생당 `pending` 1건)를 `(user_id, scope)` 기준으로 바꾼다. 가입 대기와 결제 대기가 겹칠 수 있다.
- `signup` 행은 결제 조건 열(`shown_plan_id`·`shown_amount`·`shown_interval`·`shown_max_amount`)이 null이고, `terms_version`에 보호자에게 보여준 약관·방침 버전(`2026-12-30` 등)을 넣는다. `token_expires_at`은 기한(§4.3)과 같다.
- 테이블은 지금처럼 서버 전용이다(RLS 정책 없음).

### 5.3 `signup_consents` (1/15 신설, 서버 전용)

| 컬럼 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | |
| user_id | uuid FK | 삭제 시 처리(cascade / set null)는 D13 법률 확인 결과로 정한다 |
| consent_version | text | `2026-10-29`, `2026-12-30` … |
| age_band | text | `14_plus` / `under_14` |
| source | text | `register` / `gate` / `reconsent` / `migrated`(`user_metadata` 이력 이전분) |
| agreed_at | timestamptz | |
| guardian_consent_id | uuid null | `under_14`면 승인된 `scope='signup'` 행 |
| ip / user_agent | text null | 서버 기록분만. `migrated`는 null |

- 1/15 오픈 때 모든 사용자의 `user_metadata` 이력(`consent_history`, 없으면 기존 필드)을 `source='migrated'`로 한 번 옮긴다.

### 5.4 설정

- AUTH-13 오픈 스위치: `billing_settings`와 같은 전역 설정 행에 `under14_signup_opens_at timestamptz null`(null이면 닫힘)을 둔다. 웹은 `signup-status` 응답의 `under14SignupOpen`으로 "준비 중" 여부를 정한다. 처리방침 v1.1 시행 시각(2026-12-30 00:00 KST) 전에는 값과 관계없이 닫힌다. 이름은 구현 계획 때 확정한다.

---

## 6. API

| 메서드·경로 | 단계 | 설명 | 인증 |
|---|---|---|---|
| `GET /api/account/signup-status` | 1/15 | `ageBand`, `requiredVersion`, `consentVersion`, `consentCurrent`, `under14SignupOpen`, `guardian`(`status`, `deadlineAt`, 마스킹 이메일, 관계) | 사용자 |
| `POST /api/account/signup-consent` | 1/15 | 서버에 가입·재동의 기록(`signup_consents`). 만 14세 미만은 학생 확인 기록만 남기고 상태는 보호자 승인으로 바뀐다 | 사용자 |
| `POST /api/account/signup-guardian-consent` | 1/15 | 보호자 정보 저장·요청 발송·재발송·수정. 오픈 스위치·시행 시각 확인 | 사용자 |
| `DELETE /api/account/unconsented` | 12/30 (확장) | 삭제 허용 조건을 "동의 없음 또는 구버전 동의"로 넓힌다. 1/15부터 "만 14세 미만 미승인(`pending`·`declined`·`expired`·`revoked`)"도 허용. 최신 버전 동의 계정은 기존 409 | 사용자 |
| `GET /api/guardian-consents/:token` | 1/15 (scope별) | `scope='signup'`이면 수집·이용 안내 데이터를 준다. **결제 열림 게이트를 타지 않는다**(signup만) | 토큰 |
| `POST /api/guardian-consents/:token/decision` | 1/15 (scope별) | 가입 동의/거절. 승인 응답에 철회 토큰을 한 번 돌려주는 규칙은 결제와 같다 | 토큰 |
| `POST /api/guardian-consents/:token/revoke` | 1/15 (scope별) | 가입 동의 철회 → `revoked`, 즉시 403, 정기 작업이 삭제. 결제 철회와 같이 열림 게이트를 타지 않는다 | 토큰(철회용) |
| 정기 작업 (Render Cron) | 1/15 | §4.6 5일 만료·철회 계정 삭제 | 내부 |

- 오류 코드: `403 guardian_consent_required`(`details.scope = "signup"`), 오픈 전·시행 전 가입 보호자 동의 요청은 `403 under14_signup_closed`(이름은 구현 때 확정), 최신 버전 동의 계정 자가 삭제는 기존 409.
- 경로 이름은 기존 `account.router.ts`에 맞춘 제안이며, `docs/API_SPEC.md`에 구현 때 확정해 적는다.

---

## 7. 화면·Figma·메일

### 7.1 화면과 필요한 Figma 프레임 (D15)

| 프레임 | 화면 | 경로 | 마감 | 비고 |
|---|---|---|---|---|
| AUTH-G1 | 가입 동의 게이트 — 연령 2택 + 약관·방침 2항목, `/register` 폼 안 배치, "보호자 동의 가입 준비 중" 팝업(삭제하고 나가기 / 취소) | 보호 경로 위 게이트, `/register` | **12/20** | 기존 `ConsentChecklist`·미성년자 팝업(`Modal` 2버튼) 재사용 |
| AUTH-G2 | 재동의 게이트 — 안내·비교 링크·연령 2택·2항목·탈퇴하기·로그아웃, 탈퇴 확인 팝업 | 보호 경로 위 게이트 | **12/20** | `SignupConsentGate mode="reconsent"` |
| AUTH-G3 | 만 14세 미만 보호자 정보 입력(쉬운 말 안내, 수집 안내, 5일 삭제 안내) | 게이트 안 | 1/2 | BILL-5A `GuardianRequestForm` 재사용 검토 |
| AUTH-G4 | 승인 대기·거절·만료(삭제 예정) 상태 | 게이트 안 | 1/2 | BILL-5B 대기 팝업과 다른 전체 화면(로그아웃·삭제 포함) |
| AUTH-G5 | 가입 보호자 정보 수정·다시 보내기 확인, 철회 뒤 학생이 보는 이용 중지 화면 | 게이트 안 | 1/2 | |
| BILL-6A 가입 변형 | 보호자 가입 동의 페이지(수집 항목·위탁·국외 이전·권리) | `/guardian-consent/:token` | 1/2 | 로그인 없음, ViewportGuard 밖(휴대폰 반응형) |
| BILL-6B/6C/6D 가입 변형 | 가입 동의 완료(철회 버튼)·거절 완료·철회 완료(계정 삭제 안내) | `/guardian-consent/:token`, `/guardian-consent/revoke/:token` | 1/2 | 문구만 다르고 틀은 같다 |

- Figma에 없는 값은 만들지 않고 "결정 필요"로 남긴다(CLAUDE.md). 프레임이 정해지면 `docs/FIGMA_SCREEN_MAP.md`에 행을 더한다.

### 7.2 메일 (NCP SENS 메일, 발신 `no-reply@groundmoyo.com`)

| 메일 | 받는 사람 | 내용 |
|---|---|---|
| 가입 동의 요청 | 보호자 | 서비스명, 학생 닉네임, 동의 기한(KST), 동의 링크. 수집 항목 상세는 메일에 넣지 않고 보호자 화면에서 안내 |
| 가입 동의 완료 | 보호자 | 동의 일시, 철회 링크(철회하면 이용이 멈추고 계정이 삭제됨) |
| 가입 동의 거절 | 보호자 | 거절 처리 일시, 학생 계정은 기한에 삭제된다는 안내 |

- 처리방침 v1.1(NCP 위탁 목적에 가입 동의 메일 포함) 시행 전에는 보내지 않는다. 발송 실패 처리는 결제 보호자 메일과 같다(운영 알림, 재발송 시 이전 링크 유지 규칙은 가입에서는 "새 토큰 발급"으로 다르다 — §4.3).

---

## 8. 완료 기준과 일정

### 단계 A — AUTH-12 재동의 + AUTH-11 연령 2택 (12/30 00:00 KST)
- [ ] `requiredConsentVersion`·`isConsentCurrent` 웹·서버 공용, 경계 시각 단위 테스트.
- [ ] 12/22 배포에서 `CONSENT_POLICY_VERSION = "2026-12-30"`. 배포 커밋·시각을 `docs/DEPLOYMENT.md`에 기록.
- [ ] 게이트 연령 2택(기본 없음), 1/15 전 만 14세 미만 "준비 중" 팝업, 저장 0.
- [ ] `SignupConsentGate mode="reconsent"`, 비교 링크, 탈퇴하기·로그아웃, 이력 배열.
- [ ] `DELETE /api/account/unconsented` 구버전 허용·최신 409.
- [ ] NOTICE-1 팝업 최신 동의자 숨김, 배너 유지.
- [ ] 실제 라우터 통합 테스트(구버전 사용자 → 게이트 → 동의 → 원래 화면), iPad 가로·세로·Split View, design-agent 사후 검수, stage-qa PASS.

### 단계 B — AUTH-13 만 14세 미만 가입 (목표 2027-01-15)
- [ ] §5 마이그레이션(결제 C2와 통합), `signup_consents`와 `user_metadata` 이력 이전.
- [ ] §6 API, 보호자 공개 라우트 scope별, 결제 열림 게이트 예외(signup만).
- [ ] §4.5 서버 403(모든 AI·문제 생성 라우터, 우회 없음 — 변이 시험 포함).
- [ ] §4.6 정기 작업(멱등), 5일 경계 테스트.
- [ ] 메일 3종, 보호자 화면 가입 변형, AUTH-G3~G5.
- [ ] 결제 연령 자동 `minor_under_19`, 보호자 이메일 미리 채움.
- [ ] 법률 확인 결과 반영(§9), 실제 라우터 통합 테스트, stage-qa PASS.

### 일정 (plan 기준)

| 날짜 | 작업 |
|---|---|
| 12/17~18 | L0 AUTH-11·12·13, 이 문서, 약관·방침 초안 반영 |
| 12/19~22 | 법률 확인, 12/22 문안 확정 |
| 12/19~23 | AUTH-12 개발(단계 A) |
| 12/20 | Figma AUTH-G1·G2 |
| 12/22 | 배포(`CONSENT_POLICY_VERSION` 올림, 약관·방침 게시) |
| 12/24~26 | design 검수, stage-qa |
| 12/29 | 배포(12/30 00:00 KST 자동 전환) |
| 12/28~1/2 | Figma AUTH-G3~G5, BILL-6A~6D 가입 변형 |
| 1/4~1/12 | AUTH-13 개발(단계 B) |
| 1/13~15 | QA, 오픈 |

---

## 9. 법률 확인 목록

1. **확인 방법(D2).** 개인정보 보호법 시행령의 법정대리인 동의 확인 방법 가운데 "이메일 발송 → 동의 회신" 또는 "그에 준하는 방법"으로 이메일 링크 + 웹 동의 화면이 충분한지. 부족하면 문자 통지·휴대폰 본인인증을 더한다.
2. **5일 파기(D5).** 동의 확인에 필요한 최소 정보를 아동에게서 받은 뒤 동의를 받지 못하면 파기하는 기한(5일)의 조문 위치와 기산점(최초 요청 기준, 재발송으로 늘리지 않음)이 맞는지.
3. **아동 정보의 국외 이전(D19).** 만 14세 미만의 문제·풀이 내용이 Runyour·OpenAI(미국), Supabase(인도), Render(싱가포르)로 가는 국외 이전을 보호자 동의 화면의 안내·동의 항목으로 받는 방식이 충분한지, 별도 동의 항목이 필요한지.
4. **보호자 정보 재사용.** 가입 보호자 이메일을 결제 보호자 동의 요청 입력 칸에 미리 채우는 것이 수집 목적 범위 안인지.
5. **가입 동의 기록 보관(D13).** 승인·철회된 가입 동의 기록과 `signup_consents`를 탈퇴 뒤 얼마나, 어떤 근거로 보관하는지.
6. **재동의를 거부한 회원.** 재동의하지 않은 회원을 로그아웃·탈퇴로만 안내하는 처리(약관 v1.2 제3조 제4항), 특히 유료 이용권이 있는 회원의 남은 기간·잔액 처리가 적법한지. 시행 뒤 첫 이용 때 동의를 받는 방식이 고지 7일 결정(DN-1)과 함께 충분한지.
7. **아동용 안내 문구.** 아동이 이해하기 쉬운 표현 의무(개인정보 보호법 제22조의2 제3항)를 AUTH-G1·G3 문구가 충족하는지.
8. **철회 효과.** 보호자 철회 시 계정 삭제가 맞는지(이용 중지만 하고 보관할지), 결제한 기간·크레딧 잔액이 있으면 어떻게 할지(§10 Q-A3).

---

## 10. 결정 기록과 미결정 사항

**오너 결정 (2026-12-17, plan 기본안 승인)**

| ID | 항목 | 결정 |
|---|---|---|
| D1 | 만 14세 미만 출시 시점 | 문안은 12/23 고지에 포함, 기능은 1/15. 그 전에는 "보호자 동의 가입 준비 중" |
| D2 | 확인 방법 | 이메일 링크 + 법률 확인. 부족하면 문자 통지·본인인증 |
| D3 | 보호자 수집 항목 | 이름·관계·이메일 |
| D4 | 승인 전 허용 | 보호자 요청·재발송·수정·삭제·로그아웃만 |
| D5 | 미승인 삭제 기한 | 5일 |
| D6 | 가입·결제 보호자 동의 통합 | 분리. 통합 화면은 2차 |
| D7 | 데이터 모델 | `guardian_consents.scope='signup'` + `profiles` 열, 결제 C2 마이그레이션과 통합 |
| D8 | 재동의 기록 | 12/30 `user_metadata` 이력, 1/15 서버 테이블 |
| D9 | 전환 방식 | 시각 기반 필요 버전 |
| D10 | 재동의 거부 | 계정 삭제 또는 로그아웃 |
| D11 | 재동의 때 연령 재확인 | 다시 묻는다 |
| D12 | 만 14세 미만 → 이상 변경 | 학생 자가 변경 불가, 관리자 처리 |
| D13 | 가입 동의 기록 보관 | 법률 확인(§9-5) |
| D14 | 재동의 서버 강제 | MVP는 웹 게이트, 만 14세 미만 대기만 서버 강제 |
| D15 | Figma | G1·G2 12/20, 나머지 1/2 |
| D16 | 고지 팝업 | 최신 버전 동의자 숨김 |
| D17 | 만 14세 미만 결제 연령 | `minor_under_19` 자동 |
| D18 | L1 문서 | 이 문서(L1_AUTH) 신설 |
| D19 | 국외 이전·Runyour | 보호자 화면에 표시, 동의 항목에 포함 |

**미결정 사항**

| # | 질문 | 기본안 | 결정 주체 |
|---|---|---|---|
| Q-A1 | 재동의 서버 강제가 없어(D14) 웹 게이트를 우회한 API 직접 호출이 12/30~1/15에 가능하다 | 위험을 받아들이고, 1/15 `signup_consents` 도입 때 서버 판정 추가를 검토한다 | 대표 |
| Q-A2 | 12/30 단계의 `user_metadata` 이력은 사용자가 스스로 고칠 수 있어 동의 증빙으로 약하다 | 1/15 서버 기록으로 옮기고, 그 전 기록은 `migrated`로 표시한다 | 대표·법률 |
| Q-A3 | 승인된 만 14세 미만 학생이 Basic·크레딧을 결제한 뒤 보호자가 **가입 동의**를 철회하면 | 이용 중지 후 계정 삭제. 웹 Basic은 해지 예약, 남은 기간·잔액 환불은 관리자 판단(약관 제6조의6 공통 예외 검토), Apple은 해지 안내. 법률 확인(§9-8) 뒤 확정 | 대표·법률 |
| Q-A4 | 5일 기한의 기산점 | 최초 요청 시각, 재발송·정보 수정으로 늘지 않음(§4.3). 법률 확인(§9-2) | 법률 |
| Q-A5 | 1/15 전 "준비 중" 안내에서 만 14세 미만 학생에게 오픈 알림을 받을 방법(이메일 남기기 등)을 줄지 | 주지 않는다(정보 수집 없음) | 대표 |
