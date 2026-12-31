# Render 배포 가이드

> **주의**: 이 환경에는 Render 계정/CLI 접근 권한이 없어 `render.yaml`을 Render에 실제로 업로드해서
> 검증하지는 못했습니다(로컬에서 YAML 문법 유효성과 각 서비스의 빌드/실행 명령 자체는 직접 실행해
> 확인했습니다). Render의 Blueprint 스키마(`runtime`/`env` 필드명 등)는 시점에 따라 바뀔 수 있으니,
> 대시보드에서 Blueprint를 처음 연결할 때 필드 하나가 인식되지 않으면 Render 최신 문서와 대조해서
> 이름만 맞춰주세요 — 구조 자체(서비스 3개, 빌드/시작 명령, 환경변수 목록)는 이 세션에서 실제로
> 검증된 내용입니다.

`render.yaml`(저장소 루트)이 아래 3개 서비스를 Render Blueprint로 정의합니다. 이 문서는 대시보드에서
직접 채워야 하는 값과 순서를 정리합니다. **이 세션에서는 render.yaml 작성 + 로컬 빌드/실행 명령 검증까지만
진행했고, Render 계정 접근 권한이 없어 실제 서비스 생성·배포·도메인 연결은 오너가 직접 진행합니다.**

> ⚠️ **도메인 주의 (반드시 지킬 것)**: `app.groundmoyo.com`은 기존 서비스 **"내편문서"가 사용 중인
> 도메인**입니다. PocketQ 배포 과정에서 이 도메인의 DNS 레코드를 수정·삭제하거나 PocketQ의 어떤
> 서비스에도 연결하지 않습니다. PocketQ는 아래 전용 서브도메인만 사용합니다.
>
> | 서비스 | 운영 도메인 |
> |---|---|
> | `pocketq-web` (프런트엔드) | `https://pocketq.groundmoyo.com` |
> | `pocketq-api` (백엔드 API) | `https://pocketq-api.groundmoyo.com` |
> | `pocketq-cas` (Private Service) | 외부 도메인 없음(내부 전용, Render Private Service는 Custom Domain 자체를 지원하지 않음) |

## 배포 순서 (중요 — 이 순서를 지켜야 처음부터 값을 채울 수 있습니다)

1. **`pocketq-cas`** (Private Service, `region: singapore`) 먼저 생성 → 생성 후 대시보드에 표시되는 **Internal Address**를 복사해둔다.
2. **`pocketq-api`** (Web Service, `region: singapore` — `pocketq-cas`와 반드시 같은 리전으로 생성) 생성 → 환경변수 입력 시 `CAS_SERVICE_URL`에 1번에서 복사한 주소를 넣는다(비워둬도 배포는 되지만 CAS 검증은 스텁으로 폴백함, 아래 참고). 생성 후 공개 URL(`https://pocketq-api.onrender.com` 또는 커스텀 도메인)을 확인해둔다.
3. **`pocketq-web`** (Static Site) 생성 → `VITE_API_BASE_URL`에 2번의 공개 URL을 넣는다.
4. `pocketq-web`에 커스텀 도메인 `pocketq.groundmoyo.com`, `pocketq-api`에 커스텀 도메인 `pocketq-api.groundmoyo.com` 연결(아래 "도메인 연결" 참고) → 확정되면 `pocketq-api`의 `CORS_ORIGIN`과 `pocketq-web`의 `VITE_API_BASE_URL`을 최종 도메인으로 갱신하고 재배포.
5. Supabase 프로젝트(`SUPABASE_URL`이 가리키는 프로젝트) 대시보드 → Authentication → URL Configuration에서 Site URL/Redirect URLs을 갱신(아래 "Supabase Auth 설정" 참고).

Render 대시보드에서 "New +" → "Blueprint"로 이 저장소를 연결하면 3개 서비스가 한 번에 제안되지만, 위 순서대로 값을 채우려면 하나씩 개별 생성(New + → Web Service / Static Site / Private Service)하는 편이 헷갈리지 않습니다. Blueprint로 한 번에 만들었다면, 생성 후 각 서비스의 Environment 탭에서 아래 값을 채우고 순서대로 재배포하면 됩니다.

## 서비스별 환경변수 체크리스트

### `pocketq-cas` (Private Service, 외부 비공개)

| 변수 | 값 |
|---|---|
| (없음) | `PORT`는 Render가 자동 주입, 별도 입력 불필요 |

CAS 엔드포인트(`/verify-work-lines`, `/verify-final-answer`)는 인증이 전혀 없습니다 — **반드시 Private Service로 생성**하세요(Web Service로 만들면 누구나 공개 인터넷에서 직접 호출할 수 있습니다). Render의 Private Service는 같은 Render 계정 안의 다른 서비스에서만 내부망으로 접근 가능합니다.

### `pocketq-api` (Web Service)

| 변수 | 값 | 비고 |
|---|---|---|
| `NODE_ENV` | `production` | render.yaml에 이미 고정값으로 있음 |
| `CORS_ORIGIN` | `https://pocketq.groundmoyo.com` | 로컬도 병행 테스트하려면 `https://pocketq.groundmoyo.com,http://localhost:5173` |
| `SUPABASE_URL` | 운영 Supabase 프로젝트 URL | |
| `SUPABASE_SERVICE_ROLE_KEY` | 운영 Supabase service role 키 | **절대 anon 키를 넣지 말 것** — `profiles` 테이블 RLS를 우회해서 써야 하는 서버 전용 키입니다(§3.37 참고) |
| `AI_PROVIDER` | `openai` | render.yaml에 이미 고정값으로 있음 |
| `AI_MODEL` | 로컬 `apps/api/.env`의 `AI_MODEL` 값과 동일 | **비워두면 서버가 기동 즉시 에러로 종료합니다**(이번 세션에 직접 재현·확인) |
| `OPENAI_API_KEY` | 운영용 OpenAI API 키 | 로컬 개발 키와 분리 권장(사용량 추적) |
| `AI_GATEWAY` | 비움(OpenAI 직접) 또는 `runyour` | `runyour`면 같은 요청을 `https://api.runyour.ai/v1`로 보낸다. 값은 **정확히 소문자 `runyour`**(공백·따옴표·대문자가 섞이면 OpenAI 직접 호출로 동작). 이때 `AI_MODEL`은 Runyour 모델 ID(권장 `openai/gpt-6-astra`). 원복: 이 값을 지우고 `AI_MODEL`을 이전 OpenAI 모델(`gpt-5.6-terra`)로 되돌린 뒤 재배포 |
| `RUNYOUR_API_KEY` | Runyour API 키 | `AI_GATEWAY=runyour`일 때만 필요. 비어 있으면 서버가 기동 즉시 에러로 종료. 키를 다시 발급받으면 이 값만 바꿔 저장하면 된다(아래 "AI 키·모델 교체") |
| `CAS_SERVICE_URL` | `pocketq-cas`의 Internal Address | 비워두면 CAS는 결정론적 스텁으로 자동 폴백(`resolveCasClient.ts`) — RESUME/DIAG 검증이 실제 SymPy가 아니라 스텁으로 동작하니 운영에서는 반드시 채울 것 |
| `FIGURES_ENABLED` | **설정하지 않음(= off)** | 도형 시각화(PRD §4.12 FIG) 서버 플래그. 정확히 `true`일 때만 켜진다. 켜면 풀이·이어풀기 프롬프트가 `**N단계**` 표지를 요청하고, `done` 뒤 도형 생성 호출(OpenAI 추가 호출·비용)과 `event: figures`가 생긴다. **웹 `VITE_FIGURES_ENABLED`보다 먼저 켜지 않는다**(아래 "도형 시각화 플래그 조합", D-9). 끄려면 변수를 지우거나 `true` 외 값으로 바꾸고 서버만 재시작하면 기존 흐름과 바이트 단위로 같아진다. `render.yaml`에는 넣지 않았다(D-8) |
| `FIGURES_PERSIST_ENABLED` | **설정하지 않음(= off)** | Stage 5 도형 저장. 정확히 `true`일 때만 on. `supabase/migrations/20261025000000_solution_figures.sql` 적용 **후** 켠다(적용 전에 켜도 컬럼 탐지 실패로 텍스트만 저장 — 안전). 적용 직후 서버 재시작 권장. **한번 켜면 끄지 않는 것을 권장**: 꺼진 동안 재풀이된 행에 이전 도형이 남아 다시 켰을 때 새 텍스트와 함께 보일 수 있다(오케스트레이터 결정, `docs/FIGURE_SPEC.md` §10) |
| `RESUME_PERSIST_ENABLED` | **설정하지 않음(= off)** | Stage 5 이어풀기 결과 저장·마이페이지 재조회. 정확히 `true`일 때만 on. `20261025000100_resume_solutions.sql` 적용 후 켠다. CAS 검증 통과 결과만 저장. 위와 같은 이유로 켠 뒤에는 유지 권장 |
| `DIAGNOSIS_PERSIST_ENABLED` | **설정하지 않음(= off)** | 오답노트용 진단 저장·재조회(PRD MYPAGE-7·8). 정확히 `true`일 때만 on. 켜는 조건과 순서는 아래 "오답노트 적용". `render.yaml`에는 넣지 않았다 |
| `DIAGNOSIS_PERSIST_USER_IDS` | 비움, 먼저 켤 때만 오너 계정 user id | 전체 스위치가 꺼져 있어도 이 계정(쉼표 구분 Supabase user id)에만 오답노트를 켠다. 다른 회원의 진단은 저장하지 않는다. 값은 저장소·채팅에 쓰지 않는다 |
| `RATE_LIMIT_MAX` / `RATE_LIMIT_WINDOW_MS` | `30` / `60000` | render.yaml 기본값 그대로 두면 됨(분당 버스트 방지용. 하루 횟수 소프트 캡은 Q16(2026-11-29)로 제거) |
| `BILLING_CHECKOUT_ENABLED` | **설정하지 않음(= 결제 닫힘)** | 결제 Phase 2 서버 스위치. 정확히 `true`일 때만 켠다. 켜도 아래 키·DB 설정이 모두 유효해야 열린다(아래 "결제·구독 Phase 2 적용") |
| `TOSS_SECRET_KEY` / `TOSS_CLIENT_KEY` | 토스페이먼츠 **API 개별 연동 키**(`test_sk_`/`test_ck_`) | 결제위젯 키(`gsk`/`gck`)가 아니다. 시크릿 키는 이 대시보드에만 넣는다(저장소·채팅·로그 금지) |
| `TOSS_LIVE_KEYS_ALLOWED` | **설정하지 않음** | `live_` 키를 넣어도 이 값이 정확히 `true`가 아니면 결제가 닫힌다(실수로 실결제 방지) |
| `TOSS_PAYMENT_SECRET_KEY` / `TOSS_PAYMENT_CLIENT_KEY` | **설정하지 않음(= 크레딧 충전 닫힘)** | 선불 크레딧 충전(C2) 토스 **일반결제** API 개별 연동 키(`test_sk_`/`test_ck_`). 빌링 키와 따로 둔다(같은 MID면 같은 값 — L1 Q39). 아래 "선불 크레딧 C2 적용". 시크릿 키는 대시보드에만 |
| `CREDITS_REVIEW_USER_IDS` | 토스 심사 기간에만(심사 계정 user id) | (2026-12-21) 토스 가맹 심사 계정. 위 일반결제 키가 **테스트 키일 때만** 이 계정들에게 충전 결제를 연다(`credits_enabled`·약관 시행·환불 요약 없이). 다른 회원은 닫혀 있다. 라이브 키로 바꾸면 무시된다. 심사 계정은 설정 화면의 "크레딧 충전" 줄(또는 `/billing/credits`)로 들어간다. (2026-12-22) 심사 계정은 **무료 운영 중에도 잔액이 문제당 차감액 이상이면 AI 풀이 때 크레딧이 실제로 차감된다**(다른 회원은 무료 그대로, 잔액이 모자라면 무료로 허용). 설정 "크레딧 사용 내역"(`/billing/credits/history`)에서 충전·차감을 보여 준다. 심사가 끝나면 지우고, **라이브 키로 바꾸기 전에** 심사 계정의 테스트 크레딧을 정리한다: 관리자 `POST /admin/billing/credits/adjust`로 남은 유상·보너스 크레딧을 0으로 회수(`delta` 음수, 사유 "토스 심사 테스트 결제 정리")한 뒤 심사 계정을 탈퇴시킨다. 테스트 주문(`toss_mode = test`)은 라이브 키로는 환불·대조할 수 없고(`toss_mode_mismatch`), 그대로 두면 `credits_enabled`를 켰을 때 돈이 없는 유상 크레딧이 쓰인다. 빌링 키(`TOSS_SECRET_KEY`)가 라이브면 모드가 달라 닫히므로 그동안 빌링 키는 비우거나 테스트 키로 둔다 |
| `TOSS_PAYMENT_WEBHOOK_SECRET` | **설정하지 않음** | 충전 결제 웹훅(`POST /api/billing/credits/webhook`) 보안 키(이름 초안). 비우면 503. **비밀** |
| `BILLING_ENCRYPTION_KEY` | base64 32바이트 무작위 값 | 빌링키·보호자 연락처 암호화. **한 번 정하면 바꾸지 않는다**(바꾸면 저장된 빌링키를 못 연다). 생성 명령은 아래 절 참고 |
| `BILLING_WEB_ORIGIN` | `https://pocketq.groundmoyo.com` | successUrl·failUrl·보호자 링크의 origin(끝 슬래시 없음) |
| `GUARDIAN_NOTIFIER` | **설정하지 않음**(개인정보처리방침 위탁 항목 시행 뒤 `ncp`) | 비우면 만 19세 미만 보호자 동의 요청은 503. `ncp` = NAVER Cloud SENS 메일 v2(옛 Cloud Outbound Mailer가 2026-09-17 SENS로 통합, 아래 `NCP_*` 필요, 설정이 틀리면 발송을 끄고 `[billing-alert] guardian_notifier_config_invalid`). **처리방침에 NAVER Cloud 위탁 항목이 시행되기 전에는 켜지 않는다**(아래 "보호자 동의 메일(NCP) 적용"). `dev-outbox`는 운영에서 무시된다 |
| `NCP_ACCESS_KEY` / `NCP_SECRET_KEY` | NCP **서브 계정** API 인증키 | `GUARDIAN_NOTIFIER=ncp`일 때만 필요. Secret Key는 서명에만 쓰고 로그·응답에 남기지 않는다. 이 대시보드에만 넣는다(저장소·채팅 금지) |
| `NCP_MAIL_SENDER_ADDRESS` | `no-reply@groundmoyo.com` | 인증을 마친 도메인의 발신 주소(오너 결정 D1). 비우거나 형식이 틀리면 발송을 끈다 |
| `NCP_MAIL_SENDER_NAME` | 비움(= `수풀잉`) | 69바이트 이하(한글 23자) |
| `NCP_MAIL_SERVICE_ID` | SENS 콘솔 프로젝트의 메일 serviceId(`ncp:mail:kr:<숫자>:main` 형식) | `GUARDIAN_NOTIFIER=ncp`일 때 필수. 비밀 아님. 비우면 `service_id_missing`, 형식이 틀리면 `service_id_invalid`로 발송을 끈다 |
| `NCP_MAIL_API_BASE_URL` | 비움(= `https://sens.apigw.ntruss.com`) | API **기준 주소(호스트만)**. https만, 경로·쿼리·해시·자격증명이 붙으면 `api_url_invalid`로 발송을 끈다. 운영에서는 넣지 않는다 |
| `NCP_MAIL_API_URL` | **넣지 않는다(있으면 지운다)** | 옛 Cloud Outbound Mailer 발송 URL(폐기). 값이 남아 있으면 옛 주소로 나가지 않도록 `api_url_legacy`로 발송을 끈다 |
| `IDENTITY_VERIFICATION_ENABLED` | **설정하지 않음**(아래 "보호자 본인확인 적용" 스테이징 확인 뒤 `true`) | 보호자 본인확인(포트원 V2 본인인증 + KG이니시스 통합인증) 스위치. 정확히 `true`이고 `PORTONE_*` 세 값이 모두 있어야 켜진다 |
| `PORTONE_API_SECRET` | 포트원 콘솔 > 결제 연동 > 연동 정보 > V2 API Secret | **비밀** — 이 대시보드에만 넣는다(저장소·채팅·웹 env 금지). 서버가 본인인증 결과를 다시 조회할 때만 쓴다 |
| `PORTONE_STORE_ID` | `store-1b8396e2-5daa-4366-9051-4a049d0ff210` | 공개값. 웹은 서버 응답(`identity.storeId`)으로만 받는다(VITE env 없음) |
| `PORTONE_IDENTITY_CHANNEL_KEY` | `channel-key-d5c38512-8276-4859-9233-1734487d40be`(KG이니시스 통합인증 채널, 지금은 **테스트 모드**) | 공개값. 운영 채널로 바꾸면 이 값을 바꾼다. 서버는 본인인증 결과의 채널 키가 이 값과 다르면 미확인으로 본다 |
| `MINOR_BASIC_PURCHASE_ENABLED` | **설정하지 않음**(처리방침 v1.2 7일 고지가 끝난 뒤 `true`) | 만 19세 미만 Basic(토스) 결제 스위치. 정확히 `true` + 본인확인 켜짐일 때만 열리고, 열리면 보호자 승인에 본인확인이 필요하다. Apple 구매는 이 값과 무관하게 닫힘, 충전은 아래 값으로 따로 연다. 롤백 = 지운다 |
| `MINOR_CREDIT_PURCHASE_ENABLED` | **설정하지 않음**(아래 "만 19세 미만 크레딧 충전 적용" 조건을 모두 마친 뒤 `true`) | 만 19세 미만 크레딧 충전 스위치. 정확히 `true` + 본인확인 켜짐 + `BILLING_ENCRYPTION_KEY`일 때만 열린다. 충전 1건마다 본인확인을 거친 보호자 동의가 필요하다. 롤백 = 지운다 |
| `TRUST_PROXY_HOPS` | **결제를 열기 전 필수** — Render 홉 수 확인 후 정수(아래 "결제 열기" 2단계) | 비우면 기존 동작(trust proxy 미설정): `req.ip`가 Render 프록시 IP가 되어 ① 정기결제·보호자 동의 증빙 IP가 프록시 IP로 기록되고 ② 보호자 공개 링크 IP 제한(20회/10분)을 모든 이용자가 함께 써 한 사람의 시도로 다른 보호자가 429를 받는다. 결제 env가 유효한데 비어 있으면 서버가 기동 시 경고 1회(`[billing] … TRUST_PROXY_HOPS가 없습니다`) |
| `CRON_SECRET` | **결제 3단계 적용 시 설정**(아래 "결제·구독 Phase 3-1 적용") | `/internal/billing/*` 호출 시크릿(Bearer). 비우면 내부 작업 엔드포인트는 503. Cron Job에도 같은 값 |
| `BILLING_ADMIN_TOKEN` / `BILLING_ADMIN_USER_IDS` | **설정하지 않음(= 관리자 환불 닫힘)** | 관리자 수동 환불용 `X-Admin-Token` 값 / 관리자 사용자 id 허용 목록(쉼표 구분). 둘 다 있어야 열린다 |
| `BILLING_RENEWALS_ENABLED` | **설정하지 않음(= 정기결제 닫힘)** | 정확히 `true`일 때만 켠다. 켜도 DB `renewals_enabled = true`·`renewal_dry_run = false`가 필요하다(아래 "정기결제 켜기") |

### `pocketq-web` (Static Site)

| 변수 | 값 | 비고 |
|---|---|---|
| `VITE_SUPABASE_URL` | 운영 Supabase 프로젝트 URL | `pocketq-api`와 동일 프로젝트 |
| `VITE_SUPABASE_ANON_KEY` | 운영 Supabase **anon** 키 | service role 키 아님(클라이언트에 노출되는 값이라 anon 키만 사용) |
| `VITE_API_BASE_URL` | `https://pocketq-api.groundmoyo.com`(도메인 연결 전 임시로는 `pocketq-api`의 `onrender.com` 공개 URL) | 빌드 타임에 번들에 고정되므로, 값이 바뀌면 반드시 재배포(재빌드) 필요 |
| `VITE_FIGURES_ENABLED` | **설정하지 않음(= off)** | 도형 시각화 화면(Stage 4). 정확히 `true`일 때만 결과 패널·이어풀기 결과에 그림 카드와 단계 이동을 보인다. 빌드 타임 값이라 바꾸면 재빌드 필요. 미설정 빌드에는 도형 UI·렌더러·JSXGraph 청크가 없다. `render.yaml`에는 넣지 않았다(D-8) |


#### Stage 5 플래그 4종과 켜는 순서

| 서버 `FIGURES_ENABLED` | `FIGURES_PERSIST_ENABLED` | `RESUME_PERSIST_ENABLED` | 웹 `VITE_FIGURES_ENABLED` | 결과 |
|---|---|---|---|---|
| off | off | off | off | Stage 5 전과 바이트 동일(기본·운영 현재값) |
| off | on | on | off | 텍스트는 그대로, 이어풀기 결과가 저장되고 마이페이지에 보임(그림 없음). 도형 컬럼은 null로 비워짐 |
| on | on | on | on | 목표 상태 — 그림 저장·마이페이지 그림 복원·CHAT 도형 맥락 |
| on | off | * | on | 그림은 실시간 화면에만(저장 0), CHAT 맥락은 서버 메모리로 동작 |
| on | * | * | off | ❌ **금지**(Stage 4 D-9와 같음) |

- 켜는 순서: **마이그레이션 2종 적용(오너) → `FIGURES_PERSIST_ENABLED`·`RESUME_PERSIST_ENABLED` on(서버 재시작) → 웹 `VITE_FIGURES_ENABLED=true` 재빌드·배포 → 서버 `FIGURES_ENABLED=true`(재시작)**.
- 끄는 순서: 서버 `FIGURES_ENABLED` → 웹 → (PERSIST는 유지 권장, 유지해도 무해).
- 마이그레이션 롤백은 오너 판단(각 파일 끝 주석). 롤백 전에 해당 PERSIST 플래그를 먼저 끈다.

#### 오답노트 적용 (`DIAGNOSIS_PERSIST_ENABLED`)

진행 상태(2026-12-23): 1(병합·웹 배포)과 2(SQL, 오너 승인으로 PocketQ 운영 DB에 적용하고 컬럼·제약·RLS 확인), 3(API 배포, 오너가 완료했다고 알림)은 완료, 4는 저장 시작일 팝업 게시가 남았다. 플래그는 꺼져 있다. 2026-12-22 오너 일정 변경으로 12/30 유료 전환보다 먼저 배포한다(PRD §4.10). 코드 배포(1~3)는 플래그가 꺼진 채로 할 수 있고, 저장을 켜는 것(5)은 처리방침(4)이 정해진 뒤에 한다.

| 플래그 | `diagnoses` 테이블 | 결과 |
|---|---|---|
| off | 무관 | 서버 응답·쿼리는 기존과 같음(진단 쿼리 0), 오답노트 버튼 숨김. 단, 플래그와 무관하게 배포만으로 바뀌는 화면이 있다: 삭제 확인 창(경고 아이콘, 취소·삭제 순서, 첫 초점 취소, 닫은 뒤 초점 복귀), "풀이 내역 지우기" 터치 영역, 마지막 문제를 지운 개념 필터의 "전체" 복귀, 문제 풀기 화면의 진단 문구(신뢰도 낮음·첫 줄에서 막힘)와 신뢰도 낮을 때 줄별 배지 숨김 |
| on | 없음 | 저장·조회하지 않음, 버튼 숨김(5분마다 재탐지) |
| on | 있음 | 진단 저장, 목록·상세에 진단 표시, 오답노트 버튼 보임 |

1. **코드 병합·웹 배포:** `main`에 병합하면 `pocketq-web`이 자동 배포된다(대시보드에서 Auto-Deploy를 켠 경우). 위 표의 off 행에 적은 화면 변경이 바로 적용된다.
2. **SQL 적용(오너):** Supabase SQL Editor에서 `supabase/migrations/20270210000000_diagnoses.sql`을 실행한다. 새 테이블만 만들며 기존 테이블은 바꾸지 않는다.
3. **API 배포(오너):** `pocketq-api`를 수동 배포한다. 플래그는 아직 넣지 않는다. `main`에서 아직 배포하지 않은 다른 API 변경도 함께 나가므로, 배포 전에 Render Events의 마지막 배포 커밋과 비교한다.
4. **개인정보 처리방침(게시 완료, 7일 고지):** 진단 결과 저장을 추가한 처리방침 v1.1을 2026-12-23 08:32(KST)에 운영 웹에 게시했다. 고지 기간은 오너 결정으로 7일이고 저장 시작일은 **2026-12-30**이다. 시작일은 개정 안내 팝업(`legalNotices.ts` `version: 3`)으로 알린다. 이 팝업이 운영에 게시된 것을 확인하기 전에는 5를 하지 않는다.
   - **오너 계정만 먼저 켜기(2026-12-24 오너 결정, 12/30 전 안정화용):** `pocketq-api`에 `DIAGNOSIS_PERSIST_USER_IDS=<오너 user id>`를 넣고 배포한다. user id는 Supabase Dashboard → Authentication → Users에서 복사한다. 본인 계정만 넣고 다른 회원은 넣지 않는다(저장 시작일 12/30을 알렸으므로). 확인은 6과 같다. 12/30에 5를 켠 뒤에는 이 변수를 지운다.
5. **플래그 on(2026-12-30 09:00 이후, 오너):** `pocketq-api`에 `DIAGNOSIS_PERSIST_ENABLED=true`를 넣고 재시작한다.
6. **확인:** 테스트 계정으로 "봐 주세요"를 실행한 뒤 `diagnoses`에 1행이 생기는지, 마이페이지에 오답노트 버튼과 그 문제가 보이는지 본다. 같은 문제를 다시 진단해도 1행이어야 한다. 서버 로그에 `diagnoses 테이블 사용 불가`나 `saveDiagnosis`가 없어야 한다.

- 끄기: 변수를 지우고 재시작한다. 저장된 행은 남고, 꺼진 동안의 진단은 저장되지 않는다(나중에 복구할 수 없다).
- 롤백은 플래그를 먼저 끈 뒤 SQL 파일 끝 주석을 따른다(저장된 진단이 사라진다).

#### 도형 시각화 플래그 조합 (Stage 4 D-9)

| 서버 `FIGURES_ENABLED` | 웹 `VITE_FIGURES_ENABLED` | 결과 | 허용 |
|---|---|---|---|
| off | off | 기존과 같음(기본·운영 현재값) | ✅ |
| off | on | 도형 이벤트가 없어 화면 동일. 단계 표지가 없으니 블록도 없음. JSXGraph 청크는 그림이 올 때만 받으므로 사실상 영향 없음 | ✅(켜기 전 단계) |
| on | on | 단계 표지 + 그림 카드·단계 이동 | ✅(목표 상태) |
| on | off | 도형 생성 호출 비용만 생기고 화면에 그림이 안 보임(단계 블록만 보임) | ❌ **금지** |

- 켜는 순서: **웹(`VITE_FIGURES_ENABLED=true`로 재빌드·배포) → 서버(`FIGURES_ENABLED=true`, 재시작)**. 끄는 순서는 반대(서버 → 웹). 급히 끌 때는 서버만 끄면 된다(웹 on + 서버 off는 허용 조합).
- 운영에서 켜기 전 조건: `docs/FIGURES_WORKFLOW_STATE.md` §6.10.8·§7(Stage 4 stage-qa 판정, 실기기 iPad 확인).

## 자동 배포 (`pocketq-web`)

`render.yaml`의 `autoDeployTrigger: "commit"`은 **Blueprint로 관리되는 서비스에만** 반영된다. 위 "배포 순서"처럼 대시보드에서 서비스를 하나씩 만들었다면 Render가 이 파일을 읽지 않으므로, 2026-10-31에 이 값을 `commit`으로 바꾼 뒤에도 `main` 머지 후 자동 배포가 일어나지 않았다(2026-11-01 확인). 대시보드에서 직접 켠다.

1. Render 대시보드 → `pocketq-web` → **Settings → Build & Deploy**.
2. **Branch**가 `main`인지 확인한다.
3. **Auto-Deploy**를 **On Commit**으로 바꾸고 저장한다.
4. 확인: 다음에 `main`에 머지하면 **Events**에 해당 커밋으로 "Deploy started"가 자동으로 생긴다. 이번에 켠 직후에는 아직 배포되지 않은 커밋이 있으므로 **Manual Deploy → Deploy latest commit**을 한 번 누른다.

`pocketq-api`·`pocketq-cas`는 의도적으로 수동 배포로 둔다.

## 도메인 연결 (`pocketq.groundmoyo.com` / `pocketq-api.groundmoyo.com`)

> `app.groundmoyo.com`은 "내편문서"가 쓰고 있는 도메인입니다. 아래 절차에서 이 도메인이나 그
> 기존 DNS 레코드는 절대 수정·삭제하지 않습니다 — PocketQ는 신규 서브도메인만 추가합니다.

1. `pocketq-web` 서비스의 Settings → Custom Domains에서 `pocketq.groundmoyo.com` 추가.
2. `pocketq-api` 서비스의 Settings → Custom Domains에서 `pocketq-api.groundmoyo.com` 추가.
3. Render가 각 서비스별로 안내하는 값(보통 CNAME, 대상은 서비스별 `*.onrender.com`)을 `groundmoyo.com`을 관리하는 DNS 제공업체에 **신규 레코드로 추가**한다(기존 `app.groundmoyo.com` 레코드는 그대로 둔다).
4. DNS 전파 후 Render가 자동으로 Let's Encrypt 인증서를 발급(추가 조치 불필요).
5. `pocketq-cas`는 Private Service라 Custom Domain 설정 항목 자체가 없다 — 아무 도메인도 연결하지 않는다(연결할 필요도, 방법도 없음).

## Supabase Auth 설정 (Site URL / Redirect URLs)

프런트엔드의 소셜 로그인·비밀번호 재설정 흐름(`apps/web/src/features/auth/useAuthActions.ts`)은
`redirectTo: window.location.origin`을 그대로 Supabase에 전달합니다 — 즉 실제 접속 도메인이 그대로
redirect 대상이 되므로, Supabase가 그 도메인을 허용 목록에 갖고 있어야 합니다.

`SUPABASE_URL`/`VITE_SUPABASE_URL`이 가리키는 **PocketQ의 Supabase 프로젝트**에서, 대시보드 →
Authentication → URL Configuration을 아래처럼 설정합니다.

| 항목 | 값 |
|---|---|
| Site URL | `https://pocketq.groundmoyo.com` |
| Redirect URLs (추가) | `https://pocketq.groundmoyo.com`, `https://pocketq.groundmoyo.com/**` |
| Redirect URLs (로컬 개발용, 유지) | `http://localhost:5173`, `http://localhost:5173/**` |

**주의**: 이 프로젝트를 "내편문서"와 같은 Supabase 프로젝트를 공유해서 쓰고 있다면, 기존에 등록된
`app.groundmoyo.com` 계열 Redirect URL 항목은 **삭제하지 말고 그대로 둔 채 PocketQ 항목만 추가**합니다
(다른 프로젝트를 쓰고 있다면 이 문단은 해당 없음).

## `profiles` 테이블 마이그레이션 적용 (§3.37)

> **상태(2026-11-23, L1_BILLING Q15)**: 운영 DB에 적용돼 있고 10행이 있다. 아래 절차는 새 DB(스테이징 등)에 처음 적용할 때만 쓴다. 15일 트리거와 기존 회원 체험 값은 아래 "결제·구독 Phase 1 적용"이 7일/30일 규칙으로 바꾼다.

`supabase/migrations/20260909000000_profiles.sql` 적용 절차(처음 적용하는 DB):
배포 전(또는 직후) 아래 순서로 Supabase 대시보드 → SQL Editor에서 실행하세요(이 저장소의 기존
마이그레이션들과 동일한 적용 방식 — Supabase CLI가 이 프로젝트에 설정돼 있지 않음).

1. **마이그레이션 적용**: `supabase/migrations/20260909000000_profiles.sql` 파일 내용을 그대로
   붙여넣어 실행.
2. **스키마 검증**: 테이블/컬럼이 의도대로 생겼는지 확인.
   ```sql
   select column_name, data_type, is_nullable, column_default
   from information_schema.columns
   where table_name = 'profiles'
   order by ordinal_position;
   ```
3. **트리거 검증**: 신규 가입 시 자동 생성 트리거가 활성 상태인지 확인(`tgenabled = 'O'`).
   ```sql
   select tgname, tgrelid::regclass, tgenabled
   from pg_trigger
   where tgname = 'on_auth_user_created';
   ```
4. **RLS/정책 검증**: RLS가 켜져 있고 `profiles_select_own` SELECT 정책만 존재하는지 확인
   (INSERT/UPDATE/DELETE 정책이 하나도 없어야 정상 — 클라이언트가 `plan`/`trial_ends_at`을
   직접 못 바꾸게 하려는 의도적 설계).
   ```sql
   select relrowsecurity from pg_class where relname = 'profiles';
   select policyname, cmd from pg_policies where tablename = 'profiles';
   ```
5. **동작 검증**: 배포된 `pocketq-web`에서 신규 계정으로 실제 가입을 한 번 해보고, 트리거로
   `profiles` 행이 자동 생성됐는지 최종 확인.
   ```sql
   select id, plan, trial_ends_at, created_at
   from profiles
   order by created_at desc
   limit 5;
   ```

**주의**: 이 마이그레이션의 트리거는 신규 가입(`auth.users` INSERT)에만 반응합니다 — 이미 가입한 기존 사용자에게는 `profiles` 행이 생기지 않습니다. 지금은 스키마만 준비하는 단계라 문제 없지만, 나중에 실제로 트라이얼 만료/과금 로직을 켤 때는 기존 가입자용 백필(예: `insert into profiles (id, trial_ends_at) select id, now() + interval '15 days' from auth.users where id not in (select id from profiles)`)이 별도로 필요합니다.

## 결제·구독 Phase 1 적용 (L1_BILLING §9 Phase 1)

**오너만 적용한다.** 개발자는 파일만 만든다. 순서를 지킨다 — API를 먼저 배포해도 안전하다(테이블이 없으면 코드 기본값 = 유료 전환 off로 모두 허용)지만, 아래 순서가 기준이다.

1. **스키마**: `supabase/migrations/20261124000000_billing_phase1_schema.sql`을 SQL Editor에 붙여넣어 실행.
   `billing_settings`(유료 전환 `paid_mode_enabled = false`)·`plans`(`basic_monthly` 27,000원)·결제 테이블 8개·`profiles` 컬럼 3개(`trial_started_at`·`trial_source`·`customer_key`)·RLS·가입 트리거(15일 → 7일/30일)를 만든다. 재실행 안전.
2. **백필**: `supabase/migrations/20261124000100_billing_phase1_backfill.sql` 실행. 한 트랜잭션이며, 만료일이 줄어든 회원이 있거나 `auth.users`와 `profiles` 행 수가 다르거나 빈 값이 남으면 예외로 전체 롤백된다. 행별 전후 값은 `billing_trial_backfill_audit`에 남는다.
3. **검증**: `supabase/checks/billing_phase1_verify.sql`의 V1~V7을 블록별로 실행하고 기대값과 비교한다.
   - V1 만료일이 줄어든 회원 0명 / V2 행별 전후 비교(기록용) / V3 users = profiles, 빈 값 0
   - V4 결제 테이블 11개 모두 `rls_on = true`, `auth_any = false`, `anon_any = false`, `policies = 0`
   - V5 `profiles`는 authenticated SELECT만 true, 정책은 `profiles_select_own` 1개
   - V6 `set local role authenticated` 후 결제 테이블 SELECT/UPDATE → `42501 permission denied` (begin/rollback)
   - V7 같은 회원에 toss·apple 진행 중 구독 2개 insert → 두 번째가 `23505` (begin/rollback, `<회원 uuid>`를 실제 id로 바꿔 실행)
   - V8 테스트 계정으로 새로 가입 → `trial_source = 'signup_7d'`, 길이 7일
4. **API 배포**(`pocketq-api`): 서버가 기동 시 `billing_settings`·`profiles`·`subscriptions`를 읽기 시작한다. 새 환경변수 없음.
5. **웹 배포**(`pocketq-web`): 마이페이지에 무료 운영·체험 안내 배너가 보인다.

**유료 전환(판매 시작일은 미정, 목표 12/30)**: 판매 시작일이 정해지면 SQL Editor에서 **두 값을 한 번에** 바꾼다: `update billing_settings set open_promo_end_at = '<판매 시작 시각>+09', paid_mode_enabled = true;`. 스위치만 켜면 `open_promo_end_at`(현재 12/30 0시)이 지난 뒤에는 체험이 끝난 회원의 무료 이용이 바로 끝난다. 두 값을 바꾸면 마이페이지에 "오픈 기념 무료 이용 중 · M월 D일까지"가 다시 보인다. 서버가 60초 캐시하므로 **늦어도 60초 뒤** 반영된다(재시작 불필요). 긴급히 되돌릴 때도 `false`로 바꾸면 60초 안에 모두 허용된다.

**장애 시 동작**: 판정용 조회가 일시적으로 실패하면 AI 요청을 **허용**하고 서버 로그(`[requireEntitlement]`, `[billingRepository]`)만 남긴다(오너 결정 O2).

## 결제·구독 Phase 2 적용 (L1_BILLING §9 Phase 2 — 구독 신청·첫 결제)

**오너만 적용한다.** 개발자는 파일만 만든다. 2단계 코드는 **기본 닫힘**이라 API를 먼저 배포해도 결제는 열리지 않는다(SQL 미적용이어도 닫힘).

### 적용 순서

1. **스키마**: `supabase/migrations/20261201000000_billing_phase2_schema.sql`을 SQL Editor에 붙여넣어 실행(한 트랜잭션, 재실행 안전).
   `billing_settings` 열기 컬럼 5개(모두 null = 닫힘), `profiles.age_declaration·age_declared_at`, `guardian_consents` 컬럼 7개(철회 토큰 해시·재발송·이름 시도·마스킹 연락처·철회 증빙), `payment_orders.order_name` + 사용자별 진행 중 주문 1건 인덱스, `billing_checkout_sessions`(RLS·권한 회수), RPC 5개(service_role만 실행, 보호자 이름 오답 원자적 증가 포함), 1단계 제약 `subscriptions_toss_anchor_after_first_payment` 보정(결제 기준일 없는 expired 허용 — 보호자 철회로 incomplete → expired).
2. **검증**: `supabase/checks/billing_phase2_verify.sql`의 W1~W7을 블록별로 실행(W5~W7은 `<회원 uuid>`를 실제 id로 바꿔 실행, 모두 rollback).
   - W1 새 컬럼 15행 / W2 열기 컬럼 모두 null / W3 새 테이블 RLS on·권한 없음·정책 0, RPC 5개 authenticated·anon 실행 불가·service_role 가능·security definer
   - W4 authenticated로 RPC·세션 테이블 → `42501` / W5 진행 중 주문 2건 → `23505` / W6 열린 세션 2개 → `23505` / W7 incomplete → expired 허용, 결제 기준일 없는 active는 `23514`
3. **API 배포**(`pocketq-api`): 이때는 `BILLING_CHECKOUT_ENABLED`를 넣지 않는다. 동작 변화는 `GET /api/billing/status`에 `checkoutAvailable: false`가 붙는 것뿐.
4. **웹 배포**(`pocketq-web`): 2단계 웹(설정·구독 신청 화면)은 `checkoutAvailable`이 false면 구독 신청 진입점을 그리지 않는다.

### 로컬에서 테스트 키로 시험하기

1. [토스페이먼츠 개발자센터](https://developers.tosspayments.com/my/api-keys) → API 키 → **API 개별 연동 키**의 테스트 키(`test_ck_…`, `test_sk_…`)를 확인한다(계약 전에도 회원가입만으로 테스트 상점 키가 있다 — 계약 전 테스트 키로 빌링 결제 승인까지 되는지는 **확인 필요**).
2. `apps/api/.env`(로컬 전용, 커밋 금지)에 넣는다. **셸에서 `.env`를 source하지 않는다.**
   ```
   BILLING_CHECKOUT_ENABLED=true
   TOSS_SECRET_KEY=<test_sk_…>
   TOSS_CLIENT_KEY=<test_ck_…>
   BILLING_ENCRYPTION_KEY=<아래 명령 출력>
   BILLING_WEB_ORIGIN=https://localhost:5173   # 로컬 웹 주소(개발 환경은 http도 허용)
   GUARDIAN_NOTIFIER=dev-outbox                # 보호자 링크가 apps/api/.dev-outbox/guardian-links.jsonl(gitignore)에 쌓인다
   ```
   암호화 키 생성: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`
3. 로컬(또는 개발용) Supabase에 1·2단계 SQL을 적용하고 열기 값을 넣는다(아래 "열기" SQL과 같다, 시각은 과거로).
4. 토스 테스트 환경: 카드 등록창의 본인인증 번호는 `000000`, 카드 번호는 앞 6자리(BIN)만 유효하면 등록된다. 오류 재현은 API 요청 헤더 `TossPayments-Test-Code: <오류 코드>`(서버 코드에는 이 헤더를 넣지 않았다 — 필요하면 별도 작업).
   출처: https://docs.tosspayments.com/guides/v2/billing/integration , https://docs.tosspayments.com/reference/using-api/authorization

### 결제 열기 (판매 시작일 직전, 오너)

> 2026-12-23 운영 DB 확인: `checkout_opens_at`은 이미 지난 2026-12-08이고 `paid_terms_version`·`refund_policy_version`은 테스트 값(`test-local`)이다. 결제를 열기 전에 아래 4단계 값으로 모두 바꾼다.

1. 약관 v1.2·개정 처리방침이 시행됐는지 확인(L1 §7.3 — 시행 전에는 결제·보호자 정보를 수집하지 않는다).
2. **`TRUST_PROXY_HOPS` 확인·설정(필수)**. 미설정이면 동의 증빙 IP가 프록시 IP로 남고 보호자 링크 IP 제한이 전원 공용이 된다(위 환경변수 표).
   - 홉 수 확인: Render 공식 문서에서 Web Service 앞단 프록시가 `X-Forwarded-For`를 몇 단계 붙이는지 확인한다(현재 **확인 필요** — 일반적으로 1).
   - 우선 `TRUST_PROXY_HOPS=1`로 3단계와 함께 배포한다.
   - 실측(4단계로 연 **직후, 공지 전**): 본인 기기 공인 IP(예: 검색창 "내 IP")를 확인 → 오너 테스트 계정으로 구독 신청 시작(start) 1회(카드 등록창은 닫아도 된다) →
     SQL Editor에서 `select ip from subscription_consents order by consented_at desc limit 1;`이 본인 공인 IP와 같은지 본다.
     Render 내부 주소(10.x 등)가 나오면 값을 1 올려 재배포하고 다시 확인한다. 맞을 때까지 공지하지 않는다(필요하면 5단계로 잠시 닫는다).
3. `pocketq-api` 환경변수: `TOSS_SECRET_KEY`/`TOSS_CLIENT_KEY`(계약 후 live 키면 `TOSS_LIVE_KEYS_ALLOWED=true`도), `BILLING_ENCRYPTION_KEY`, `BILLING_WEB_ORIGIN=https://pocketq.groundmoyo.com`, `BILLING_CHECKOUT_ENABLED=true` → 재배포. 키가 틀리면 서버는 정상 기동하고 결제만 닫히며 로그에 `[billing] … 결제를 닫습니다(이유: …)`가 남는다(키 값은 남지 않는다).
4. SQL Editor에서 고지 문구·버전·열 시각을 넣는다:
   ```sql
   update billing_settings set
     paid_terms_version   = '<약관 버전, 예 v1.2>',
     refund_policy_version = '<환불 정책 버전>',
     refund_notice        = '<결제 화면·보호자 화면에 보일 환불 기준 요약>',
     refund_policy_url    = '<환불 정책 전문 URL 또는 null>',
     checkout_opens_at    = '<판매 시작 시각>+09';   -- 이 시각부터 열린다
   ```
   서버가 60초 캐시하므로 **늦어도 60초 뒤** 반영된다. `GET /api/billing/status`의 `checkoutAvailable`이 true가 되는지 확인.
5. **긴급 닫기**: `update billing_settings set checkout_opens_at = null;`(60초 안에 닫힘) 또는 `BILLING_CHECKOUT_ENABLED`를 지우고 재배포. 닫혀도 이미 결제한 구독의 이용 권한은 그대로다(판정은 1단계 `getEntitlement`).

### 장애·운영 메모

- 응답 유실(타임아웃·토스 5xx)은 결제를 실패로 단정하지 않고 주문을 `unknown`으로 둔 뒤 토스 주문 조회로 확인한다. 같은 사용자가 다음에 미리보기·결제·재결제를 부르면 다시 조회하며, 생성 5분이 지나도 토스에 결제가 없으면 실패로 정리한다. 서버가 응답 직후 죽어 남은 주문의 주기적 대사는 3단계 범위다.
- 로그에 `운영 확인 필요`가 찍히면(토스는 승인인데 주문이 실패로 기록됨 등) Supabase에서 해당 `order_id`의 `payment_orders`·`payment_attempts`와 토스 개발자센터 결제 내역을 대조한다.

## 결제·구독 Phase 3-1 적용 (L1_BILLING §9 Phase 3 — 해지·카드 변경·결제내역·정기결제)

**오너만 적용한다.** 개발자는 파일만 만든다. 3단계 코드는 **정기결제·관리자 환불이 기본 닫힘**이다 — 이 절의 순서대로 적용해도 `BILLING_RENEWALS_ENABLED`·`CRON_SECRET`·`BILLING_ADMIN_TOKEN`을 넣기 전에는 청구도 환불도 일어나지 않는다. 계획: `.omc/plans/billing_phase3.md`(오너 결정 §11).

> **순서 고정: SQL 먼저, API 나중.** 3단계 API는 새 컬럼·RPC를 호출한다. SQL 없이 API만 배포하면 해지·카드 변경·결제내역이 실패하고, 결제가 열려 있으면 첫 결제 정산도 영향을 받는다. P0 → 스키마 → verify → API 배포 순으로 한다.

### 적용 순서

1. **P0 사전 점검**(스키마 적용 **전**): `supabase/checks/billing_phase3_verify.sql`의 P0 블록 실행. 같은 `(subscription_id, period_start)`에 failed가 아닌 주문이 2건 이상인 묶음 — **기대: 0행**. 1행 이상이면 멈추고 원인을 확인한다(스키마 파일도 같은 검사를 안에서 하고, 걸리면 `23505`로 전체 롤백한다).
2. **스키마**: `supabase/migrations/20261208000000_billing_phase3_schema.sql`을 SQL Editor에 붙여넣어 실행(한 트랜잭션, 재실행 안전). 1·2단계 파일은 고치지 않는다.
   - `payment_orders` 컬럼 7개(`payment_key`·`receipt_url`·`approved_amount`·`canceled_amount`·`last_checked_at`·`recheck_until`·`attention`), 상태에 `duplicate` 추가
   - **G2**: 1단계 제약 `payment_orders_subscription_period_key unique (subscription_id, period_start)`를 지우고 부분 고유 인덱스 `payment_orders_one_effective_per_period`(`where status not in ('failed','duplicate')`)로 교체 — past_due 재결제가 같은 기간을 다시 사는 것을 허용하되, 효력 있는 주문은 기간당 1건을 유지한다
   - `subscriptions` 컬럼 3개(`cancel_source`·`last_renewal_failed_at`·`refunded_at`)와 갱신 대상 인덱스, `billing_methods.deleted_at`, `billing_checkout_sessions.target_subscription_id`(카드 변경 세션 `kind = 'card_change'`, `consent_id` null 허용)
   - `billing_settings.renewals_enabled`(기본 `false`)·`renewal_dry_run`(기본 `true`) — **적용해도 정기결제는 시작되지 않는다**
   - 새 테이블 `billing_job_leases`·`payment_refunds`(RLS on, 권한은 service_role만), RPC 13개(service_role만 실행, security definer)
3. **검증**: 같은 파일의 V1~V10을 블록별로 실행하고 기대값과 비교한다(V5~V9는 `<회원 uuid>`를 **진행 중 구독이 없는 실제 회원 1명**의 id로 바꿔 실행, 모두 rollback. 오류가 나면 `rollback;`을 한 번 더 실행).
   - V1 새 컬럼 **14행** / V2 `renewals_enabled = false`, `renewal_dry_run = true` / V3 새 테이블 2개 `rls_on = true`·`auth_any = false`·`anon_any = false`·`policies = 0`, RPC 13행 모두 `auth_exec = false`·`anon_exec = false`·`service_exec = true`·`security_definer = true`, 제약 `payment_orders_subscription_period_key` 0행·인덱스 `payment_orders_one_effective_per_period` 1행
   - V4 authenticated로 RPC·새 테이블 → 각각 `42501` / V5 failed 주문과 같은 기간의 새 주문은 들어가고, 같은 기간에 paid가 있을 때 두 번째 효력 주문(`verify-p3-0003`)은 `23505`
   - V6 갱신 claim: `not_due`(결제일 01:00) → `claimed`(03:00) → `existing`(같은 주문) → 해지 뒤 `canceled`
   - V7 lease: `true` → `false` → `false`(잡은 사람이 아님) → `true` → `true` / V8 만료 스윕: 진행 중 주문이 있으면 0행 → 주문 정리 뒤 1행 → 재실행 0행
   - V9 해지 취소: 기간이 지나면 `period_ended`, 미성년·승인 동의 없음이면 `guardian_missing` / V10 `profiles_select_own` 1행
4. **환경변수**(`pocketq-api`, 이름만 — 값은 대시보드에만 넣는다, 저장소·채팅·로그 금지). `render.yaml`에 `sync: false`로 선언하지 않았다면 대시보드에서 직접 추가한다.

   | 변수 | 값 | 비고 |
   |---|---|---|
   | `CRON_SECRET` | 무작위 base64url 32바이트 | `/internal/billing/*` 호출 시크릿. 비우면 내부 엔드포인트는 503(닫힘). 생성: `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`. Cron Job에도 같은 값을 넣는다 |
   | `BILLING_ADMIN_TOKEN` | 무작위 값 | 관리자 환불의 `X-Admin-Token`. 비우면 관리자 API 닫힘(401) |
   | `BILLING_ADMIN_USER_IDS` | 오너 계정의 Supabase user id(쉼표 구분) | 비우면 관리자 API 닫힘. 토큰·허용 목록·관리자 JWT가 **모두** 있어야 환불된다 |
   | `BILLING_RENEWALS_ENABLED` | **설정하지 않음(= 닫힘)** | 정확히 `true`일 때만 켠다. 켜는 시점은 아래 "정기결제 켜기" |
   | `TRUST_PROXY_HOPS` | **필수 확인** — Render 홉 수(보통 `1`, 2단계 "결제 열기" 2단계와 같은 값) | `/internal/billing/*`·`/admin/billing/refund`는 인증 **실패**만 IP별로 센다(분당 30회·20회 초과 → 429). 올바른 시크릿·토큰 호출은 실패 횟수와 상관없이 막히지 않는다. 다만 미설정이면 `req.ip`가 Render 프록시 IP라 실패 카운터를 모든 호출자가 공유하고 로그·증빙 IP도 프록시 IP가 된다. **3단계 배포 전에 값이 들어 있는지 확인**한다 |

   정기결제가 실제로 청구하려면 기존 결제 env(`BILLING_CHECKOUT_ENABLED=true`·토스 키·`BILLING_ENCRYPTION_KEY`·`BILLING_WEB_ORIGIN`)도 유효해야 한다. 관리자 환불·카드 변경도 마찬가지다.
5. **API 배포**(`pocketq-api`): 이 시점에는 `BILLING_RENEWALS_ENABLED`를 넣지 않는다. 확인:
   - 로그인한 계정의 토큰으로 `GET /api/billing/subscription` → `200`, 구독이 없는 계정은 `provider: null`
   - `CRON_SECRET` 설정 후 `POST /internal/billing/tick` → `200`, `ran: true`, `renewals.enabled: false`(아래 "tick 호출 확인")
6. **웹 배포**(`pocketq-web`): 3-1 웹(구독 관리·해지·카드 변경·결제내역)이 완료된 뒤.

### tick 호출 확인

```bash
curl -sS -X POST -H "Authorization: Bearer $CRON_SECRET" https://pocketq-api.groundmoyo.com/internal/billing/tick
```

기대 응답(구독이 없을 때): `{"ran":true,"leaseHeld":false,"reconcile":{"checked":0,"fixed":0},"expired":0,"renewals":{"due":0,"charged":0,"failed":0,"unknown":0,"skipped":0,"dryRun":true,"enabled":false}}`. 시크릿이 틀리면 `401`(같은 IP에서 분당 30회를 넘게 틀리면 `429`), `CRON_SECRET` 미설정이면 `503`. 시크릿을 먼저 확인하므로 올바른 시크릿의 호출은 429를 받지 않는다. 같은 호출을 동시에 두 번 보내면 하나는 `{"ran":false,"leaseHeld":true,…}`를 받는다(정상). **셸에서 `.env`를 source하지 않는다**(`$CRON_SECRET`은 현재 셸에 직접 넣거나 대시보드 값을 붙여 넣는다).

### Render 유료 인스턴스 + Cron Job (오너, 12/30 전 — Q14 기한 12/11)

1. **`pocketq-api`를 유료 인스턴스로 바꾼다**(대시보드 → Settings → Instance Type). Free는 15분 동안 요청이 없으면 잠들어, 정기 작업 호출·카드 등록창 복귀 직후 confirm·토스 응답 대기가 콜드스타트(수십 초)에 걸린다. 가격·인스턴스 종류는 Render 요금 페이지에서 확인한다(**확인 필요**).
2. **Cron Job 생성**(대시보드 → New → Cron Job, 또는 `render.yaml` 끝의 주석 예시를 풀어 Blueprint로):
   - 이름 `pocketq-billing-tick`, 리전 `singapore`, 스케줄 `*/10 * * * *`(**UTC 기준**, 10분마다라 시차 영향 없음)
   - 명령: `curl -fsS --max-time 540 -X POST -H "Authorization: Bearer $CRON_SECRET" "$BILLING_TICK_URL"`
   - **결제 3-2a(오너 작업)**: 이미 만든 Cron Job이 `--max-time 120`이면 **540으로 바꾼다**. tick 한 번은 최대 약 530초 걸릴 수 있다(갱신 예산 480초, Apple 단계까지 전체 상한 530초 — 아래 "토스 호출 타임아웃"). 120초면 curl이 먼저 끊겨 Cron 실행이 실패로 보이지만, 서버 작업은 계속 돌고 lease·멱등 RPC 때문에 이중 청구는 생기지 않는다. Render Cron Job의 실행 시간 한도가 540초 이상인지 확인한다(**확인 필요**).
   - 환경변수 `CRON_SECRET`(= `pocketq-api`와 같은 값)·`BILLING_TICK_URL`(= `https://pocketq-api.groundmoyo.com/internal/billing/tick`)
   - 생성 뒤 Trigger Run으로 한 번 실행해 로그가 `"ran":true`인지 본다. Cron Job의 최소 과금·재시도 정책은 Render 문서에서 확인한다(**확인 필요**).
3. tick은 lease(TTL 10분)와 멱등 RPC로 중복·겹침 호출이 무해하다. 갱신은 tick 시작부터 **480초 예산**(`TICK_TIME_BUDGET_MS`)을 두고, `경과 + 95초(청구 1건 최악: 승인 65초 + 조회 30초) > 480초`면 새 청구를 시작하지 않는다(남은 구독은 claim 전이라 주문이 없고 다음 tick이 이어서 한다. 응답 `renewals.skipped`에 포함되고 `[billing-renewal] tick 시간 예산(480초) 초과` 경고가 남는다). tick 전체 상한은 **530초**(`TICK_HARD_LIMIT_MS`)다 — 갱신 뒤 Apple 단계는 `min(120초, 530초 - 경과)`만 쓰고, 남은 시간이 없으면 다음 tick으로 미룬다(`[billing-tick] tick 상한(530초) 도달` 경고). 보조 스케줄러(Supabase pg_cron + pg_net 1시간마다)는 선택이며, 플랜별 제공 여부를 확인한 뒤 같은 엔드포인트를 부르게 한다(**확인 필요**, 설정은 오너가 SQL Editor에서).
4. **알림**: 1차 채널은 Render 로그다. `pocketq-api` Logs 알림 규칙을 `[billing-alert]` 접두사로 걸고, **`"level":"critical"`이 들어간 줄은 즉시 알림**, `"level":"warn"`은 일일 확인으로 나눈다(3-2). 종류·level 전체 목록과 억제 규칙은 아래 "결제·구독 Phase 3-2 적용 > 운영 알림 목록"을 본다. 한 줄 JSON이고 키·토큰·빌링키·전체 이메일은 들어 있지 않다. 관리자 환불은 `[billing-admin]` 로그가 남는다.

### 정기결제 켜기 (오너, 1/27~28 dry-run → 1/29 실제 청구)

갱신 청구는 아래 **네 가지가 모두** 참일 때만 일어난다. 하나라도 아니면 `tick` 응답이 `renewals.enabled: false`, `due: 0`이다.

1. env `BILLING_RENEWALS_ENABLED=true`
2. env 결제 설정 유효(`BILLING_CHECKOUT_ENABLED=true`·토스 키·`BILLING_ENCRYPTION_KEY`·`BILLING_WEB_ORIGIN`)
3. DB `billing_settings.renewals_enabled = true`
4. DB `billing_settings.renewal_dry_run = false` (true면 dry-run: 대상만 세고 청구하지 않는다)

청구 시도 시각은 결제일 03:00 KST 이후다(`next_billing_at + 3시간`). 12/30 첫 결제자의 첫 갱신은 **1/30 03:00**이다. 12/29(최종 점검일)에 결제한 사람이 있으면 그 사람은 **1/29 03:00**이므로, 켜는 시점은 **가장 이른 대상의 03:00보다 앞**이어야 한다.

| 시점 | 작업 | 확인 |
|---|---|---|
| 12/29 | tick 연결(대사·만료만). 스위치는 모두 닫힘 | tick 응답 `renewals.enabled: false`, `reconcile`·`expired`가 숫자 |
| 1/27 | env `BILLING_RENEWALS_ENABLED=true` 추가 → 재배포. SQL Editor에서 `update billing_settings set renewals_enabled = true;`(**`renewal_dry_run`은 true 그대로**) | tick 응답 `renewals.enabled: true`, `dryRun: true`, `charged: 0`. Logs에 `[billing-renewal] dry-run 대상 구독 …` |
| 1/27~28 | dry-run 결과 검토. `due`는 **이미 청구 시각(결제일 03:00)이 지난 구독만** 센다 — 이날은 0일 수 있다. 예정 목록은 SQL로 직접 본다: `select id, next_billing_at, current_period_end, billing_anchor_day from subscriptions where provider = 'toss' and status = 'active' order by next_billing_at;` | 가장 이른 `next_billing_at`·금액(`plans.amount` 27,000원)이 기대와 일치, 해지 예약·past_due 구독은 목록에 없음 |
| 1/29(가장 이른 대상의 03:00 전) | `update billing_settings set renewal_dry_run = false;` → 60초 안에 반영 | 다음 tick 응답 `dryRun: false` |
| 첫 대상 03:00 이후 | **실시간 모니터링**(오너). tick 응답·Logs 확인 | `charged`가 대상 수와 같고 `failed`·`unknown` 0, 해당 사용자 `GET /api/billing/subscription`의 `nextBillingDate`가 한 달 뒤. 실패하면 `past_due`(결제일 24:00까지 이용)로 바뀌고 자동 재시도는 없다 |

주의: 갱신 실패 시 시스템 원인(NOT_FOUND 등)은 자동 재시도 없이 `past_due` + `[billing-alert] renewal_system_failure`다. 자동 재시도 여부는 결정 대기(DQ-8, 기한 1/8).

### 긴급 중지·롤백

- **갱신 즉시 중지**: SQL Editor에서 `update billing_settings set renewals_enabled = false;` — 서버 캐시 60초 안에 반영. 또는 env `BILLING_RENEWALS_ENABLED`를 지우고 재배포. 이미 claim된 주문은 대사가 조회로 마무리하며 재청구하지 않는다.
- **주의(env 결제 설정)**: `BILLING_CHECKOUT_ENABLED`를 지우면 구독 신청뿐 아니라 **갱신·카드 변경·관리자 환불·토스 조회가 모두 멈춘다**(토스 클라이언트를 만들지 않는다). 해지·결제내역 조회·만료 스윕은 계속 동작한다. 결제 신청만 막고 싶으면 `update billing_settings set checkout_opens_at = null;`을 쓴다(갱신은 영향 없음).
- **내부 작업 전체 중지**: `CRON_SECRET`을 지우고 재배포하면 `/internal/billing/*`가 503이 되어 대사·만료·갱신이 모두 멈춘다.
- **관리자 환불 닫기**: `BILLING_ADMIN_TOKEN` 또는 `BILLING_ADMIN_USER_IDS`를 지운다.
- **API 롤백**(2단계 코드로 되돌리기): SQL은 추가 위주라 2단계 코드가 새 컬럼을 무시하므로 안전하다. 단, 2단계 코드는 `duplicate` 상태를 모른다 — 먼저 `select count(*) from payment_orders where status = 'duplicate';`가 **0**인지 확인한다. 0이 아니면 해당 주문의 환불·정리를 끝낸 뒤 롤백한다.
- **G2 원복 SQL**(1단계 unique 제약 복원 — 2단계 코드로 되돌리고 같은 기간 이중 주문 방어를 DB에 다시 맡길 때만. 보통은 필요 없다):

  ```sql
  -- 사전 점검: 같은 (subscription_id, period_start) 행이 2건 이상이면 제약을 만들 수 없다 — 기대: 0행
  select subscription_id, period_start, count(*) as orders, array_agg(status) as statuses
  from payment_orders
  group by subscription_id, period_start
  having count(*) > 1;

  -- 0행일 때만 실행(past_due 재결제로 failed + paid가 같은 기간에 있으면 0행이 나오지 않는다 — 그 행은 오너 판단 없이 지우지 않는다)
  begin;
  drop index if exists payment_orders_one_effective_per_period;
  alter table payment_orders
    add constraint payment_orders_subscription_period_key unique (subscription_id, period_start);
  commit;
  ```

### 운영 규칙

- **`plans.amount`(월 27,000원)를 수정하지 않는다 — 가격 변경 절차가 생기기 전까지 금지(위험 R6).** 갱신 금액은 청구 시점의 `plans.amount`라, 값을 바꾸면 고지·재동의 없이 다음 갱신부터 새 금액이 청구된다. 가격을 바꿔야 하면 먼저 갱신을 멈추고(`renewals_enabled = false`) 고지·재동의 절차(L1 Q8)를 정한 뒤 진행한다.
- 관리자 환불은 UI 없이 `POST /admin/billing/refund`(`docs/API_SPEC.md` § 결제·구독 Phase 3-1)로만 한다. Q2 결정(관리자 수동 환불)으로 서버는 금액·청약철회 기간을 계산하지 않는다 — 접수부터 확인까지 아래 "결제·구독 Phase 3-3 적용 > 런북: 관리자 수동 환불(Q2)"을 따른다.
- **환불이 `unknown`(또는 `requested`)에 멈췄을 때** — 아래 "런북: 미확정 환불"(3-2에서 규칙이 바뀌었다: 30분 해제 → 같은 키 재전송)
- 로그에 `[billing-alert] paid_unapplied`가 찍히면(토스는 승인인데 주문 반영 실패) 해당 `order_id`를 `payment_orders`·`payment_attempts`와 토스 개발자센터 결제 내역으로 대조한다. `duplicate_paid`는 같은 기간 중복 승인이며 대사가 자동 전액 취소한다(`duplicate_refund_failed`면 수동 확인).

### 런북: 미확정 환불(`payment_refunds.status`가 `requested`·`unknown`) — 3-2 규칙

> 3-2에서 바뀌었다. 3-1의 "30분 뒤 해제(`UNRESOLVED_RELEASED`)"는 **없어졌다**. 늦게 반영되는 부분환불에 새 키로 다시 보내 과환불이 나던 구멍을 막기 위해, 서버가 **같은 Idempotency-Key로 다시 보낸다**(토스: 같은 키는 15일 동안 첫 결과를 재생하고, 처리 중이면 `409 IDEMPOTENT_REQUEST_PROCESSING`). 예전 `UNRESOLVED_RELEASED` 행은 그대로 두며, 일일 대조가 늦은 반영을 맞춘다.

미확정 환불은 그 주문의 잠금이다(`payment_refunds_one_open_per_order`) — 열려 있는 동안 같은 주문의 새 환불은 `409 refund_in_progress`다. 서버가 다음 순서로 정리한다.

1. **재전송**: tick(10분마다)이 생성 2분 뒤부터, 같은 키 관리자 재호출은 즉시 **같은 키·저장된 금액·저장된 사유**로 다시 보낸다(새 호출의 body는 쓰지 않는다).
   - 성공 → `done`(주문 `canceled`/`partial_canceled`, 권한 조정 포함). 단 `revoke_now`인데 **그 사이 갱신돼 주문이 지난 기간이 됐으면** 구독은 `refunded`로 바꾸지 않는다(`none`으로 낮춤, 3-3 — 아래 "런북: 관리자 수동 환불" 5번)
   - `409`·`429`·타임아웃·네트워크·"처리됐을 수 있음" 코드 → `unknown` 유지, 다음 재전송까지 **10분 → 30분 → 2시간 → 6시간 → 24시간**(`resend_count`·`next_check_at`)
   - 4xx 확정 거절 → 먼저 조회. 이미 취소돼 있으면 `done`, 아니면 `failed`(그 코드)
   - **같은 5xx 3회 연속**(`same_error_count`) → 조회해서 취소가 없으면 `failed`(`REPLAY_SERVER_ERROR`) + `[billing-alert] refund_replay_stuck`(critical) 1회
2. **최종 기한 14일**(멱등키 유효 15일보다 하루 짧게): 다시 보내지 않고 조회만 한다. 반영이 없으면 `failed`(`UNRESOLVED_EXPIRED`) + `[billing-alert] refund_unresolved_expired`(critical) 1회. 조회가 실패하면 `unknown`으로 두고 다음 tick이 조회만 다시 한다.
3. 같은 키 재호출과 tick이 동시에 정리해도 실제로 상태를 바꾼 쪽만 알린다. 중복 결제 자동 취소(`system:duplicate`)의 실패는 위 두 알림 대신 `duplicate_refund_failed` 1건만 남는다.
4. 토스 조회의 취소 합계는 `cancels[].cancelStatus`가 `DONE`(값이 없으면 DONE으로 본다)인 건만 더한다.

오너가 할 일:

- **`refund_replay_stuck`** 알림: 토스가 같은 키에 계속 5xx를 준 경우다. 토스 개발자센터에서 그 `orderId`의 취소 내역을 본다. **취소가 없으면 이때에만** 새 `idempotencyKey`로 `POST /admin/billing/refund`를 다시 보낸다. 취소가 있으면 새로 보내지 않는다 — 다음 날 일일 대조가 그 실패 행을 `done`(`LATE_REFUND_MATCHED`)으로 맞춘다.
- **`refund_unresolved_expired`** 알림: 14일 동안 결과를 확정하지 못한 경우다. **새 키로 다시 보내지 않는다**(키가 만료되면 토스가 새 요청으로 받아 과환불이 될 수 있다). 토스 개발자센터에서 취소가 없음을 확인하고, 고객 환불이 여전히 필요하면 토스 고객센터 확인 뒤 새 키로 보낸다. 취소가 늦게 나타나면 일일 대조가 `refund_landed_late`(warn)로 알리고 맞춘다 — 이때 권한 조정(`revoke_now` 등)은 자동으로 하지 않으므로 수동으로 확인한다.
- **`refund_landed_late`**·**`external_cancel_detected`**(warn): 일일 대조가 토스 쪽 취소(늦게 반영된 우리 요청·콘솔 취소)를 주문에 반영했다. 주문 금액·상태만 바뀌고 **구독은 그대로**다(DQ-11). 이용 권한을 바꿔야 하면 관리자 환불이 아니라 운영 판단으로 처리한다.
- 지금 열려 있는 환불 보기: `select id, payment_order_id, amount, status, resend_count, next_check_at, last_toss_code, same_error_count, requested_by, created_at from payment_refunds where status in ('requested','unknown') order by created_at;`
- 중복 결제 자동 취소가 실패하면(`duplicate_refund_failed`) 그 주문은 `attention = 'duplicate_refund_failed'`로 바뀌어 **다시 자동 시도·재알림하지 않는다**. 토스에서 확인한 뒤 관리자 환불을 `entitlementAction: "none"`(구독 불변 — 같은 기간의 다른 결제가 이용 기간을 이미 주고 있다)으로 보내 처리한다. `duplicate_refund_pending`은 같은 주문에 다른 환불이 진행 중이라는 뜻이며, 그 환불이 끝나면 다음 tick에 자동 취소가 다시 시도된다.

### 토스 호출 타임아웃·오류 처리 (결제 3-2a)

- **타임아웃(`tossHttpClient.ts`)**: 자동결제 승인·결제 취소·빌링키 발급·빌링키 삭제(·3-2 거래 조회)는 **65초**(`TOSS_LONG_TIMEOUT_MS`, 토스 문서: 승인·거래 조회 최대 60초), 결제 조회(GET)는 **30초**(`TOSS_LOOKUP_TIMEOUT_MS`). 새 env는 없다.
- **웹**: 브라우저 타임아웃은 첫 결제 확인(`checkout/confirm`) **180초**, 재결제(`retry`)·카드 변경 확인(`card/change/confirm`)·해지 취소(`cancel/undo`, 결제일 당일이면 즉시 갱신) **120초**, 그 밖의 요청 30초다. 화면 변화는 없다.
- **연쇄 값**:
  - 첫 결제 서버 최악 = 발급 65 + 승인 65 + 조회 30 = 160초 < 웹 180초
  - 재결제·해지 취소 즉시 갱신 최악 = 승인 65 + 조회 30 = 95초, 카드 변경 = 발급 65초 + 저장 < 웹 120초
  - tick: 갱신 예산 480초(마지막 청구 시작 ≤ 385초) → 전체 상한 530초(3-2 토스 일일 대조·Apple 포함) < Cron `--max-time 540` < lease TTL 600초
  - 하나를 바꾸면 나머지도 함께 본다.
- **"처리됐을 수 있음" 코드**: 결제 승인이 `DUPLICATED_ORDER_ID`·`ALREADY_PROCESSING_REQUEST`·`DUPLICATED_REQUEST`·`FORBIDDEN_CONSECUTIVE_REQUEST`·`IDEMPOTENT_REQUEST_PROCESSING`으로 거절되면 실패로 확정하지 않고 `unknown`으로 둔 뒤 주문 조회로 확정한다(조회 DONE이면 paid).
- **키 오류**: `UNAUTHORIZED_KEY`·`API_KEY_ACCESS_DENIED`·`INCORRECT_BASIC_AUTH_FORMAT`(시크릿 키 뒤 `:` 누락)은 우리 설정 문제로 분류한다.
- **빌링키 발급 중 409·429**: 카드 재등록 안내가 아니라 `502 billing_provider_error`(잠시 후 다시 시도)다.
- **빌링키 발급 `Idempotency-Key`**: `"iss_" + sha256hex(authKey)`. authKey 원문은 헤더·로그에 넣지 않는다. 같은 authKey 재요청을 토스가 재생하는지는 **확인 필요**(재생되지 않아도 동작은 이전과 같다 — 일회용 authKey 거절 → "카드를 다시 등록해 주세요").
- **빌링키 삭제**: 성공은 `200` + 빈 본문이다(이전에는 응답 해석 오류로 오탐 `orphan_billing_key` 알림이 났다). `404 NOT_FOUND_BILLING`은 이미 없는 것이라 성공(info 로그)으로 본다. 그 밖의 실패는 1초 뒤 1회 재시도하고, 그래도 실패하면 `[billing-alert] orphan_billing_key`를 남긴다.

### 토스 확인 필요 (코드가 가정한 값 — 실제 문서·테스트 키로 확인 후 이 목록을 갱신)

| # | 확인할 것 | 코드가 가정한 값 / 영향 |
|---|---|---|
| 1 | **빌링키 삭제 엔드포인트** | `DELETE /v1/billing/{billingKey}`(`tossHttpClient.ts`) — 토스 문서로 확인됨(성공 200 + 빈 본문). 404 `NOT_FOUND_BILLING`이 실제로 오는지는 테스트 키로 확인 |
| 2 | **authKey 재사용 시 오류 코드** | 서버는 같은 authKey 재발급이 4xx(409·429 제외)로 거절되면 `auth_failed`와 "카드를 다시 등록해 주세요"로 처리한다(코드 값에 의존하지 않음). fake 토스는 문서상 가장 가까운 `400 INVALID_BILL_KEY_REQUEST`(변형 `404 NOT_FOUND_BILLING`)를 쓴다 — 테스트 키로 실제 코드를 확인한다 |
| 3 | **결제 취소 `Idempotency-Key` 지원** | 토스 문서로 확인됨(모든 POST, 15일, 같은 응답 재생, 처리 중 409). 3-2부터 미확정 환불을 **같은 키로 재전송**한다. 같은 키에 body가 다를 때의 동작은 [확인 불가] — 서버는 항상 저장된 금액·사유를 그대로 보낸다 |
| 4 | 영수증 URL(`receipt.url`) 공개 범위·유효 기간 | 결제내역 `receiptUrl`로 그대로 노출한다 |
| 5 | 테스트 키로 빌링 갱신·거절 시나리오 재현(`TossPayments-Test-Code`) | 갱신 실패·past_due 실결제 시험의 가능 범위. 서버 코드는 이 헤더를 넣지 않는다 |
| 6 | 빌링 승인 호출 간 rate limit | 한 번에 최대 50건 순차 처리(`RENEWAL_BATCH_LIMIT`) |

## 결제·구독 Phase 3-2 적용 (L1_BILLING §9 3-2 — 웹훅·일일 전체 대조·갱신 켜기 감시)

**오너만 적용한다.** 계획: `.omc/plans/billing_phase3_2.md`, 토스 사실: `.omc/research/toss_billing_facts.md`. 3-2a 핫픽스(타임아웃 65/30초 등, 위 "토스 호출 타임아웃")가 먼저 배포돼 있어야 한다.

> **차단 조건 — SQL 먼저, API 나중(위험 R1).** 3-2 API는 카드 저장 때 `billing_methods.billing_key_fingerprint`를 함께 넣고, tick이 웹훅 재처리·지문 백필·재전송 기록·일일 대조 RPC를 부른다. SQL 없이 API를 배포하면: 카드 저장은 지문 없이 한 번 다시 넣는 **호환 경로**로 계속 되지만(`[billing] billing_methods.billing_key_fingerprint 컬럼이 없어…` 경고 1회), tick의 웹훅 유지·일일 대조·결제일 지연 알림 단계가 `job_failed`를 내고, 웹훅 저장은 500(토스가 재전송)이다. **SQL 적용 → verify → API 배포** 순서를 지킨다.

### 적용 순서

1. **스키마**: `supabase/migrations/20270105000000_billing_phase3_2.sql`을 SQL Editor에 붙여넣어 실행(한 트랜잭션, 재실행 안전). 이전 단계 파일은 고치지 않는다.
   - 새 테이블 `toss_webhook_events`·`billing_reconcile_reports`(RLS on, service_role만)
   - 새 컬럼: `billing_methods.billing_key_fingerprint`(부분 unique), `payment_refunds.resend_count`·`next_check_at`·`last_toss_code`·`last_toss_status`·`same_error_count`, `payment_orders.last_full_check_at`, `subscriptions.overdue_alerted_for`
   - RPC 9개(service_role만, security definer): `billing_record_toss_webhook`·`billing_finish_toss_webhook`·`billing_mark_method_deleted`·`billing_set_method_fingerprint`·`billing_note_refund_resend`·`billing_sync_external_cancel`·`billing_save_reconcile_report`·`billing_list_renewal_preview`(읽기 전용)·`billing_claim_overdue_alerts`
   - 적용해도 동작은 바뀌지 않는다(웹훅은 `TOSS_WEBHOOK_SECRET`이 있어야 열리고, 갱신은 기존 스위치 3중을 따른다).
2. **검증**: `supabase/checks/billing_phase3_2_verify.sql`의 V1~V8을 블록별로 실행해 기대값과 비교한다(V4~V8은 begin … rollback).
3. **환경변수**(`pocketq-api`, 이름만 — 값은 대시보드에만):

   | 변수 | 값 | 비고 |
   |---|---|---|
   | `TOSS_WEBHOOK_SECRET` | 개발자센터 **API 개별 키 > 보안 키**(테스트 MID 먼저, 그다음 라이브) | 비우면 `POST /api/billing/webhook`은 503(닫힘 — 토스가 최대 7회 재전송한다). **비밀** |
   | `TOSS_WEBHOOK_KEY_FORMAT` | 비움(처음) → 실수신 확인 뒤 `utf8` 또는 `hex` | 비우면 두 해석을 모두 시도하고 맞은 쪽을 `[toss-webhook] {…"variant":"hex"…}` 로그에 남긴다. 테스트 MID로 실제 수신을 본 뒤 그 값으로 고정한다(위험 R2) |

4. **API 배포** → 아래 "웹훅 등록" → "지문 백필 확인".
5. **Render Cron**: `--max-time 540`이 들어가 있는지 다시 확인한다(3-2a). 3-2의 토스 일일 대조는 tick 상한 530초 안에서 `min(150초, 남은 시간)`만 쓴다 — 별도 Cron은 필요 없다.

### 웹훅 등록 (오너, 1/26까지 — O-6)

1. 개발자센터 https://developers.tosspayments.com/my/webhooks → **웹훅 등록하기**. MID별로 한다(**테스트 MID 먼저**).
2. 이름 `pocketq-billing`, URL `https://pocketq-api.groundmoyo.com/api/billing/webhook`, 이벤트는 **`BILLING_DELETED`만** 고른다. 자동결제 승인·취소에는 웹훅이 오지 않으므로(토스 문서) 다른 이벤트는 고르지 않는다 — 와도 `ignored`로 저장만 한다.
3. 테스트 MID에서 테스트 빌링키를 하나 만들고 `DELETE /v1/billing/{billingKey}`(또는 개발자센터 삭제)로 지운다. 확인:
   - Render 로그 `[toss-webhook] {"type":"BILLING_DELETED","variant":"utf8|hex","inserted":true,…}` → 이 `variant`로 `TOSS_WEBHOOK_KEY_FORMAT`을 고정
   - `select dedupe_key, event_type, status, outcome, attempts, received_at from toss_webhook_events order by received_at desc limit 5;` → `processed` 또는 `ignored`(`not_found` — 우리 DB에 없는 키)
   - 401이 나면(로그 `[billing-alert] {"kind":"webhook_signature_invalid",…"code":"mismatch"}`) 보안 키를 다시 복사한다. `time_skew`면 서버 시계·지연을 본다.
   - **타임존 확인(QA MEDIUM-2)**: 실제 `tosspayments-webhook-transmission-time` 값의 형식을 개발자센터 전송 이력(또는 임시로 헤더 형식만 남긴 로그)으로 본다. 서버는 epoch 초(소수점 허용)·밀리초·ISO를 받고, **오프셋 없는 ISO는 KST(+09:00)로** 해석한다(서버 TZ와 무관 — Render는 UTC). 형식이 오프셋 없는 ISO인데 토스가 UTC 기준이라면 모든 웹훅이 `time_skew` 401이 된다 → 그때는 개발자에게 알린다(해석 기준을 UTC로 바꿔야 한다). 확인 결과(형식·기준)를 이 문서와 `.omc/research/toss_billing_facts.md`에 적는다.
4. 같은 절차를 라이브 MID에서 반복한다(라이브 웹훅·라이브 보안 키). **웹훅은 1/29 갱신 켜기의 차단 조건이 아니다** — 웹훅이 없어도 카드 삭제는 다음 갱신에서 `no_card`로 드러난다.

### 지문 백필 확인 (API 배포 뒤)

tick(10분마다)의 대사 단계가 지문이 빈 카드를 한 번에 100건씩 채운다. 다음이 **0**이 될 때까지 본다(보통 첫 tick 한두 번):

```sql
select count(*) as missing_fingerprint from billing_methods where billing_key_fingerprint is null;
```

`[billing-alert] fingerprint_conflict`가 나면(같은 지문이 다른 행에 있음) 개발자와 확인한다. 암호화 키(`BILLING_ENCRYPTION_KEY`)를 바꾸면 지문도 다시 계산해야 한다(위험 R7): `update billing_methods set billing_key_fingerprint = null;` 뒤 백필이 다시 채운다. 백필이 끝나기 전에 온 `BILLING_DELETED`는 `failed`(`pending_backfill`)로 남았다가 10분 뒤 자동 재처리된다.

### 갱신 켜기·감시 (1/26 ~ 1/31)

미리보기: `GET /internal/billing/renewal-preview?from=…&to=…`(CRON_SECRET, 읽기 전용, 기본 지금부터 72시간·최대 14일). claim과 같은 조건으로 `predicted`(`ok`·`no_card`·`guardian_missing`·`inflight`·`already_ordered`)를 내고, 사용자 id는 앞 4자만 보인다. 시각은 `Z`(UTC) ISO로 넣거나 `+`를 `%2B`로 인코딩한다.

```bash
curl -sS -H "Authorization: Bearer $CRON_SECRET" "https://pocketq-api.groundmoyo.com/internal/billing/renewal-preview?from=2027-01-28T15:00:00Z&to=2027-01-31T15:00:00Z"
```

| 시점 | 작업 | 확인 |
|---|---|---|
| ~1/26 | SQL 적용·verify, API 배포, 웹훅 등록(테스트 → 라이브), `TOSS_WEBHOOK_SECRET` 설정 | 지문 백필 0건 남음, 웹훅 수신 로그 |
| 1/27 | env `BILLING_RENEWALS_ENABLED=true`, `update billing_settings set renewals_enabled = true;`(**`renewal_dry_run`은 true 유지**) | preview `switches`: `envEnabled`·`configOk`·`dbEnabled` true, `dryRun` true, `charging` false |
| 1/27~28 | preview 목록을 SQL 기대값과 1:1로 대조(`select id, next_billing_at from subscriptions where provider='toss' and status='active' order by next_billing_at;`). `summary.amount` = `ok` 수 × 27,000원. `ok`가 아닌 항목은 원인 확인(`no_card` = 카드 삭제·교체 누락, `guardian_missing`, `inflight` = 진행 중 주문) | 일일 대조(`GET /internal/billing/reconcile-report`) 불일치 0 |
| 1/28 | 가장 이른 `attemptAt` 확인. **1/29 03:00이면 1/28 22:00까지** `update billing_settings set renewal_dry_run = false;` | preview `charging: true` |
| 1/30 03:00 이후 | tick 응답 `renewals.charged` = 그 시점 preview의 `ok` 수, `unknown` 0. 대상 사용자 `nextBillingDate`가 2/28 | `[billing-alert]` critical 0 |
| 결제일 12:00 KST | 결제가 반영되지 않은 active 구독이 있으면 `renewal_overdue`(critical, 결제일당 1회) | 0건 |
| 1/31 04:30 이후 | 첫 일일 대조 | `reconcile-report` 그날 `mismatches: 0` |

### 일일 전체 대조 (tick의 `toss_daily` 단계)

- 실행: KST **04:30 이후**, 마지막 성공에서 20시간+, 마지막 시도에서 30분+, lease `billing_toss_daily`(600초), 예산 `min(150초, tick 남은 시간)`. 갱신 뒤·Apple 앞에서 돈다.
- 창: 전일 KST 하루(마지막으로 끝까지 본 시각에서 1시간 겹침, 밀렸으면 최대 7일, 하루 단위). `/v1/transactions`(limit 1000, 최대 20페이지)는 **대상 찾기**에만 쓰고, 판정은 개별 결제 조회(`GET /v1/payments/orders/{orderId}`, 실행당 최대 60건·700ms 간격)로 한다.
- 429는 바로 멈추고 partial(30분 뒤 이어서), `INVALID_TRANSACTION_KEY`는 그 창을 1회 처음부터 다시 읽는다. partial이 3번 연속이면 `daily_reconcile_incomplete`.
- 자동 조치는 두 가지뿐이다: DB 미반영 승인 → 복구 RPC, 토스 쪽 추가 취소 → `billing_sync_external_cancel`(주문만 — 구독 불변). 나머지 불일치는 알림만 낸다. 진행 중 환불이 있는 주문은 취소 비교를 건너뛴다.
- 매 실행 `[billing-reconcile-daily] {…}` 로그(불일치 0건이어도)와 `billing_reconcile_reports` 1행(실행일 KST, 같은 날 재실행은 누적). 요약: `GET /internal/billing/reconcile-report`(최근 7일) 또는 `?date=YYYY-MM-DD`.

### 운영 알림 목록 (`[billing-alert]`, 3-2 기준)

한 줄 JSON `{"kind":…,"level":"critical|warn",…,"repeat":n?}`. **로그 알림 규칙: `[billing-alert]` + `"level":"critical"` → 즉시(메일·푸시), `"level":"warn"` → 일일 확인.**

억제(프로세스 메모리, 재시작하면 초기화): **식별자가 모두 같은** 알림만 묶는다 — 키 `kind|orderId|subscriptionId|userId|otid|code|step`(step = 작업·단계 이름). 사용자·거래·주문·작업이 하나라도 다르면 즉시 따로 나간다(서로 다른 사용자의 critical을 합치지 않는다). 같은 키는 즉시 → 10분 → 1시간 → 6시간 → 24시간 간격으로만 다시 나가고, 그 사이 억제한 건수는 다음 줄의 `repeat`. `job_failed`·`apple_api_error`·`webhook_signature_invalid`·`guardian_mail_failed`는 같은 키의 반복을 10분 창으로 모은다(tick 끝 요약 줄 `"detail":"억제된 같은 알림 요약 (단계)"` — 그 키의 식별자를 그대로 싣는다).

| level | 종류 | 뜻 / 할 일 |
|---|---|---|
| critical | `renewal_system_failure` | 갱신 실패가 우리 키·요청·응답 유실·미분류 코드(T3-b). past_due, 자동 재시도 없음(DQ-8) |
| critical | `renewal_billing_key_invalid` | 빌링키 무효(`INVALID_BILL_KEY_REQUEST`·`NOT_FOUND_BILLING`·`NOT_MATCHES_CUSTOMER_KEY`). past_due, 카드 재등록 필요 |
| critical | `renewal_overdue` | 결제일 KST 12:00이 지났는데 결제 미반영(`code` = 주문 상태 또는 `no_order`). 결제일당 1회 |
| critical | `renewal_missed`·`period_mismatch`·`paid_unapplied`·`amount_mismatch`·`duplicate_refund_failed` | 3-1과 같음 |
| critical | `refund_replay_stuck`·`refund_unresolved_expired` | 미확정 환불 런북 참고 |
| critical | `refund_revoke_downgraded` | (3-3) 미확정이던 `revoke_now` 환불이 갱신 뒤에 반영됐다 — 지난 기간 주문만 환불되고 구독은 갱신 기간 그대로(`none`으로 낮춤). "런북: 관리자 수동 환불" 5번 |
| critical | `toss_unknown_order`·`paid_without_toss`·`cancel_amount_mismatch`·`refund_ledger_mismatch`·`daily_reconcile_mismatch` | 일일 대조 불일치 — 토스 개발자센터와 `payment_orders`·`payment_refunds`를 대조 |
| critical | `webhook_processing_failed`·`fingerprint_conflict`·`job_failed` | 웹훅 처리 예외(10분 뒤 자동 재처리)·지문 충돌·정기 작업 단계 예외 |
| critical | `webhook_retry_exhausted` | 웹훅 재처리 20회(`TOSS_WEBHOOK_MAX_ATTEMPTS`) 소진 — 자동 재처리 중지. `select * from toss_webhook_events where status = 'failed' and attempts >= 20;`로 원인(백필 미완·DB 오류) 확인 |
| critical | `daily_reconcile_report_failed` | 일일 대조 보고서 저장 실패(대조 결과는 `[billing-reconcile-daily]` 로그에 먼저 남는다) |
| critical | Apple `apple_*`(아래 3A 목록 중 warn 제외) | 3A 런북 |
| critical | `guardian_notifier_config_invalid` | `GUARDIAN_NOTIFIER=ncp`인데 NCP 설정이 틀려 발송을 껐다(기동 시 1회, `code` = 이유: `access_key_missing`·`secret_key_missing`·`sender_address_missing`·`sender_address_invalid`·`sender_name_invalid`·`service_id_missing`·`service_id_invalid`·`api_url_legacy`·`api_url_invalid`). 보호자 동의 요청은 503. "보호자 동의 메일(NCP) 적용 > 알림과 대응" |
| critical | `guardian_mail_rejected` | NCP가 발송을 거부(`code` = `auth:Unauthorized` 인증·`auth:Forbidden` serviceId 권한·`rejected:NotFound` serviceId·경로·`rejected:InvalidParameter` 요청 오류·`rejected:ResourceQuotaExceeded` 월 한도 등). 다시 해도 같다 — 키·권한·발신 주소 확인. 사용자 id 없이 묶는다 |
| critical | `guardian_receipt_failed` | **보호자 동의 완료 메일(철회 링크) 발송 실패** — 동의는 기록됐지만 보호자에게 철회 수단이 가지 않았다(`user` 앞 4자). "런북: 승인 메일 실패" |
| critical | `credit_charge_failed` | 선불 크레딧(C1) 차감 RPC 실패로 **차감 없이 허용**했거나(DC-6, `step` = `credit_hold`·`credit_commit`·`credit_release`·`credit_chat_count`·`credit_precall`·`credit_charged_check`), 확정 전에 예약이 반환되고 잔액이 모자라 결과가 무료로 나갔다. 아래 "선불 크레딧 C1 적용" |
| critical | `credit_external_cancel` | (C2) 토스에서 직접 취소된 충전 결제(우리 환불 요청 없음, `code` = 차액). 크레딧은 자동 회수하지 않는다 — 관리자가 `/admin/billing/credits/adjust`로 회수·기록. 아래 "선불 크레딧 C2 적용" |
| critical | `credit_ledger_mismatch` | (C2) 충전 일일 대조의 원장 정합성 불일치(`code` = 계정/주문/차감 건수). `select credit_reconcile_report();`로 확인 |
| critical | `credit_refund_failed` | (C2) 충전 환불을 토스가 거절(회수한 크레딧은 되돌림) 또는 미확정 14일 초과(`code: resend_deadline`) — 상점관리자에서 확인 후 수동 처리 |
| critical | `credit_canceled_before_grant` | (C2) 지급 전 충전 주문이 토스에서 이미 `CANCELED`·`PARTIAL_CANCELED` — 지급 안 함, 주문 `failed`. `PARTIAL_CANCELED`면 남은 금액은 서버가 자동 취소(2026-12-20 오너 결정). 아래 "선불 크레딧 C2 적용" 7 |
| critical | `credit_auto_remainder_failed` | (C2) 남은 금액 자동 취소가 멈춤(`code` = 토스 오류 코드·`amount_changed`·`order_granted`) 또는 재전송 3회째에도 미확정(`code: retrying`, 계속 재시도). 아래 "선불 크레딧 C2 적용" 7 |
| warn | `credit_auto_remainder_done` | (C2) 지급 전 일부 취소된 결제의 남은 금액을 자동 취소함(`code` = 금액, 0이면 이미 전액 취소돼 있었음) |
| warn | `credit_auto_remainder_pending` | (C2) 끝나지 않은 토스 취소가 있어 남은 금액 자동 취소를 다음 tick으로 미룸. 계속되면 상점관리자에서 그 취소 확인 |
| critical | `credit_order_stuck` | (C2) 토스 상태가 24시간(오너 결정 2026-12-20) 넘게 미확정 — 주문 `failed`(`TOSS_NONTERMINAL_TIMEOUT`), 또는 키 모드가 바뀌어 승인 결과를 조회할 수 없는 `confirming`·`unknown` 주문을 `failed`(`code: TOSS_MODE_CHANGED`)로 닫음. 상점관리자(이전 키 포함)에서 그 결제 확인 |
| critical | `credit_refund_unclear` | (C2) 충전 환불을 토스가 4xx로 거절했는데 재조회로 결과를 확정할 수 없음(재조회 실패·`DONE`이 아닌 취소 있음·금액 애매) — 환불 `unknown` 유지(회수 예약 유지), 상점관리자에서 취소 내역 확인. 14일 넘으면 아래 "14일이 지난 미확정 충전 환불" |
| warn | `credit_paid_recovered` | (C2) 실패·만료로 닫힌 충전 주문이 토스에서 승인돼 있어 크레딧을 지급함(돈을 받았으므로). 사용자 문의 대비 확인 |
| warn | `credit_mode_mismatch` | (C2) 충전 주문의 키 모드(`code` = `주문->지금`)가 지금 일반결제 키와 달라 조회·취소를 건너뜀. 아래 "테스트 키 → 라이브 키 전환" |
| warn | `renewal_no_card`·`renewal_guardian_missing` | 카드 없음·보호자 동의 없음으로 past_due(사용자 조치 대기) |
| warn | `billing_key_deleted` | 사용 중 카드의 빌링키가 토스에서 삭제됨(구독 화면 `noticeCode: card_deleted`, 다음 갱신 no_card) |
| warn | `external_cancel_detected`·`refund_landed_late` | 토스 쪽 취소를 주문에 반영(권한은 수동 판단) |
| warn | `daily_reconcile_incomplete` | 일일 대조 partial 3회 연속(429·예산), 또는 `code: db_order_limit` — 창 안 DB 주문이 2000건 상한에 걸려 partial(잘린 채 끝내지 않는다) |
| warn | `tick_gap` | 직전 tick 종료가 30분 넘게 전 — Render Cron 상태 확인 |
| warn | `webhook_signature_invalid` | 서명 불일치·시각 초과(`code`) — 10분 집계. 계속되면 보안 키·`TOSS_WEBHOOK_KEY_FORMAT` 확인 |
| warn | `duplicate_paid`·`duplicate_refund_pending`·`orphan_billing_key` | 3-1과 같음(카드 변경 뒤 이전 빌링키 삭제 실패도 `orphan_billing_key`, `detail`로 구분) |
| warn | `apple_unbound_notification`·`apple_sandbox_not_allowed`·`apple_price_increase`·`apple_reconcile_drift` | 3A 런북 |
| critical | `guardian_identity_config_invalid` | (2026-12-24) 보호자 본인확인 조회가 포트원 인증 오류(401·403)·설정 없음으로 실패(`code` = `auth:401` 등). 보호자는 503을 받는다 — `PORTONE_API_SECRET`·`PORTONE_STORE_ID` 확인. 아래 "보호자 본인확인 적용" |
| warn | `guardian_identity_provider_failed` | (2026-12-24) 포트원 조회 일시 실패(`code` = `timeout`·`network`·`provider:5xx`·`invalid_response`) — 10분 집계. 보호자는 같은 본인인증으로 30분 안에 다시 시도할 수 있다. `invalid_response`가 계속되면 실 응답 모양(아래 "확인 필요" 3가지) 확인 |
| warn | `guardian_mail_failed` | 보호자 메일 일시 실패(`code` = `timeout`·`network`·`server`(5xx·빈도 제한 `ThrottlingExceeded`)·`invalid_response`, `step` = `consent_request`·`declined_receipt`) — 10분 집계. 학생은 503을 받고 다시 시도한다. 계속되면 NCP 상태 확인 |

`refund_unresolved_released`는 3-2에서 없어졌다(같은 키 재전송으로 대체).

### 토스 사실 (2026-11-29 공식 문서 확인, 코드 반영)

| 항목 | 사실 | 코드 |
|---|---|---|
| 빌링 웹훅 | 자동결제 승인·취소에는 웹훅이 없다. 빌링 관련은 `BILLING_DELETED`(data `billingKey`, `reason`)뿐 | 그 외 이벤트는 `ignored`로 저장만 |
| 서명 | `HMAC_SHA256(보안 키, 원문 + ":" + transmission-time)`, 헤더 `v1:` 값들(콤마) base64, 하나라도 맞으면 유효, 5분 넘게 차이 나면 거부 | 키 해석 utf8/hex [확인 불가] → 둘 다 시도, 시각은 epoch 초·밀리초·ISO |
| 중복 제거 | `eventId`(재시도해도 같음). transmission-id는 매번 바뀐다 | `evt:{eventId}`, 없으면 `body:{sha256}` |
| 재전송 | 10초 안 200 필요, 실패하면 7회(1·4·16·64·256·1024·4096분) | 저장 뒤 200, 처리는 5초 안(넘으면 tick 재처리) |
| 멱등키 | 모든 POST, 15일, 같은 응답 재생, 처리 중 `409 IDEMPOTENT_REQUEST_PROCESSING`. 같은 키·다른 body는 [확인 불가] | 환불 재전송 14일까지, 저장된 body 그대로 |
| 거래 조회 | `GET /v1/transactions` 커서(`startingAfter`), limit 최대 5000, 최대 60초, `INVALID_TRANSACTION_KEY`(400), 429 가능(수치 비공개) | limit 1000·65초·429 즉시 중단 |
| 빌링키 삭제 | `DELETE /v1/billing/{billingKey}` 200 + 빈 본문, 삭제하면 `BILLING_DELETED` | 카드 변경 뒤 이전 키 best-effort 삭제(O-4) |
| 테스트 rate limit | 테스트 환경 각 API 분당 100건 | 일일 대조 조회 700ms 간격(분당 ≤ 86) |

### 롤백

- 웹훅 닫기: `TOSS_WEBHOOK_SECRET`을 지운다(503 — 토스가 재전송하므로 다시 열면 따라잡는다).
- 일일 대조만 멈추기: 별도 스위치는 없다. 문제가 있으면 `CRON_SECRET`을 지워 tick 전체를 멈추거나 API를 3-2a로 되돌린다. SQL은 추가 위주라 3-2a 코드가 새 컬럼·테이블을 무시한다(지문 컬럼에 값이 있어도 무해).
- API를 3-2a로 되돌리면 미확정 환불 규칙이 30분 해제로 돌아간다 — 되돌리기 전에 `select count(*) from payment_refunds where status in ('requested','unknown') and resend_count > 0;`이 0인지 확인한다.

## 결제·구독 Phase 3-3 적용 (L1_BILLING §9 3-3 — Q2 관리자 수동 환불 정리)

**오너만 적용한다.** 계획: `.omc/plans/billing_phase3_3.md`("오너 결정" 절). Q2 결정(2026-11-29)으로 환불은 **관리자 수동 환불**이다 — 서버는 금액·청약철회 기간을 계산하지 않고, 사용자 환불 화면도 없다. 3-3은 아래 두 가드와 런북만 더한다.

- 관리자 해지 예약(환불 `keep_until_period_end`, `cancel_source = 'admin'`)은 사용자가 되돌릴 수 없다: 구독 관리 `actions.undoCancel = false`, `POST /api/billing/cancel/undo` → `409 cancel_not_undoable`
- `revoke_now`는 구독의 **현재 기간 주문**에만: 지난 기간 주문이면 `409 conflict`(`details.reason: "revoke_past_period"`), 환불 행·토스 호출 없음

### 적용 순서 (3-2 다음)

선행: 1단계 → 2단계 → 3-1(`20261208000000_billing_phase3_schema.sql`) → 3A(`20261215000000_billing_phase3a_apple.sql`) → 3-2(`20270105000000_billing_phase3_2.sql`) 적용 완료.

> **순서: API 배포(3-3) 먼저, SQL 바로 다음.** 3-3 API는 RPC를 부르기 전에 같은 판정을 서버에서 먼저 하므로 SQL 없이도 요청 단계의 두 가드(해지 취소 차단·지난 기간 `revoke_now` 거부)가 동작한다. 반대로 SQL을 먼저 적용하면 이전 API가 새 RPC 결과(`not_undoable`·`past_period`)를 모르는 응답으로 보고 500을 낸다(거절이라 데이터는 안전하지만 사용자에게 일반 오류가 보인다). SQL은 동시 요청까지 DB에서 막는 이중 안전장치다.
> **단, 적용 단계 가드(미확정 `revoke_now`가 갱신 뒤 반영될 때 `none`으로 낮춤)는 SQL에만 있다** — 환불 반영은 RPC 한 번이라 서버가 대신 막을 수 없다. 그래서 API 배포 직후 지체 없이 SQL을 적용한다. 적용 전에는 그 시점에 `unknown`·`requested`인 `revoke_now` 환불이 없는지 확인한다: `select count(*) from payment_refunds where status in ('requested','unknown') and entitlement_action = 'revoke_now';` → 0.

1. **API 배포**(`pocketq-api`, 3-3 코드).
2. **SQL**: `supabase/migrations/20270112000000_billing_phase3_3.sql`을 SQL Editor에 붙여넣어 실행(한 트랜잭션, 재실행 안전). 함수 3개만 `create or replace` — `billing_undo_cancel`(관리자 해지 예약이면 `not_undoable`), `billing_request_refund`(`revoke_now` + 지난 기간 주문이면 `past_period`), `billing_apply_refund`(`revoke_now` 환불을 `done`으로 반영하는 시점에 주문이 지난 기간이면 구독을 `refunded`로 바꾸지 않고 환불 행 `error_code = 'REVOKE_PAST_PERIOD_DOWNGRADED'`, 결과 `entitlement_downgraded = true`). 시그니처·security definer·service_role 전용 권한은 그대로다. 테이블·컬럼 변경 없음.
3. **검증**: `supabase/checks/billing_phase3_3_verify.sql` V1~V4(`<회원 uuid>`는 진행 중 구독이 없는 실제 회원 1명, V2~V4는 rollback).
   - V1 3행 모두 `auth_exec = false`·`anon_exec = false`·`service_exec = true`·`security_definer = true`·`has_guard = true`, authenticated 직접 실행은 `42501`
   - V2 ① `not_undoable` ② `cancel_scheduled`·`admin` ③ `restored` / V3 ① `past_period` ② `created` ③ `created` ④ `2`
   - V4 ① `created` ② `applied = true`·`entitlement_downgraded = true`·`subscription_status = active`·`order_status = canceled` ③ `active`·`2099-03-15`·`refunded_at` 비어 있음 ④ `done`·`REVOKE_PAST_PERIOD_DOWNGRADED`·`revoke_now` ⑤ `created` ⑥ `entitlement_downgraded = false`·`subscription_status = refunded`
4. 웹 변경은 없다(서버가 `actions.undoCancel`을 false로 내려 "구독 계속하기"가 보이지 않는다).

롤백: API를 3-2로 되돌려도 된다(3-3 SQL의 새 결과는 이전 API에서 500이지만 거절 방향이라 안전, `entitlement_downgraded` 필드는 무시된다). SQL을 되돌리려면 `20261208000000_billing_phase3_schema.sql`의 세 함수 정의(`billing_undo_cancel`·`billing_request_refund`·`billing_apply_refund`)와 그 revoke/grant 줄을 다시 실행한다.

### 런북: 관리자 수동 환불(Q2)

토스(웹) 결제만 다룬다. **Apple 결제는 이 절차를 쓰지 않는다** — 사용자에게 "환불은 Apple에 요청할 수 있어요"로 안내하고, 결과는 Apple 알림(`REFUND`)으로 자동 반영된다(3A 런북).

**12/29 최종 점검 때 확인**(오너): 운영 `pocketq-api`에 `BILLING_ADMIN_TOKEN`(무작위 값)과 `BILLING_ADMIN_USER_IDS`(오너 계정 Supabase user id)가 둘 다 들어 있는지, 아래 3번의 curl을 **존재하지 않는 orderId**로 보내 `404 order_not_found`가 오는지(인증 통과 확인 — 환불은 일어나지 않는다). 값은 대시보드에만 두고 저장소·채팅·로그에 남기지 않는다.

1. **접수**: 사용자가 고객 문의(이메일)로 환불을 요청한다. 보호자가 미성년 학생의 미동의 결제를 알려온 경우도 같은 절차다(L1 §4.5). 받을 것: 가입 이메일, 결제일(대략), 환불 사유. 본인 확인 방법은 **결정 필요**(기본안: 가입 이메일 주소에서 온 문의만 받는다).
2. **주문 찾기**(SQL Editor, 읽기 전용):

   ```sql
   -- 사용자의 토스 주문(최근순). current_period_end와 주문 period_end가 같으면 "현재 기간 주문"이다.
   select o.order_id, o.kind, o.status, o.amount, o.approved_amount, o.canceled_amount,
          o.paid_at, o.period_start, o.period_end,
          s.status as sub_status, s.cancel_source, s.current_period_end,
          (o.period_end = s.current_period_end) as is_current_period
     from payment_orders o
     join subscriptions s on s.id = o.subscription_id
    where o.user_id = (select id from auth.users where email = '<가입 이메일>')
    order by o.created_at desc
    limit 10;
   -- 진행 중 환불(있으면 새 환불은 409 refund_in_progress — 아래 "런북: 미확정 환불")
   select r.id, r.amount, r.status, r.entitlement_action, r.idempotency_key, r.created_at
     from payment_refunds r join payment_orders o on o.id = r.payment_order_id
    where o.order_id = '<orderId>' order by r.created_at desc;
   ```

   환불할 수 있는 주문은 `status`가 `paid`·`partial_canceled`·`duplicate`인 것뿐이다. 남은 금액 = `coalesce(approved_amount, amount) - canceled_amount`.
3. **금액 정하기**: 이용약관 v1.2 환불 조항(`billing_settings.refund_policy_url`이 가리키는 조항)에 따른다. 서버는 계산하지 않는다.

   | 경우 | 금액 | 비고 |
   |---|---|---|
   | (오너 입력 대기 — 약관 v1.2 환불 조항 확정 12/11) | | 예: 결제 후 N일 안·미사용 전액 등 |
   | (오너 입력 대기) | | |
   | 중복 결제(같은 기간 두 번 승인) | 중복분 전액 | 보통 대사가 자동 취소한다. 실패했을 때만 수동(`entitlementAction: "none"`) |

   `amount`를 빼면 남은 전액이다. 부분 환불은 `amount`에 원 단위 정수.
4. **`entitlementAction` 고르기**:

   | 값 | 구독에 일어나는 일 | 언제 |
   |---|---|---|
   | `revoke_now` | 즉시 `refunded` — 바로 AI 이용 중단, 다음 결제 없음 | 현재 기간 결제를 전액 환불하고 이용도 끝낼 때. **현재 기간 주문(`is_current_period = true`)에만 쓸 수 있다** — 지난 기간 주문이면 서버가 `409 conflict`(`revoke_past_period`)로 거부한다 |
   | `keep_until_period_end` | `active`·`past_due`면 해지 예약(`cancel_source = 'admin'`) — 기간 끝까지 이용, 다음 결제 없음. **사용자는 이 해지를 되돌릴 수 없다**(`cancel_not_undoable`) | 부분 환불하고 이번 기간은 쓰게 둘 때 |
   | `none` | 그대로(다음 결제도 그대로) | 지난 기간 주문 환불, 중복 결제 환불, 구독은 유지하고 돈만 돌려줄 때 |

5. **환불 요청**(값은 셸 변수로만 — 명령 기록에 남지 않게 `read -s`로 넣는다. `ADMIN_JWT`는 관리자 계정으로 로그인한 Supabase 세션의 access token, 보통 1시간 뒤 만료):

   ```bash
   read -s BILLING_ADMIN_TOKEN; read -s ADMIN_JWT; export BILLING_ADMIN_TOKEN ADMIN_JWT
   curl -sS -X POST https://pocketq-api.groundmoyo.com/admin/billing/refund \
     -H "X-Admin-Token: $BILLING_ADMIN_TOKEN" -H "Authorization: Bearer $ADMIN_JWT" \
     -H "Content-Type: application/json" \
     -d '{"orderId":"<orderId>","amount":<원 또는 이 줄에서 빼기>,"reason":"<사유 1~200자>","entitlementAction":"revoke_now","idempotencyKey":"rf_<orderId>_<yyyymmdd>_1"}'
   ```

   - **`idempotencyKey` 규칙**: `rf_<orderId>_<요청일 yyyymmdd>_<n>`(n은 그날 그 주문의 몇 번째 환불인지, 1부터). 허용 문자 `A-Z a-z 0-9 _ -`, 8~128자. **응답을 못 받았거나 `unknown`이면 같은 키로 다시 보낸다**(같은 키는 토스가 한 번만 처리한다 — 금액·사유·`entitlementAction`은 처음 저장한 값이 쓰인다). 새 키는 "런북: 미확정 환불"이 허락할 때(`refund_replay_stuck`)나 앞 환불이 `failed`로 끝난 뒤에만 n을 올려 쓴다.
   - **서버 판정 순서**(서버 사전 검사와 DB RPC가 같다): ① 같은 키로 이미 만든 환불이 있으면 그 환불을 이어 간다(완료면 그 결과, 미확정이면 같은 키 재전송 — 지금 body는 쓰지 않는다) ② 주문 없음 `404` ③ 환불할 수 없는 주문 상태 `409 conflict`("환불할 수 없는 주문") ④ `revoke_now` + 지난 기간 주문 `409 conflict`(`revoke_past_period`) ⑤ 그 주문에 미확정 환불 `409 refund_in_progress` ⑥ 금액 초과 `409 refund_exceeds_amount`. 그래서 ④가 ⑤보다 먼저 나온다 — `revoke_past_period`를 받고 `none`으로 바꿔 보냈는데 `refund_in_progress`가 오는 것은 정상이다.
   - 응답 `200 {"status":"done", ...}` → 끝. `orderStatus`(`canceled`/`partial_canceled`)·`subscriptionStatus`를 확인한다.
   - 응답 `200 {"status":"unknown"}`·타임아웃·5xx → 결과 미확정. 같은 키로 한 번 더 보내거나 그대로 두면 tick이 같은 키로 다시 보낸다 → 위 "런북: 미확정 환불".
   - `409 conflict`(`revoke_past_period`) → **같은 키로 다시 보내지 않는다**(같은 판정으로 또 거부된다 — 이 거부는 환불 행을 만들지 않는다). 2번 두 번째 SQL로 그 주문의 진행 중 환불을 먼저 본다.
     - 진행 중 환불이 **없으면** 4번 표대로 `entitlementAction`을 `none` 또는 `keep_until_period_end`로 바꿔 **새 키(n+1)** 로 보낸다.
     - 진행 중 환불(`requested`·`unknown`)이 **있으면** 새 키로 보내지 않는다(어차피 `409 refund_in_progress`). "런북: 미확정 환불"대로 그 환불이 끝나기를 기다리거나 그 환불의 **원래 키**로 다시 보낸다. 끝난 뒤에도 남은 금액 환불이 필요할 때만 새 키(n+1)로 보낸다.
   - `409 refund_in_progress` → 그 주문에 미확정 환불이 있다(위 2번 두 번째 SQL) — 미확정 환불 런북. `409 refund_exceeds_amount` → 남은 금액을 다시 계산. `502 billing_provider_error` → 토스 거절(`details.code`), 토스 개발자센터에서 결제 상태 확인.
   - **미확정이던 `revoke_now`가 갱신 뒤에 반영된 경우**(`[billing-alert] refund_revoke_downgraded`, critical): 요청 때는 현재 기간 주문이었는데 결과를 기다리는 사이 갱신 결제가 성공해 그 주문이 지난 기간이 됐다. 토스 환불은 이미 일어났을 수 있으므로 주문·환불 기록(`done`, `canceled_amount`)은 그대로 반영하지만, **구독은 `refunded`로 바꾸지 않는다**(`none`으로 낮춤, 환불 행 `error_code = 'REVOKE_PAST_PERIOD_DOWNGRADED'`, `entitlement_action`은 요청값 `revoke_now` 그대로). 사용자는 방금 결제한 갱신 기간을 그대로 쓴다. 이용도 끝내야 하면 **갱신 주문**(`is_current_period = true`)을 새 키로 `revoke_now` 환불한다(전액이면 그 기간 결제도 돌려준다). 그대로 둘 거면 할 일 없음 — 문의 회신에 "지난 결제분 환불, 이번 결제는 유지"로 알린다. 이 가드는 3-3 SQL이 적용돼 있어야 동작한다.
6. **확인 SQL**:

   ```sql
   select o.order_id, o.status, o.canceled_amount, s.status as sub_status, s.cancel_source, s.refunded_at, s.next_billing_at
     from payment_orders o join subscriptions s on s.id = o.subscription_id where o.order_id = '<orderId>';
   select status, amount, entitlement_action, toss_transaction_key is not null as has_tx, error_code, responded_at
     from payment_refunds where idempotency_key = 'rf_<orderId>_<yyyymmdd>_<n>';
   ```

   기대: 환불 `status = 'done'`, `has_tx = true`, 주문 `canceled_amount`가 늘고 전액이면 `canceled`·일부면 `partial_canceled`. 구독은 4번 표대로. 토스 개발자센터 결제 내역의 취소 금액과도 맞춘다.
7. **사용자에게 보이는 결과**(웹, 별도 안내 메일은 아직 없다 — Q7 구현 때. 처리 결과는 문의 회신으로 알린다):
   - `revoke_now`: 바로 AI 이용 불가. 배너·402·구독 관리에 "환불이 처리되어 Basic 이용이 끝났어요. 다시 구독하면 학습을 이어갈 수 있어요." 다시 구독하면 새 기준일로 바로 이용할 수 있다.
   - `keep_until_period_end`: 구독 관리에 "M월 D일까지 이용할 수 있고, 이후 결제는 진행되지 않아요." "구독 계속하기"는 보이지 않는다.
   - `none`: 구독 화면 변화 없음.
   - 결제내역: 전액 환불 주문은 "환불", 일부는 "부분 환불"(금액 표시는 아직 없다 — 3-3 보류).

### 런북: 회원 탈퇴 요청(빌링키 파기)

> 근거: L1_BILLING §7.1 "계정 삭제와 결제 기록(Q12)" — 빌링키는 계정 삭제 즉시 토스에서 삭제 요청하고 DB에서도 지운다. 결제·동의 기록은 사용자와 연결을 끊은 채(FK `on delete set null`) 법정 보관 기간(대금결제·계약 기록 5년)까지 분리 보관한다. 일반 회원 탈퇴 기능은 아직 없다 — 고객 문의로 받은 탈퇴 요청을 운영자가 이 순서대로 처리한다(최종 QA M-2, 2026-12-09). **순서를 바꾸지 않는다** — 특히 사용자를 먼저 지우면 빌링키를 복호화할 수 없게 된다(암호문 AAD가 `billing_key:<user id>`).
>
> 이미 있는 수단: 관리자 환불 `POST /admin/billing/refund`(위 "런북: 관리자 수동 환불"), 토스 웹훅 `BILLING_DELETED` 처리(지문으로 카드 행을 `deleted`로). **빌링키 삭제를 운영자가 부를 관리자 엔드포인트는 없다** — 서버의 `deleteBillingKeyWithRetry`는 카드 변경·첫 결제 정리 때만 쓰인다. 그래서 4번은 운영자가 토스 API를 직접 부른다.

1. **접수·본인 확인**: 가입 이메일, 탈퇴 사유(선택). 본인 확인은 관리자 환불과 같은 기본안(가입 이메일 주소에서 온 문의만 받는다 — **결정 필요**). 아래 SQL의 `<가입 이메일>`·`<user id>`는 SQL Editor에서만 쓰고 저장소·채팅·로그에 남기지 않는다.
2. **구독·카드 확인**(SQL Editor, 읽기 전용):

   ```sql
   -- user id
   select id, created_at from auth.users where email = '<가입 이메일>';
   -- 진행 중 구독(결제사 공통, 사용자당 최대 1개)과 지난 구독
   select id, provider, status, current_period_end, next_billing_at, cancel_source, billing_method_id, apple_original_transaction_id
     from subscriptions where user_id = '<user id>' order by created_at desc;
   -- 카드(빌링키) 행 전부 — 지난 카드(replaced)도 토스에 남아 있을 수 있다(카드 변경 때 best-effort 삭제, 실패면 orphan_billing_key)
   select id, status, deleted_at, card_company, card_number_masked,
          billing_key_fingerprint is not null as has_fingerprint,
          billing_key_encrypted like 'v1:%' as has_key
     from billing_methods where user_id = '<user id>' order by created_at;
   -- 미확정 주문·환불(있으면 끝날 때까지 기다린다 — 3번으로 넘어가지 않는다)
   select o.order_id, o.status from payment_orders o where o.user_id = '<user id>' and o.status in ('pending', 'unknown');
   select r.id, r.status from payment_refunds r join payment_orders o on o.id = r.payment_order_id
    where o.user_id = '<user id>' and r.status in ('requested', 'unknown');
   -- 열린 카드 등록 세션·대기 중 보호자 동의
   select id, kind, status from billing_checkout_sessions where user_id = '<user id>' and status in ('started', 'confirming', 'processing');
   select id, status from guardian_consents where user_id = '<user id>' and status = 'pending';
   ```

   - `has_fingerprint = false`인 카드 행이 있으면 **사용자를 지우기 전에** tick 지문 백필이 채울 때까지 기다린다(위 "지문 백필 확인"). 백필은 사용자 id로 복호화하므로 사용자를 지운 뒤에는 영원히 비고, 지문 빈 행이 하나라도 있으면 일치하지 않는 `BILLING_DELETED` 웹훅이 모두 `pending_backfill`로 재처리에 걸린다.
3. **구독 정리 — 결제사별**
   - **Apple 구독**(`provider = 'apple'`, 진행 중): 수풀잉은 Apple 구독을 해지할 수 없다. 사용자에게 "iPhone 설정 > Apple 계정 > 구독에서 수풀잉 구독을 해지해 주세요. 환불은 Apple에 요청할 수 있어요(reportaproblem.apple.com)"로 안내하고, 해지했다는 회신을 받은 뒤 진행한다(L1 §7.1). Apple 행·`apple_transactions`·`apple_subscription_bindings`는 DB에서 손대지 않는다(계정 삭제 때 `user_id`만 null — 바인딩 트리거가 허용). Apple 구독자는 카드 행이 없으면 4번을 건너뛴다.
   - **토스 구독**(`incomplete`·`active`·`cancel_scheduled`·`past_due`): 먼저 **환불 여부**를 정한다(이용약관 환불 조항, 위 "런북: 관리자 수동 환불" 3번).
     - 환불한다 → 관리자 환불(현재 기간 주문 `revoke_now` → 구독 `refunded`, 다음 결제 없음). `status = 'done'`을 확인한 뒤 4번.
     - 환불하지 않는다 → 탈퇴 즉시 이용과 다음 결제를 끝낸다(남은 기간은 탈퇴로 소멸 — 사용자에게 미리 알린다. 안내 문구는 **결정 필요**). 2번의 미확정 주문·환불이 **0건일 때만** 실행:

       ```sql
       update subscriptions
          set status = 'expired',
              next_billing_at = null,
              cancel_requested_at = coalesce(cancel_requested_at, now()),
              cancel_source = coalesce(cancel_source, 'admin')
        where user_id = '<user id>' and provider = 'toss'
          and status in ('incomplete', 'active', 'cancel_scheduled', 'past_due')
       returning id, status;
       ```

       이 행이 잠긴 동안 갱신 claim이 돌면 claim이 먼저 끝난다 — 갱신 직후라면 2번 미확정 주문 SQL을 다시 보고 새 주문이 생겼으면 환불 여부를 다시 정한다.
4. **토스 빌링키 삭제**(카드 행 중 `has_key = true`이고 `status`가 `active`·`replaced`인 것마다. `deleted` 행은 토스에서 이미 지워졌다 — 5번만 한다)
   - 운영자 PC에서 실행한다(Node 22, 저장소 밖 아무 폴더). 비밀값은 `read -s`로만 넣어 셸 기록·화면에 남기지 않고, 끝나면 `unset`한다. 스크립트는 빌링키 평문을 출력하지 않는다. 첫 줄을 실행하면 프롬프트 없이 입력을 네 번 기다린다 — 시크릿 키, 암호화 키, 암호문, user id 순서로 붙여 넣고 Enter(화면에 보이지 않는다).
   - `<암호문>`은 SQL Editor에서 `select billing_key_encrypted from billing_methods where id = '<카드 행 id>';`로 한 행씩 복사한다(복호화 키 없이는 쓸모없지만 채팅·문서에 붙이지 않는다). 시크릿 키·암호화 키는 Render `pocketq-api` 환경변수 `TOSS_SECRET_KEY`·`BILLING_ENCRYPTION_KEY`의 값이다.

```bash
# heredoc 끝 표시(JS)는 줄 맨 앞에 있어야 한다 — 이 블록을 그대로 복사해 붙인다.
read -s TOSS_SECRET_KEY; read -s BILLING_ENCRYPTION_KEY; read -s ENC; read -s USER_ID
export TOSS_SECRET_KEY BILLING_ENCRYPTION_KEY ENC USER_ID
node --input-type=module <<'JS'
import { createDecipheriv } from "node:crypto";
const { TOSS_SECRET_KEY: sk = "", BILLING_ENCRYPTION_KEY: k = "", ENC: enc = "", USER_ID: uid = "" } = process.env;
const key = Buffer.from(k.trim().replace(/-/g, "+").replace(/_/g, "/"), "base64");
if (key.length !== 32) throw new Error("암호화 키 길이 오류");
const [v, iv = "", tag = "", ct = ""] = enc.trim().split(":");
if (v !== "v1") throw new Error("암호문 형식 오류(v1:… 아님)");
const d = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
d.setAAD(Buffer.from(`billing_key:${uid.trim()}`, "utf8"));
d.setAuthTag(Buffer.from(tag, "base64url"));
const billingKey = Buffer.concat([d.update(Buffer.from(ct, "base64url")), d.final()]).toString("utf8");
const res = await fetch(`https://api.tosspayments.com/v1/billing/${encodeURIComponent(billingKey)}`, {
  method: "DELETE",
  headers: { Authorization: `Basic ${Buffer.from(`${sk.trim()}:`, "utf8").toString("base64")}` },
  signal: AbortSignal.timeout(65_000),
});
const body = (await res.text()).split(billingKey).join("[billingKey]");
console.log(`status=${res.status}`, res.ok ? "" : body.slice(0, 300));
JS
unset TOSS_SECRET_KEY BILLING_ENCRYPTION_KEY ENC USER_ID
```

   - `status=200` → 삭제됨. `status=404`이고 본문 코드가 `NOT_FOUND_BILLING` → 이미 없음(성공으로 본다).
   - 복호화 오류(`Unsupported state or unable to authenticate data`) → 키·암호문·user id가 서로 맞지 않는다. 값을 다시 확인한다. 끝까지 안 되면 진행을 멈추고 토스 고객센터에 빌링키 삭제 방법을 문의한다(개발자센터 화면에서 지울 수 있는지는 **확인 필요**).
   - 그 밖의 4xx·5xx·타임아웃 → 1분 뒤 한 번 더. 그래도 실패면 진행을 멈추고 토스에 문의한다(빌링키가 남은 채로 사용자를 지우지 않는다).
   - 삭제가 되면 토스가 `BILLING_DELETED` 웹훅을 보내고 서버가 지문으로 그 카드 행을 `deleted`로 바꾼다. 3번에서 구독을 먼저 끝냈으므로 `billing_key_deleted` 알림은 나오지 않아야 한다.
5. **DB 정리**(SQL Editor). 지우는 것은 빌링키 암호문뿐이다. `billing_methods` 행 자체는 `subscriptions`·`billing_checkout_sessions`가 `on delete restrict`로 가리키고 `billing_key_encrypted`가 `not null`이라 지우지 않고 값을 덮어쓴다:

   ```sql
   begin;
   -- 빌링키 파기: 암호문을 복호화할 수 없는 표시값으로 덮어쓴다. 지문(billing_key_fingerprint)은 null로 만들지 않는다 —
   -- 빌링키가 아닌 단방향 값이고, null이면 지문 백필·BILLING_DELETED 매칭이 계속 재처리에 걸린다(2번 주의).
   update billing_methods
      set billing_key_encrypted = 'purged:account_deleted',
          status = 'deleted',
          deleted_at = coalesce(deleted_at, now())
    where user_id = '<user id>'
   returning id, status, deleted_at;
   -- 열린 카드 등록 세션은 닫는다(행은 결제 동의·주문을 가리키므로 남긴다)
   update billing_checkout_sessions set status = 'expired'
    where user_id = '<user id>' and status in ('started', 'confirming', 'processing');
   -- 대기 중 보호자 동의 링크는 만료시킨다(행은 동의 증빙으로 남긴다)
   update guardian_consents set status = 'expired'
    where user_id = '<user id>' and status = 'pending';
   commit;
   ```

   **남기는 것**(손대지 않는다 — 계정 삭제 때 `user_id`만 null, 5년 보관 뒤 파기): `subscriptions`, `payment_orders`, `payment_attempts`, `payment_refunds`, `subscription_consents`(정기결제·연령 신고 증빙), `guardian_consents`(보호자 동의 증빙 — 암호화된 보호자 연락처 포함), `billing_methods`의 카드사·마스킹 번호·지문, `apple_transactions`, `apple_subscription_bindings`, `billing_checkout_sessions`. **지워지는 것**(사용자 삭제 시 FK `on delete cascade`): `profiles`(연령 신고·`customer_key`·체험 정보), `problems`와 그 아래 풀이·대화 등 학습 기록.
6. **사용자 삭제**: Supabase 대시보드 > Authentication > Users에서 그 사용자를 삭제한다. 확인:

   ```sql
   select count(*) from auth.users where id = '<user id>';                         -- 0
   select count(*) from billing_methods where user_id = '<user id>';               -- 0 (set null)
   select count(*) from billing_methods where billing_key_encrypted like 'v1:%' and user_id is null; -- 0 이어야 한다(남아 있으면 파기 누락)
   ```
7. **기록**: 처리 일시, 처리자, 구독 결제사·처리(환불/즉시 종료/Apple 안내), 토스 삭제 응답 상태, 남긴 기록 목록을 운영 기록에 남긴다. 이메일·user id 원문은 저장소에 쓰지 않는다(운영 기록 위치는 **결정 필요**). 사용자에게 처리 완료를 회신한다.

**확인 필요**
- 토스 개발자센터(상점관리자) 화면에서 빌링키를 직접 삭제할 수 있는지 — 되면 4번 스크립트 대신 쓸 수 있다.
- 사용자 삭제 뒤 Apple 알림(`DID_RENEW` 등)이 `user_id`가 null인 구독·바인딩에 오면 어떻게 처리·알림되는지 — 운영에서 한 번 관찰한다(해지 안내를 받고도 사용자가 해지하지 않은 경우).
- 5년 보관 뒤 파기하는 정기 절차·SQL은 아직 없다(L1 §7.1). 파기 시점 계산 기준(마지막 거래일·계약 종료일)도 정해야 한다.
- `billing_trial_backfill_audit`(Phase 1 백필 감사표)는 `user_id`를 FK 없이 가지고 있어 삭제 뒤에도 남는다 — 남길지 지울지.
- `payment_attempts.raw_response`에 남는 토스 응답 필드가 "결제 기록" 보관 범위 안인지(카드 마스킹 값 등) — 개인정보처리방침 개정 항목과 대조.
- 환불하지 않고 즉시 종료할 때 남은 기간 처리(소멸 vs 환불)를 이용약관 환불 조항이 어떻게 정하는지.

## 결제·구독 Phase 3A 적용 — Apple 인앱결제 서버 (L1_BILLING §6A·§9 3A)

**오너만 적용한다.** 3A 서버는 **기본 닫힘**이다 — `APPLE_IAP_SERVER_ENABLED`를 넣기 전에는 Apple API를 부르지 않고 `/api/billing/apple/*`는 403, 알림 수신은 503이다.
구매 버튼(eligibility)은 DB `billing_settings.apple_iap_enabled = true`까지 있어야 열리며, 이 스위치는 **App Store 승인 뒤**에 켠다(L1 :862). 계획: `.omc/plans/billing_phase3a.md`.

> **순서 고정: SQL 먼저, API 나중.** 3A API는 새 컬럼·RPC를 호출한다. 결제내역의 Apple 조회는 3A 컬럼이 없으면 빈 목록으로 대신하므로(토스 결제내역은 영향 없음) SQL 전에 API가 배포돼도 토스 경로는 깨지지 않지만,
> Apple 기능을 켜기 전에는 반드시 SQL을 적용한다.

### 오너 준비물(L1 :829)

1. Apple Developer Program, App Store Connect **유료 앱 계약·세금·계좌**.
2. 앱 레코드의 **Bundle ID**, **App Apple ID**(숫자).
3. 구독 그룹·자동 갱신 상품 **Product ID**(가격 등급은 Q23 — 27,000원과 다르면 보호자 동의 조건 처리(A11)가 추가로 필요). 상품 id는 아래 SQL로 넣는다.
4. **In-App Purchase 키(.p8)·Key ID·Issuer ID** — Render 환경변수로만. 저장소·채팅·로그에 붙여 넣지 않는다.
5. **Apple 루트 인증서**: https://www.apple.com/certificateauthority/ 에서 `AppleRootCA-G3.cer`를 받아 `apps/api/resources/apple-pki/`에 두고 커밋한다(공개 인증서, 비밀 아님).
   `shasum -a 256 apps/api/resources/apple-pki/AppleRootCA-G3.cer` 결과가 코드 고정 값
   `63343abfb89a6a03ebb57e9b3f5fa7be7c4f5c756f3017b3a8c488c3653e9179`(`src/infrastructure/payments/apple/appleRootCertificates.ts`)과 같은지 Apple 페이지의 지문으로도 확인한다.
   **개발 에이전트는 이 파일을 내려받지 않았다** — 파일이 없거나 지문이 다르면 서버는 Apple 기능을 닫고 `[billing] … 이유: root_cert_missing / root_cert_fingerprint_mismatch`와 `[billing-alert] apple_config_invalid`를 남긴다.
   (고정 값은 Apple 공개 지문을 옮긴 것이다. Apple 페이지 값과 다르면 상수를 고친다.)
6. 샌드박스 테스터 계정, 심사용 데모 계정(그 PocketQ user id를 `APPLE_SANDBOX_ALLOWED_USER_IDS`에).
7. App Store Connect 설정: Billing Grace Period 끔(Q27), 가족 공유 끔, 소개 혜택 미설정, Small Business Program 가입 여부(회계).

### 적용 순서

1. **P0 사전 점검**(스키마 적용 전): `supabase/checks/billing_phase3a_verify.sql`의 P0 — `select count(*) from subscriptions where provider = 'apple';` **기대: 0**. 0이 아니면 binding 백필이 먼저 필요하다(스키마 파일도 같은 검사를 하고 걸리면 전체 롤백).
2. **스키마**: `supabase/migrations/20261215000000_billing_phase3a_apple.sql`을 SQL Editor에서 실행(한 트랜잭션, 재실행 안전. 1·2·3단계 파일은 고치지 않는다).
   - 새 테이블 `apple_subscription_bindings`(otid → 사용자 연결, **다른 사용자로 바꾸는 UPDATE는 트리거가 거부**, 계정 삭제 시 user_id null만 허용) — RLS on, service_role만
   - `subscriptions` 컬럼 5개(`apple_synced_signed_at`·`apple_status_code`·`apple_grace_expires_at`·`apple_last_transaction_id`·`attention`), `cancel_source`에 `app_store`, Apple 행의 otid·결제사·사용자 재지정을 막는 트리거, 대사용 부분 인덱스
   - `apple_transactions` 컬럼 7개(`status`·`signed_date`·`transaction_reason`·`web_order_line_item_id`·`in_app_ownership_type`·`entitlement_note`·`updated_at`), 결제내역 인덱스. `price`는 원 단위(Apple milliunits ÷ 1000)
   - `apple_notifications` 컬럼 6개(`attempts`·`last_error`·`next_attempt_at`·`locked_until`·`source`·`outcome`), 상태에 `processing`
   - `subscription_consents.shown_display_price`·`apple_product_id`
   - RPC 4개(`billing_apple_record_notification`·`billing_apple_claim_notification`·`billing_apple_finish_notification`·`billing_apple_apply_snapshot`, service_role만, security definer)
3. **검증**: 같은 verify 파일의 V1~V9(`<회원 uuid>`·`<회원2 uuid>`를 진행 중 구독이 없는 실제 회원 2명으로 바꿔 실행, 모두 rollback).
   V1 Apple 테이블 3개 `rls_on=true`·권한 false·정책 0, 새 컬럼 22행 / V2 RPC 4행 `auth_exec=false`·`service_exec=true`·`security_definer=true`, authenticated 실행 `42501` /
   V3 binding 재지정 `P0001`, null로는 허용, null → 다른 사용자 `P0001` / V4 Apple 행 otid 변경 `P0001` / V5 `applied` → `applied` → `stale`, 거래 1·구독 1 /
   V6 토스 active 사용자 `other_provider_conflict` / V7 토스 incomplete → 토스 expired + Apple active / V8 알림 멱등·claim·TTL·시도 상한 / V9 `app_store` 허용·`profiles_select_own` 유지.
   (개발 단계에서 로컬 임시 Postgres에 1→2→3→3A를 두 번 적용하고 V1~V9 + 8스레드 동시 반영·토스/Apple 동시 생성 35/35 통과를 확인했다.)
4. **상품 id 넣기**(Product ID를 받은 뒤): `update plans set apple_product_id = '<App Store Connect Product ID>' where id = 'basic_monthly';`
5. **환경변수**(`pocketq-api`, 이름만 — 값은 대시보드에만):

   | 변수 | 값 | 비고 |
   |---|---|---|
   | `APPLE_IAP_SERVER_ENABLED` | `true`(켤 때) | 정확히 `true`일 때만 연다. 지우면 즉시 닫힘(재배포) |
   | `APPLE_BUNDLE_ID` | 앱 Bundle ID | |
   | `APPLE_APP_APPLE_ID` | App Apple ID(숫자) | Production을 받으면 필수(없으면 닫힘 `app_apple_id_missing`) |
   | `APPLE_IAP_KEY_ID`·`APPLE_IAP_ISSUER_ID` | App Store Connect 키 정보 | |
   | `APPLE_IAP_PRIVATE_KEY_BASE64` | `.p8` 파일 전체(헤더 포함)를 base64로: `base64 -i AuthKey_XXXX.p8 \| tr -d '\n'` | **비밀.** 로그·응답에 남지 않는다. EC 키가 아니면 닫힘 |
   | `APPLE_ACCEPTED_ENVIRONMENTS` | 심사 기간 `Production,Sandbox`, 승인 뒤 `Production` | 비우면 `Production`. Xcode·LocalTesting은 항상 거부 |
   | `APPLE_SANDBOX_ALLOWED_USER_IDS` | 심사·데모 계정 user id(쉼표 구분) | 이 사용자만 Sandbox 거래로 권한을 받고, 구매 자격 확인에서 DB 스위치·약관 시행일을 건너뛴다(DA-1 잠정) |
   | `APPLE_ONLINE_CHECKS` | 비움(= 켬) | 인증서 폐기(OCSP) 확인. Render에서 지연·실패가 잦으면 `false`(오너 판단, 위험 R-A2) |
   | `APPLE_ROOT_CERT_DIR` | 비움 | 기본 `apps/api/resources/apple-pki` |
   | `TRUST_PROXY_HOPS` | **필수** — Render 홉 수(보통 `1`, 결제 열기·3-1 절과 같은 값) | 알림 엔드포인트는 **실패(본문 오류·서명 검증 실패)만** IP별로 센다(분당 300회 초과 실패 → 429). 정상 Apple 알림은 세지도 막지도 않지만, 미설정이면 `req.ip`가 Render 프록시 IP라 실패 카운터·로그 IP를 모든 호출자가 공유한다. Apple 기능을 켜기 전에 값이 있는지 확인한다 |

6. **API 배포** 후 로그에 `apple_config_invalid`가 없는지 확인한다.
7. **App Store Server Notifications V2 URL**(App Store Connect > 앱 > App 정보): 운영·샌드박스 모두 `https://pocketq-api.groundmoyo.com/api/billing/apple/notifications`(Version 2).
8. **샌드박스 수신 확인**(관리자 3중 인증):

   ```bash
   curl -sS -X POST https://pocketq-api.groundmoyo.com/admin/billing/apple/test-notification \
     -H "X-Admin-Token: $BILLING_ADMIN_TOKEN" -H "Authorization: Bearer $ADMIN_JWT" \
     -H "Content-Type: application/json" -d '{"environment":"Sandbox"}'
   # → {"testNotificationToken":"..."}  잠시 뒤:
   curl -sS "https://pocketq-api.groundmoyo.com/admin/billing/apple/test-notification/<token>?environment=Sandbox" \
     -H "X-Admin-Token: $BILLING_ADMIN_TOKEN" -H "Authorization: Bearer $ADMIN_JWT"
   # → sendAttempts[].result = "SUCCESS", 서버 로그 "[apple-notify] TEST 알림 수신"
   ```

9. **구매 열기**: App Store 승인 뒤 `update billing_settings set apple_iap_enabled = true;`(서버 캐시 60초). 승인 전에는 false로 두고 심사 계정은 허용 목록으로 처리한다.

### Apple 대사(정기 작업)

별도 Cron이 필요 없다 — 기존 `POST /internal/billing/tick`(10분마다)의 마지막 단계에서 알림 재처리, 하루 한 번(KST 04:00 이후) 전체 재조회·알림 이력 채우기를 한다.
Apple 단계만 수동 실행: `curl -sS -X POST -H "Authorization: Bearer $CRON_SECRET" https://pocketq-api.groundmoyo.com/internal/billing/apple/reconcile`.
결과는 `billing_job_leases`의 `billing_apple_daily` 행(`last_result.succeededAt`·`synced`·`drift`·`historyRecorded`)에 남는다.

### 긴급 중지·롤백

- **구매만 막기**: `update billing_settings set apple_iap_enabled = false;` — 새 구매 버튼만 닫힌다. 이미 Apple이 청구한 거래 반영·알림 처리는 계속된다(청구된 거래를 버리지 않기 위해).
- **Apple 서버 기능 전체 중지**: env `APPLE_IAP_SERVER_ENABLED`를 지우고 재배포. 알림은 503 → Apple이 재전송하고, 다시 켠 뒤 일일 대사가 알림 이력으로 빠진 것을 채운다. 거래 POST는 403(앱은 finish하지 않고 나중에 다시 보낸다).
- **Sandbox 권한 끄기**: `APPLE_SANDBOX_ALLOWED_USER_IDS`를 비우거나 `APPLE_ACCEPTED_ENVIRONMENTS=Production`.
- **API 롤백**(3-1 코드로): 3A SQL은 추가 위주라 3-1 코드는 새 컬럼을 무시한다. 단, 3-1 코드는 `cancel_source = 'app_store'`를 모른다(구독 조회에서 null로 읽는다 — 동작에는 문제 없음). Apple 구독 행이 있으면 3-1 코드는 해지·카드 변경을 계속 409로 막는다.
- **SQL 원복은 권장하지 않는다**(binding이 계정 연결 불변성을 지킨다). 꼭 필요하면 트리거만 끈다: `drop trigger if exists apple_bindings_immutable on apple_subscription_bindings;` 등 — 오너 판단.

### 런북

- `apple_other_provider_conflict`·`apple_other_apple_subscription`: 사용자는 Apple 대금을 냈지만 권한은 하나만 받는다. 앱이 안내(Apple 환불 요청)를 보여 준다. 토스가 끝나면 일일 대사가 Apple 행을 자동으로 만든다.
- `apple_owned_by_other_user`·`apple_unbound_notification`: otid가 다른 계정에 묶였거나 연결할 계정을 못 찾음. 자동 재연결은 하지 않는다(트리거가 막는다). 사용자 문의 시 운영자가 확인한다.
- `apple_minor_without_guardian`: 미성년이 동의 없이(기기 설정 재구독 등) 구독. 권한은 유지되고 `subscriptions.attention = 'minor_without_guardian'`. 보호자 동의 요청을 안내한다. `apple_renewed_after_guardian_revoke`·`apple_price_increase`도 같은 대응.
- `apple_notification_failed`: 8회 재시도 실패. 일일 대사가 상태를 맞추는지 다음 날 확인한다.
- `apple_api_error` code 401·403: 키(`APPLE_IAP_*`)를 확인한다.

### Apple 확인 필요(코드가 가정한 값 — 운영 전에 확인 후 이 목록을 갱신)

- Apple 알림 재전송 정책(횟수·간격, 샌드박스 재전송 여부)과 알림 이력 조회 기간(코드는 최대 180일 전까지만 요청)·API 호출 한도.
- StoreKit 거래에 `appAccountToken`이 비는 경우(앱 밖 재구독 등) — 코드는 이미 연결된 otid만 허용(DA-2).
- OCSP 온라인 확인의 Render 지연·실패율(위험 R-A2).

## 보호자 동의 메일(NCP) 적용 (L1_BILLING §4.5·Q19 — NAVER Cloud SENS 메일)

만 19세 미만 학생의 보호자(법정대리인) 동의 안내 메일을 NAVER Cloud Platform(NCP) **Simple & Easy Notification Service(SENS)의 메일 v2 API**로 보낸다. NCP는 2026-09-17 Cloud Outbound Mailer를 SENS로 통합했고, 옛 API(`POST https://mail.apigw.ntruss.com/api/v1/mails`)는 통합 전 이관 프로젝트에만 한시 허용된다 — 신규 가입(2026-11-30)인 우리는 `POST https://sens.apigw.ntruss.com/mail/v2/services/{serviceId}/requests`만 쓴다(옛 API 지원은 코드에 남기지 않았다). 코드: `apps/api/src/infrastructure/notify/ncp/*`, `guardianMailTemplates.ts`, `guardianNotifier.ts`(`GUARDIAN_NOTIFIER=ncp`). 계획·오너 결정: `.omc/plans/guardian_mail_ncp.md`(D1~D8), API 전환 `.omc/plans/guardian_mail_sens_v2.md`(D1~D9), 문서 사실 `.omc/research/ncp_outbound_mailer_facts.md`.

- 메일 3종: ① 동의 요청(처음·재발송·정보 수정) ② 동의 완료(철회 링크) ③ 거절 안내. 철회 완료 메일·반송 웹훅·결제 메일(Q7)은 없다.
- 발신 `no-reply@groundmoyo.com`(발신 전용, 회신 주소 없음), 발신자 이름 "수풀잉", 정보성(`advertising: false`), 수신자 1명(`type: "TO"`, 이름 안 보냄). 금액·해지·환불은 메일에 없고 보호자 화면에서 안내한다(D4).
- 동의 요청 발송이 실패하면 학생은 `503 guardian_notifier_unavailable`을 받는다(자동 재시도 없음 — NCP에 멱등키가 없어 중복 발송을 피한다). **재발송·정보 수정이 실패하면 이전 링크와 이전 보호자 정보가 그대로 유효하다**(새 토큰은 발송 성공 뒤에만 저장, D3). 실패한 시도는 쿨다운·하루 5회에 세지 않는다.
- 동의 완료 메일이 실패해도 동의는 기록된다(응답 `revokeAvailable: false`) — 보호자에게 철회 링크가 가지 않았으므로 아래 "런북: 승인 메일 실패"로 오너가 처리한다(D5).
- 타임아웃 10초, 리다이렉트는 따라가지 않는다. 서명 v2(`POST /mail/v2/services/{serviceId}/requests\n{timestamp ms}\n{accessKey}` → HMAC-SHA256 → Base64). serviceId는 문서 예시대로 **인코딩하지 않고** 요청 URL과 서명에 같은 문자열을 쓴다. 성공은 202 `{requestId, requestCount, createDateTime}`. 서버 시각이 NCP와 5분 이상 차이 나면 거부되니 Render 시각은 따로 건드리지 않는다.

### 진행 상태 (2026-12-06)

| 단계 | 상태 |
|---|---|
| NCP 사업자 계정 가입 | 완료 |
| `groundmoyo.com` 도메인 인증(인증 토큰·SPF `include:email.ncloud.com`를 하이웍스 SPF와 합침·DKIM 호스트 `ncpcompubkr._domainkey`·DMARC `p=none`), DNS 검증 | **완료(2026-11-30)** |
| 서브 계정·정책(`NCP_SENS_MANAGER` 또는 `Execute/sendMessage`)·API 키 | 완료 |
| SENS 콘솔 프로젝트에서 메일 serviceId 확인 | 완료 (프로젝트 "supuling") |
| 콘솔 도메인 관리에서 SPF·DKIM **"사용"** 켜기 | **완료(2026-12-06)** — 안 켜면 Gmail이 거부한다(아래 3) |
| 로컬 env 설정·본인 주소 테스트 발송 | **완료(2026-12-06)** — Gmail 받은편지함, SPF·DKIM·DMARC 모두 PASS |
| 개인정보처리방침 처리 위탁 행(NAVER Cloud) 시행 | 남음 ("운영 적용 조건") |
| Render env + `GUARDIAN_NOTIFIER=ncp` | 남음 (아래 5) |

### 운영 적용 조건 (D8 — 지킬 것)

**개인정보처리방침의 처리 위탁 항목에 NAVER Cloud(보호자 동의 안내 메일 발송)가 시행되기 전에는 운영에서 `GUARDIAN_NOTIFIER=ncp`를 켜지 않는다.** 보호자 이메일 주소가 NCP로 넘어가기 때문이다. 처리방침(`apps/web/public/privacy.html`) 개정은 오너 작업이며 개정 공지·시행일을 지난 뒤 켠다. 그 전까지 운영은 `GUARDIAN_NOTIFIER`를 비워 두고(보호자 동의 요청 503), 테스트 발송은 로컬에서 오너 본인 주소로만 한다.

### 1. NCP 가입·SENS 메일 serviceId (오너)

1. NCP(ncloud.com) 가입·결제 수단 등록 — **완료**.
2. 콘솔 Services > Application Services > **Simple & Easy Notification Service(SENS)** 에서 프로젝트를 확인(없으면 생성)하고, 그 프로젝트의 **메일 서비스 ID(serviceId)** 를 복사한다. 형식은 `ncp:mail:kr:<숫자>:main`(예: `ncp:mail:kr:123456789012:main`). 이 값을 `NCP_MAIL_SERVICE_ID`에 넣는다(비밀은 아니지만 저장소에는 쓰지 않는다). 콘솔 화면의 정확한 위치는 문서로 확인하지 못했다 — 프로젝트 상세의 서비스 ID 항목을 찾는다.
3. 월 한도를 넘기면 429 `ResourceQuotaExceeded`(→ `rejected:ResourceQuotaExceeded`). 1,000건 초과 단가·한도는 콘솔 요금 안내를 확인한다.

### 2. 서브 계정 최소 권한 키 (오너)

메인 계정 키를 쓰지 않는다.

1. 콘솔 Sub Account에서 서브 계정(예: `pocketq-mailer`)을 만들고 **API Gateway 접근(Access Key)만** 허용한다(콘솔 로그인 불필요).
2. 정책: 관리형 정책 **`NCP_SENS_MANAGER`** 를 붙인다(메일만 따로 주는 관리형 정책은 없다). 더 줄이려면 SENS 액션 **`Execute/sendMessage`** 만 허용하는 커스텀 정책을 만들어 붙인다. 권한이 없거나 serviceId에 권한이 없으면 403 `Forbidden`(→ `auth:Forbidden`).
3. 가능하면 접근 허용 IP를 Render 아웃바운드 IP로 제한한다(Render 대시보드에서 아웃바운드 IP를 확인할 수 있을 때만 — 모르면 제한하지 않는다).
4. 그 서브 계정의 Access Key·Secret Key를 발급해 로컬 `apps/api/.env`와 **Render 대시보드에만** `NCP_ACCESS_KEY`·`NCP_SECRET_KEY`로 넣는다(저장소·채팅·스크린샷 금지).

### 3. 발신 도메인 `groundmoyo.com` 인증 — SPF·DKIM·DMARC (오너) — **완료(2026-11-30)**

넣은 값(기록용 — 바꿀 때만 다시 본다):

- **인증 토큰**: NCP 콘솔이 준 TXT — 넣고 검증 완료.
- **SPF**: `groundmoyo.com` TXT 하나에 하이웍스 include와 **`include:email.ncloud.com`을 합쳤다**(SPF 레코드는 한 도메인에 하나만 — 둘이면 둘 다 무효). 다른 발송 서비스를 더할 때도 같은 줄에 합치고, include DNS 조회 10회 한도를 넘기지 않는다.
- **DKIM**: 호스트 `ncpcompubkr._domainkey`(= `ncpcompubkr._domainkey.groundmoyo.com`) TXT, NCP가 준 공개키 그대로.
- **DMARC**: `_dmarc.groundmoyo.com` TXT `p=none`. 1~2주 보고서·테스트 결과를 본 뒤 `p=quarantine`으로 올린다(하이웍스 메일에도 영향 — 올리기 전에 하이웍스 발송도 SPF/DKIM PASS인지 확인).
- NCP 콘솔 인증 상태 완료, DNS 검증 완료.
- **콘솔에서 SPF·DKIM을 "사용"으로 켜야 한다(2026-12-06 확인).** SENS > Mail > 도메인 관리 > `groundmoyo.com` 펼치기 > "SPF / DKIM 인증"에서 두 줄 모두 "사용 중"이어야 한다. 도메인 인증·DNS가 다 맞아도 이게 꺼져 있으면 NCP가 DKIM 서명 없이 보내고, Gmail이 거부한다. 이때 API는 202로 접수되지만 콘솔 발송 내역은 **발송실패**, 실패 사유는 `Email rejected due to authentication policy violation (SPF, DKIM, DMARC).`로 나온다(2026-12-04 첫 테스트에서 실제 발생).

### 4. 테스트 발송 (오너, 로컬)

1. 로컬 `apps/api/.env`에만 `GUARDIAN_NOTIFIER=ncp`, `NCP_ACCESS_KEY`, `NCP_SECRET_KEY`, `NCP_MAIL_SENDER_ADDRESS=no-reply@groundmoyo.com`, `NCP_MAIL_SERVICE_ID=<1에서 복사한 값>`을 넣고 API를 재시작한다(결제 Phase 2 로컬 시험 설정은 위 "로컬에서 테스트 키로 시험하기"와 같다). `NCP_MAIL_API_URL`(옛 이름)이 남아 있으면 지운다. `NCP_MAIL_API_BASE_URL`은 비워 둔다.
2. 기동 로그에 `[guardianNotifier] GUARDIAN_NOTIFIER=ncp이지만 설정이 올바르지 않아` 경고와 `guardian_notifier_config_invalid`가 없는지 본다(있으면 `이유:` 코드대로 7의 표를 보고 고친다).
3. 미성년 신고한 테스트 계정으로 보호자 이메일에 **오너 본인 주소**를 넣어 동의 요청을 보낸다 → 로그 `[guardianNotifier] NCP에 동의 요청 메일 발송을 요청했습니다(수신 마스킹, requestId …)`.
4. 받은편지함·**스팸함**을 확인한다. Gmail이면 "원본 보기"에서 `SPF: PASS`, `DKIM: PASS`, `DMARC: PASS`를 확인한다. 스팸함에 있거나 FAIL이면 3의 DNS 값을 다시 본다.
5. 메일의 버튼과 원문 주소가 모두 열리는지, 만료 시각이 한국 시간으로 맞는지 본다. 승인까지 해서 동의 완료 메일(철회 링크)도 받는다. 거절 메일은 다른 테스트 계정으로 확인한다.
6. 끝나면 로컬 `.env`에서 키를 지우거나 그대로 로컬에만 둔다.

#### 테스트 결과 (2026-12-06)

- 일회성 스크립트로 같은 발송 코드(`createNcpMailClient` + 동의 요청 메일 양식, 제목 앞 `[테스트]`, 링크는 동작하지 않는 예시 주소)를 오너 본인 Gmail로 보냈다. DB 기록 없음.
- 1차(12-04): 202 접수 → 콘솔 **발송실패**(인증 정책 위반). 원인은 콘솔 SPF·DKIM "사용" 미설정(위 3).
- 2차(12-06, SPF·DKIM "사용" 켠 뒤): 202 접수 → Gmail **받은편지함** 도착, "원본 보기" `SPF: PASS`·`DKIM: PASS`·`DMARC: PASS`.
- 확인 포인트: **202 접수는 도착을 뜻하지 않는다** — 실패는 콘솔 SENS > Mail > 발송 내역(요청별 목록 → 메일별 목록보기 → 발송 실패 사유)에서만 보인다. 앱은 접수까지만 알 수 있다.
- 남은 확인: 앱 화면을 거친 실제 흐름(위 3·5 — 버튼 링크·만료 시각·승인/거절 메일).

#### 401/403이 나올 때 (`auth:Unauthorized`·`auth:Forbidden`)

순서대로 확인한다.

1. **키**: `NCP_ACCESS_KEY`·`NCP_SECRET_KEY`가 같은 서브 계정의 한 쌍인지, 앞뒤 공백·줄바꿈이 섞이지 않았는지, 키가 활성 상태인지. 서버 시각이 5분 이상 틀리지 않은지.
2. **serviceId**: `NCP_MAIL_SERVICE_ID`가 SENS 콘솔 프로젝트의 **메일** serviceId(`ncp:mail:…`)인지(SMS·푸시 serviceId 아님), 키를 만든 계정의 프로젝트인지.
3. **정책**: 서브 계정에 `NCP_SENS_MANAGER`(또는 `Execute/sendMessage` 커스텀 정책)가 붙어 있는지. 403 `Forbidden`은 대개 serviceId 권한 문제다.
4. serviceId 인코딩은 원인이 아니다 — 2026-12-04·12-06 실발송에서 **인코딩하지 않은 serviceId로 202 접수가 확인됐다**. 위가 모두 맞는데도 401이 계속되면 로그의 `code`·시각을 적어 **개발자에게 알린다**.

### 5. 운영 적용 (오너 — "운영 적용 조건"을 만족한 뒤)

1. Render `pocketq-api` Environment에 `NCP_ACCESS_KEY`·`NCP_SECRET_KEY`·`NCP_MAIL_SENDER_ADDRESS=no-reply@groundmoyo.com`·`NCP_MAIL_SERVICE_ID`를 넣고 마지막에 `GUARDIAN_NOTIFIER=ncp`로 저장 → 재배포.
   운영에서는 `NCP_MAIL_API_BASE_URL`을 넣지 않는다(비워 기본값 `https://sens.apigw.ntruss.com` 사용 — 인증 헤더가 다른 주소로 가지 않게). 옛 `NCP_MAIL_API_URL`이 있으면 지운다(남아 있으면 `api_url_legacy`로 발송이 꺼진다).
2. 로그에 `guardian_notifier_config_invalid`가 없는지 확인한다.
3. 운영에서 오너 본인 주소로 1회 동의 요청을 보내 수신·인증 헤더를 다시 확인한다.

### 6. 키 교체·원복

- **키 교체**: 같은 서브 계정에서 새 키 발급 → Render의 `NCP_ACCESS_KEY`·`NCP_SECRET_KEY` 교체 → 재배포 → 본인 주소로 1회 발송 확인 → 콘솔에서 이전 키 비활성화·삭제. 키가 유출됐다고 의심되면 먼저 이전 키를 비활성화한다(그동안 발송은 401 `Unauthorized` → 503).
- **원복(발송 끄기)**: `GUARDIAN_NOTIFIER`를 지우고 재배포. 새 동의 요청은 503이 되고, 이미 보낸 동의 링크·승인·철회 링크는 계속 동작한다(DB만 쓴다). 코드 되돌림은 필요 없다.
  단, 원복 중에 이미 보낸 동의 링크로 보호자가 승인하면 동의는 기록되지만 동의 완료(철회 링크) 메일이 나가지 못해 critical `guardian_receipt_failed`가 난다 — 아래 "런북: 승인 메일(동의 완료·철회 링크) 실패"를 따른다.

### 7. 알림과 대응 (`[billing-alert]`, 위 "운영 알림 목록"에도 있음)

오류 응답의 `message`·`detail`·`fieldErrors`(수신 주소가 담길 수 있음)는 버리고, `error.errorCode`(영문 코드)만 `code`에 남긴다.

| level | 종류 | 대응 |
|---|---|---|
| critical | `guardian_notifier_config_invalid` | 기동 시 1회. `code` 이유대로 env를 고친다(`access_key_missing`·`secret_key_missing`·`sender_address_missing`·`sender_address_invalid`·`sender_name_invalid`(69바이트 초과·줄바꿈)·`service_id_missing`(`NCP_MAIL_SERVICE_ID` 비어 있음)·`service_id_invalid`(`ncp:mail:<리전>:<숫자>:<이름>` 형식 아님)·`api_url_legacy`(옛 `NCP_MAIL_API_URL`이 남아 있음 — 지운다)·`api_url_invalid`(`NCP_MAIL_API_BASE_URL`이 https 호스트만이 아님)). 고치기 전까지 보호자 동의 요청은 503 |
| critical | `guardian_mail_rejected` | `code`: `auth:Unauthorized`(키·서명 — 4의 "401/403이 나올 때"), `auth:Forbidden`(서브 계정 정책·serviceId 권한), `rejected:NotFound`(serviceId·경로 — `NCP_MAIL_SERVICE_ID` 확인), `rejected:InvalidParameter`(요청 형식 — 발신 주소·도메인 인증 확인), `rejected:ContentTooLarge`(본문 500KB 초과 — 개발자에게), `rejected:ResourceQuotaExceeded`(월 발송 한도 — 콘솔에서 한도 확인). 다시 해도 같으니 고칠 때까지 동의 요청은 503. 급하면 6의 "원복" |
| critical | `guardian_receipt_failed` | 아래 런북 |
| warn | `guardian_mail_failed` | `code`: `timeout`·`network`·`server`(NCP 5xx `InternalServerError`, 빈도 제한 429 `ThrottlingExceeded`)·`invalid_response`(2xx인데 `requestId`가 없음 — 실제로는 발송됐을 수 있다). 학생이 다시 누르면 된다(자동 재시도는 하지 않는다). 10분 집계가 계속 쌓이면 NCP 상태 페이지를 확인한다. `step: declined_receipt`는 거절 안내 메일 실패(조치 불필요) |

### 런북: 승인 메일(동의 완료·철회 링크) 실패 — `guardian_receipt_failed` (오너 수동 대응, D5)

동의는 기록됐고 학생은 결제할 수 있지만, 보호자는 철회 링크를 받지 못했다(L1 §4.5 철회 수단). 재발송 기능은 없다. 보호자 화면은 "동의 완료 안내 메일의 철회 링크를 이용해 주세요"라고 안내하므로 보호자가 메일을 찾지 못해 문의할 수 있다.

1. 알림의 `user`(앞 4자)와 시각으로 행을 찾는다(Supabase SQL Editor):
   ```sql
   select id, user_id, guardian_name, guardian_contact_masked, decided_at, revoke_token_hash is not null as has_revoke
     from guardian_consents
    where status = 'approved' and user_id::text like '<앞4자>%'
      and decided_at > now() - interval '2 days'
    order by decided_at desc;
   ```
2. NCP 콘솔(SENS 메일) 발송 이력에서 그 시각에 마스킹된 주소(`guardian_contact_masked`)로 발송 요청이 있는지 본다. `code`가 `invalid_response`·`timeout`이면 실제로는 발송됐을 수 있다 — 발송 성공이면 더 할 일이 없다.
3. 발송되지 않았으면 보호자의 문의를 기다리거나(처리방침의 문의 연락처) 학생 계정 이메일로 "보호자 동의 완료 안내 메일이 발송되지 않아, 철회가 필요하면 문의해 달라"고 알린다. 보호자 이메일 원문은 암호화돼 있어 SQL로 볼 수 없다 — 복호화 도구를 따로 만들지 않는다.
4. 보호자가 문의하면 이름·관계·마스킹된 주소가 1의 행과 맞는지 확인한 뒤, 새 철회 링크를 만들어 **오너 메일함에서 그 보호자 주소로 직접** 보낸다:
   ```bash
   node -e "const c=require('crypto');const t=c.randomBytes(32).toString('base64url');console.log('token',t);console.log('hash',c.createHash('sha256').update(t,'utf8').digest('hex'))"
   ```
   ```sql
   update guardian_consents set revoke_token_hash = '<hash>' where id = '<1의 id>' and status = 'approved';
   ```
   링크: `https://pocketq.groundmoyo.com/guardian-consent/revoke/<token>`. 토큰은 메일 본문 외에 어디에도(채팅·티켓·로그) 남기지 않는다. 이전 철회 해시(보호자에게 가지 않은 값)는 이 update로 무효가 된다.
5. 보호자가 바로 철회를 원하면 4의 링크를 보호자가 직접 누르게 한다(철회 시점·IP 증빙이 보호자 쪽으로 남는다).

## 보호자 본인확인 적용 (포트원 V2 본인인증 + KG이니시스 통합인증, 서버 구현 2026-12-24)

미성년 Basic 결제 동의에 보호자 본인확인을 붙인다(L1_BILLING §4.5 D1~D11, API `docs/API_SPEC.md` "보호자 본인확인"). 서버는 본인인증 id·확인 시각·방법만 저장한다. 웹 화면(포트원 SDK CDN·복귀 라우트 `/guardian-consent/verify-return`·관계 확인)은 2026-12-25 충전 동의와 함께 구현했다 — 그 웹이 배포되기 전에는 `MINOR_BASIC_PURCHASE_ENABLED`·`MINOR_CREDIT_PURCHASE_ENABLED`를 켜지 않는다.

### 적용 순서 (오너)

1. **SQL**: Supabase SQL Editor에 `supabase/migrations/20270209000000_guardian_identity.sql`을 그대로 실행한다(재실행 안전). 확인: 파일 머리의 "적용 뒤 확인" 쿼리(컬럼 6개, `billing_guardian_decide` 6인자). **API 배포보다 먼저** 적용한다(권장). 순서가 바뀌어도 새 API는 컬럼이 없으면 예전 컬럼으로 읽고(`[guardianConsentRepository] 본인확인 컬럼이 없어…` 경고 1회) 기존 보호자 흐름은 그대로지만, 본인확인 시작·완료는 SQL 적용 뒤에만 된다.
2. **API 배포**(이 커밋). env는 아직 넣지 않아도 된다 — 지금 동작 그대로(미성년 결제 `403 guardian_verification_unavailable`, 보호자 화면 `identity.required = false`).
3. **Render env**: `PORTONE_API_SECRET`·`PORTONE_STORE_ID`·`PORTONE_IDENTITY_CHANNEL_KEY`(위 표). 스테이징(또는 로컬)에서만 `IDENTITY_VERIFICATION_ENABLED=true`·`MINOR_BASIC_PURCHASE_ENABLED=true`로 아래 테스트를 한다.
4. **처리방침 고지**(2026-12-25: v1.2를 따로 만들지 않고 시행 전인 v1.1에 추가, 적용일 2027-01-02): 본인확인 처리 위탁(포트원·KG이니시스 — 표기는 법률 질문 B2-추가)을 넣은 처리방침 v1.2를 **시행 7일 전에 고지**한다(D10). 고지·시행 전에는 운영에서 `MINOR_BASIC_PURCHASE_ENABLED`를 켜지 않는다(본인확인 자체도 켜지 않는다 — 보호자 정보가 업체로 넘어가기 때문). **(2026-12-31) 게시된 v1.1 5번의 "본인확인이 끝났는지와 만 19세 이상인지만 확인하고"에 이름 비교를 더해야 한다 — 이 문구를 고치기 전에는 본인확인을 켜지 않는다.**
5. 웹(보호자 화면 본인확인 단계) 배포 뒤, 시행일에 운영 `IDENTITY_VERIFICATION_ENABLED=true`·`MINOR_BASIC_PURCHASE_ENABLED=true`.

### 스테이징 테스트 (테스트 모드 채널)

1. 미성년 신고 학생으로 보호자 동의 요청 → 보호자 링크 `GET /api/guardian-consents/:token`의 `identity`가 `{ required: true, verified: false, storeId, channelKey }`인지.
2. `POST /api/guardian-consents/:token/identity-verification` → `gv_…` id. 포트원 SDK(테스트 모드)로 본인인증 → `POST /api/guardian-identity-verifications/:id/complete`가 `200 { verified: true }`. 실패하면 응답 코드로 원인을 본다(`identity_not_verified`의 `details.reason`, `guardian_not_adult`, `guardian_name_mismatch`, 503이면 로그의 `guardian_identity_*` 알림 `code`).
3. **실 응답 모양 4가지 확인**(코드가 문서만 보고 가정 — `portoneIdentityVerifier.ts`): ① 응답의 채널 키 위치 `channel.key`, ② 생년월일 `verifiedCustomer.birthDate` 형식 `YYYY-MM-DD`, ③ 단건 조회의 `?storeId=` 쿼리 허용, ④ 이름 위치 `verifiedCustomer.name`(없으면 모든 본인확인이 `409 name_unreadable`로 막힌다). 다르면 어댑터를 고친다(그 전에는 운영을 열지 않는다). 테스트 모드 응답의 생년월일이 실제와 다를 수 있으니 만 19세 미만 판정(`guardian_not_adult`)도 확인한다.
4. 관계 확인 없이 승인 → `403 guardian_identity_required`(`relationship_not_confirmed`), 넣고 승인 → 200. 학생 체크아웃 성공.
5. DB 확인: `select identity_verification_id, identity_verified_at, identity_verification_method from guardian_consents where id = '<id>';` — 이름·전화번호·생년월일 컬럼은 없다. `consent_events`의 그 승인 행 `verification_method = 'portone_kg_inicis_unified'`, `verification_reference = gv_…`.

### 롤백

- 운영 영향 차단: `MINOR_BASIC_PURCHASE_ENABLED`(또는 `IDENTITY_VERIFICATION_ENABLED`)를 지우고 재배포 → 미성년 결제는 다시 `403 guardian_verification_unavailable`, 시작·완료는 503. 이미 본인확인을 거쳐 승인된 동의와 구독은 그대로다(정기 갱신은 승인 동의 기준).
- SQL은 되돌리지 않아도 된다(새 컬럼·함수는 off일 때 쓰이지 않고, `billing_guardian_decide`는 기본값 false로 예전과 같다).

## 만 19세 미만 크레딧 충전 적용 (2026-12-25)

만 19세 미만 회원이 충전 1건마다 보호자 동의를 받아 크레딧을 충전한다(L1_BILLING §6B.8, API `docs/API_SPEC.md` "만 19세 미만 충전 동의"). 배포만 해서는 아무것도 열리지 않는다.

### 적용 순서 (오너)

1. **SQL**: 선행 `20270206000000_billing_credits_c2.sql`·`20270208000000_credit_expiry_1y.sql`·`20270209000000_guardian_identity.sql`이 적용돼 있어야 한다. Supabase SQL Editor에서 `supabase/migrations/20270211000000_guardian_credit_consent.sql`을 실행한다(한 트랜잭션, 재실행 안전). 이어서 `supabase/checks/guardian_credit_consent_verify.sql`을 실행해 오류가 없는지 본다.
2. **API 배포 → 웹 배포.** env를 넣지 않으면 만 19세 미만 충전은 지금처럼 403이다. SQL 없이 새 API가 떠도 구독 동의는 예전 컬럼으로 읽는다.
3. **테스트 채널 확인**(스테이징·로컬): `IDENTITY_VERIFICATION_ENABLED=true`·`MINOR_CREDIT_PURCHASE_ENABLED=true`와 토스 테스트 키로 요청 → 메일 링크 → 본인인증 → 동의 → 학생 충전까지 한 번 끝낸다. **PC와 휴대폰 둘 다** 본다 — 휴대폰은 페이지를 떠났다가 `/guardian-consent/verify-return`으로 돌아온다(쿼리 이름을 실제 창에서 아직 확인하지 않았다).
4. **운영을 열기 전 조건**(모두 필요):
   - KG이니시스 통합인증 운영 계약과 운영 채널 키(`PORTONE_IDENTITY_CHANNEL_KEY` 교체)
   - 처리방침에 본인확인 위탁(포트원·KG이니시스)을 넣고 **시행 7일 전 고지** — v1.1에 추가, 적용일 2027-01-02
   - `20270212000000_guardian_consent_purge.sql` 적용(거절·만료된 요청의 보호자 정보 삭제, 확인 `supabase/checks/guardian_consent_purge_verify.sql`)
   - `GUARDIAN_NOTIFIER=ncp` 메일 발송
   - 크레딧 충전 자체의 열림(약관·라이브 결제 키·`credits_enabled`)
5. 시행일에 운영 `IDENTITY_VERIFICATION_ENABLED=true`·`MINOR_CREDIT_PURCHASE_ENABLED=true`. 만 19세 이상 충전은 이 단계와 상관없이 먼저 열 수 있다. 전체 오픈 순서는 `docs/CREDIT_OPENING_CHECKLIST_2026-12-30.md`.

### 롤백

`MINOR_CREDIT_PURCHASE_ENABLED`를 지우고 재배포하면 새 요청·결제가 403으로 닫힌다. 보호자의 철회는 계속 받고, 이미 충전한 크레딧은 그대로다. SQL은 되돌리지 않는다.

## 결제 카드사 이름 백필 (2026-12-09)

토스 빌링키 발급 응답에 최상위 `cardCompany`가 없어 `billing_methods.card_company`가 비어 저장되던 문제를 API가 `card.issuerCode` → 카드사 이름(토스 공식 코드표)으로 고쳤다. 이미 저장된 빈 행은 SQL로 채운다. **오너만 적용한다.**

선행: 결제 1단계 ~ 3-3(`20270112000000_billing_phase3_3.sql`) 적용 완료. API 배포와 순서 무관(배포 **뒤** 적용하면 그사이 저장된 행까지 한 번에 채운다).

1. **미리보기**(적용 전, 읽기 전용): `supabase/checks/billing_card_company_verify.sql`의 C0 — 채울 카드·코드·이름(`will_fill`)을 확인한다.
2. **SQL**: `supabase/migrations/20270119000000_billing_card_company_backfill.sql`을 SQL Editor에 붙여넣어 실행(한 트랜잭션). `card_company is null`인 행만 갱신하므로 재실행 안전. 결과로 채운 행(id·status·마스킹 번호·카드사)이 나온다.
   - 근거: E1 카드 등록 세션(`billing_checkout_sessions` initial·retry_new_card)의 `billing_method_id` ↔ 같은 세션 `payment_order_id`의 결제 시도 `raw_response.card.issuerCode`. E2(카드 변경 카드) 지금 그 카드를 쓰는 토스 구독의, 카드 저장 뒤 주문 시도 중 응답 카드 번호(마스킹)가 같은 것. 근거끼리 카드사가 다르거나 코드표에 없으면 채우지 않는다.
3. **검증**: 같은 파일 C1(남은 null 수)·C2(이름 분포). 결제 시도가 아직 없는 카드(카드 변경 직후 갱신 전)는 null로 남을 수 있다 — 다음 카드 등록부터는 API가 바로 채운다. 이름을 손으로 넣지 않는다.

롤백: 필요 없다(빈 칸을 채우기만 한다). 되돌려야 하면 결과로 나온 id만 `update billing_methods set card_company = null where id in (...)`.

## 선불 크레딧 C1 적용 (서버 원장·판정·차감, 2026-12-16)

> **상태(2026-12-21)**: 운영 DB에 적용했다(테스트 브랜치를 거치지 않음 — 적용 뒤 함수 본문 md5·충전권 3종·기본값·RLS 확인). `credits_enabled = false` 그대로.

계획: `.omc/plans/billing_credits_plan.md` §3·§4·§6 C1. **오너만 적용한다.** 스위치(`billing_settings.credits_enabled`)는 기본 off — off면 판정·차감·응답이 기존과 같다.

선행: 결제 1단계 ~ `20270119000000_billing_card_company_backfill.sql` 적용 완료. API 배포와 순서 무관 — SQL 없이 새 API가 돌면 크레딧 컬럼이 없어 스위치 off로 보고, 10분 tick의 예약 반환 단계는 함수가 없으면(PGRST202·42883) 0건으로 넘어간다(`job_failed` 없음). **테스트 브랜치(Supabase branch)에 먼저 적용해 아래 검증을 돌린 뒤 운영에 적용한다.**

1. **SQL**: `supabase/migrations/20270126000000_billing_credits.sql`을 SQL Editor에 붙여넣어 실행(한 트랜잭션, 재실행 안전). 만드는 것: `billing_settings` 크레딧 컬럼 6개, `credit_packs`(충전권 3종 시드), `credit_accounts`·`credit_lots`·`credit_charges`·`credit_ledger`·`credit_precall_counters`(RLS — anon·authenticated 거부), `problems.source_problem_id`, RPC `credit_grant`·`credit_hold`·`credit_commit`·`credit_release`·`credit_sweep_holds`·`credit_admin_adjust`·`credit_chat_count`·`credit_precall_take`(service_role만 실행).
2. **확인**: `supabase/checks/billing_credits_verify.sql`을 블록별로 실행한다. V1 설정 기본값(`false, 10, 100, 1800`), V2 RLS, **V3 사용자 역할이 넣은 `problems.source_problem_id`는 null로 바뀜(재열람 무료 우회 차단)**, **V4 원장 UPDATE·DELETE·TRUNCATE 차단**(begin…rollback이라 남는 것 없음), V5 잔액 = lot 합, V6 같은 문제 차감 1건. 충전권은 `select id, amount, credits, bonus_credits from credit_packs order by sort_order;` → 3행.
   - 원장(`credit_ledger`)은 추가만 된다. 회원 탈퇴(auth 사용자 삭제) 때는 `user_id`만 null이 되고 행은 남는다(L1 보관 5년). 원장을 고쳐야 하면 수정이 아니라 `credit_admin_adjust`로 반대 항목을 추가한다.
3. **지원용 수동 지급·회수**(사유·멱등 키 필수, 같은 키는 한 번만 반영):
   ```sql
   select credit_admin_adjust('<user uuid>', 100, 'paid', 'support-<티켓번호>', '<사유>', '<담당자>');   -- 지급
   select credit_admin_adjust('<user uuid>', -50, 'paid', 'support-<티켓번호>-rv', '<사유>', '<담당자>'); -- 회수(유상 잔액 안에서만)
   ```
4. **켜기**(12/29 오너 판단): `update billing_settings set credits_enabled = true;` 60초 안에 서버가 다시 읽는다. 끄면 즉시(60초 안) 기존 동작으로 돌아간다 — 남은 예약은 10분 tick이 반환한다.

동작 요약: 구독·무료 운영·체험이 아니고 잔액 ≥ 문제당 차감액이면 `credit`. 원본 문제당 처음 결과를 받은 호출(진단·풀이·이어풀기·질문·추천 질문)에서 1회 예약 → 성공 시 확정, 오류·`done` 전 끊김 시 반환. 인식·줄 인식은 차감 없음. 잔액 부족은 402 `subscription_required` + `details.reason = "credits_exhausted"`. 잔액·충전권 조회는 `GET /api/billing/credits`.

## 선불 크레딧 C2 적용 (토스 일반결제 충전·관리자 조정·충전 환불, 서버 구현 2026-12-20)

> **상태(2026-12-21)**: 토스 단건결제 심사를 위해 오너 요청으로 운영 DB에 적용했다(C1 → `20270204` → C2 순서, 테스트 브랜치를 거치지 않음). 적용 뒤 함수 본문 md5 12개 일치, `billing_credits_c2_verify.sql` V1~V7 통과(쓰기 블록은 롤백, 남은 행 0). 아래 "12/30 Basic 출시 뒤" 순서 안내는 이 적용으로 대체됐다. 남은 것은 3번 env·웹훅 등록과 라이브 전환 절차다.

계획: `.omc/plans/bill12b_credit_topup_plan.md` §2·§5·§7, 계약 `docs/API_SPEC.md` "선불 크레딧 C2". **오너만 적용한다. 12/30 Basic 출시 뒤, 크레딧 판매 개시 직전에 Basic 적용과 따로 한다.** 웹 충전 화면(C4)은 아직 없다.

선행: `20270126000000_billing_credits.sql`(C1)·`20270202000000_consent_events.sql`·`20270204000000_consent_ip_ua_purge.sql` 적용 완료. **guardian scope 마이그레이션(`guardian_consents.scope` 등)은 아직 없다** — 그 전까지 만 19세 미만 충전은 서버가 항상 403으로 막는다. API 배포와 순서 무관(SQL 없이 새 API가 돌면 `credit_refund_notice` 컬럼이 없어 충전 결제가 닫힌다). **테스트 브랜치(Supabase branch)에 먼저 적용해 검증한 뒤 운영에 적용한다.**

1. **SQL**: `supabase/migrations/20270206000000_billing_credits_c2.sql`(한 트랜잭션, 재실행 안전). 만드는 것: `billing_settings.credit_refund_notice`, `credit_orders`·`credit_refunds`(RLS 거부, service_role만), `credit_lots.credit_order_id`, 원장 유형 `refund_hold`·`refund`·`refund_release`, `consent_events` 유형 `credit_purchase`, `credit_hold` 재정의(**FIFO** — 충전 거래 오래된 순서, 거래 안에서 유상 → 그 거래 보너스), RPC `credit_order_*`·`credit_refund_request`·`credit_refund_apply`·`credit_reconcile_report`.
2. **확인**: `supabase/checks/billing_credits_c2_verify.sql`을 블록별로 실행한다(V1 RLS, V2 함수 권한, V3 제약·컬럼, V4 FIFO, V5 지급 멱등, V6 환불 예약·복구·확정, V7 정합성 보고 — 쓰기 블록은 begin…rollback). **이 SQL은 로컬 DB로 실행해 본 적이 없다**(정적 검사 `creditC2Migration.sql.test.ts`만) — 테스트 브랜치에서 처음 돌릴 때 오류가 나면 운영에 적용하지 말고 개발에 넘긴다.
3. **env**(`pocketq-api`, 판매 직전): `TOSS_PAYMENT_SECRET_KEY`/`TOSS_PAYMENT_CLIENT_KEY`(테스트 키 먼저, 빌링 키와 같은 모드), `TOSS_PAYMENT_WEBHOOK_SECRET` → 재배포. 키가 틀리면 로그 `[billing] 크레딧 충전 일반결제 설정이 올바르지 않아 충전 결제를 닫습니다(이유: …)`(키 값 없음). 토스 개발자센터에 웹훅 `https://pocketq-api.groundmoyo.com/api/billing/credits/webhook`(`PAYMENT_STATUS_CHANGED`·`CANCEL_STATUS_CHANGED`) 등록.
4. **환불 요약 문구**(오너·법무 확정 뒤): `update billing_settings set credit_refund_notice = '<확정 문구>';` — 비어 있으면 충전 결제는 닫힌다.
5. **켜기**: `update billing_settings set credits_enabled = true;`(C1과 같은 스위치 — 차감도 같이 켜진다). 약관 v1.2 시행(`checkout_opens_at`)이 지나 있어야 열린다.
   - **주의: `credits_enabled = true`는 충전 결제만 여는 게 아니라 C1 크레딧 차감도 바로 시작한다**(Basic·체험·무료 운영이 아닌 사용자는 문제마다 10크레딧을 쓰고, 잔액이 없으면 `402 credits_exhausted`). 웹 충전 화면(C4)이 배포되기 전에 켜면 잔액이 없는 사용자는 충전할 방법 없이 막힌다. **C4 배포·확인 뒤에만 켠다.** 테스트는 Supabase 테스트 브랜치에서만 켠다.
   - **순서 체크(2026-12-22, 웹 12A·12D 배포 뒤)**: `credits_enabled = true`를 켜기 **전에** ① `TOSS_PAYMENT_SECRET_KEY`/`TOSS_PAYMENT_CLIENT_KEY` 설정·재배포 ② `credit_refund_notice` 입력(4) ③ 약관 v1.2 시행(`checkout_opens_at` 지남)을 모두 마친다. 하나라도 빠지면 크레딧 미리보기가 `available:false`라, 켜자마자 잔액 부족 회원(402 `credits_exhausted`)이 보는 크레딧 부족 팝업(BILL-12D)에 **충전하기 버튼이 없다**(Basic이 닫혀 있으면 닫기만 남는다). 켠 뒤 테스트 계정으로 풀이 화면 402 → 12A/12D에 "충전하기"가 보이는지 확인한다.
6. **운영**: 10분 tick에 `credit_orders` 단계가 붙는다(승인 미확정 주문 조회·pending 30분 만료·충전 환불 재전송, KST 05:00 이후 하루 1회 충전 일일 대조 `[credit-reconcile-daily]`). 관리자 API: `POST /admin/billing/credits/adjust`·`refund-quote`·`refund`(기존 관리자 환불과 같은 3중 인증·`[billing-admin]` 로그). 상점관리자에서 직접 취소하면 `credit_external_cancel` 알림만 나고 크레딧은 그대로다 — `adjust`로 회수한다.
7. **지급 전 취소·미확정 주문**(2026-12-20 오너 결정: 취소된 결제에는 크레딧을 주지 않는다, 미확정 기한 24시간): 지급 전 주문이 토스에서 이미 `CANCELED`·`PARTIAL_CANCELED`면 서버는 지급하지 않고 주문을 `failed`(`TOSS_CANCELED_BEFORE_GRANT`)로 닫으며 critical `credit_canceled_before_grant`를 낸다. ~~부분 취소라 남은 금액이 있으면 상점관리자에서 결제를 확인하고 ① 남은 금액도 취소하거나 ② 그 금액만큼 `adjust`로 지급한다(사용자 안내 포함).~~ **(2026-12-20 오너 결정) 부분 취소(`PARTIAL_CANCELED`)면 서버가 남은 금액을 자동 취소한다**(`credit_refunds.kind = 'auto_remainder'`, 토스 `Idempotency-Key = cra_{orderId}`, 사유 "결제 일부 취소로 남은 금액 자동 환불"). 완료는 warn `credit_auto_remainder_done`. 관리자가 할 일은 critical `credit_auto_remainder_failed`가 났을 때뿐이다: `code`가 토스 오류 코드·`amount_changed`면 자동 재시도가 멈춘 것이므로 상점관리자에서 그 결제의 남은 금액을 직접 취소하고 `select public.credit_refund_apply('<refund id>'::uuid, 'done', 'manual_confirmed');`로 닫는다(이미 `failed`면 기록만 남기고 그대로 둔다). `code: retrying`이면 tick이 같은 키로 계속 보내고 있다(14일 상한은 아래 "14일이 지난 미확정 충전 환불"과 같다). 토스 상태가 24시간 넘게 `READY`·`IN_PROGRESS`로 남으면 `failed`(`TOSS_NONTERMINAL_TIMEOUT`) + `credit_order_stuck` — 상점관리자에서 그 결제를 확인한다(나중에 `DONE`이 되면 tick·대조가 지급하고 `credit_paid_recovered`).

8. **탈퇴와 충전 주문**(2026-12-20 오너 결정): 결제창만 연 `pending` 주문은 탈퇴를 막지 않는다. 탈퇴 처리 때 그 회원의 `pending` 주문을 `failed`(`ACCOUNT_WITHDRAWN`)로 닫는다. 토스는 서버의 승인 요청(`/v1/payments/confirm`) 없이는 청구하지 않으므로 그 주문으로는 돈이 나가지 않는다. 승인 중(`confirming`·`unknown`)이면 지금처럼 탈퇴를 막는다.

### 테스트 키 → 라이브 키 전환 (남은 테스트 주문)

- 주문마다 만든 키 모드(`credit_orders.toss_mode`)가 남는다. 라이브 키로 바꾼 뒤 `toss_mode = 'test'` 주문은 **서버가 토스를 부르지 않는다**. 열린 주문(`pending`은 30분 뒤, `confirming`·`unknown`은 2분 뒤 tick)은 `failed`(`TOSS_MODE_CHANGED`)로 닫고 알림 1회를 낸다 — `pending`은 warn `credit_mode_mismatch`(`code` = `test->live`), 승인 호출 뒤였던 `confirming`·`unknown`은 critical `credit_order_stuck`(`code` = `TOSS_MODE_CHANGED`, 테스트 키 상점관리자에서 결제 여부 확인). 지급된 주문의 일일 대조·환불 재전송은 건너뛰고 `credit_mode_mismatch`만 남긴다. 관리자 환불은 `409 conflict`(`details.reason: "toss_mode_mismatch"`), 사용자가 남은 테스트 주문으로 confirm하면 `409 credit_order_not_payable`(`toss_mode_changed`, `pending`이면 `failed`로 닫음). 자동으로 정리하지 않는다.
- 전환 전에 할 일: ① 테스트 주문 중 `confirming`·`unknown`·`requested`/`unknown` 환불이 없는지 확인(`select order_id, status from credit_orders where toss_mode = 'test' and status in ('pending','confirming','unknown');`, `select id, status from credit_refunds where status in ('requested','unknown');`). 있으면 테스트 키로 정리한 뒤 바꾼다. ② 테스트 주문으로 받은 크레딧은 실제 돈이 아니므로, 운영 DB에서 테스트를 했다면 `adjust`(음수)로 회수하고 사유를 남긴다.
- 열린 테스트 주문은 tick이 위처럼 닫으므로 수동 SQL은 필요 없다(지급 0).

### 14일이 지난 미확정 충전 환불 (수동 정리)

토스 멱등키는 15일 유효하므로 서버는 생성 뒤 14일까지만 같은 키(`crf_{refundId}`)로 다시 보내고, 그 뒤에는 `credit_refund_failed`(`code: resend_deadline`)만 낸다. 환불은 `unknown`으로 남고 회수 예약(`refund_hold`)이 그 크레딧을 계속 묶는다. 관리자가 상점관리자에서 그 결제의 취소 내역을 확인한 뒤 결과에 따라 **RPC로** 닫는다(테이블을 직접 고치지 않는다 — 원장·lot·주문을 한 트랜잭션에서 맞춰야 한다):

1. 확인: `select r.id, r.status, r.refund_amount, o.order_id, o.payment_key, o.refunded_amount from credit_refunds r join credit_orders o on o.id = r.credit_order_id where r.status in ('requested','unknown') and r.created_at < now() - interval '14 days';`
2. 토스에 이번 금액만큼 취소가 **있으면**(취소 확정): `select public.credit_refund_apply('<refund id>'::uuid, 'done', 'manual_confirmed');` → 원장 `refund`, 주문 `canceled`/`partial_canceled`, 환불 `done`.
3. 토스에 취소가 **없으면**(취소 안 됨): `select public.credit_refund_apply('<refund id>'::uuid, 'failed', 'manual_not_canceled');` → 원장 `refund_release`로 같은 lot에 크레딧을 돌려주고 환불 `failed`. 필요하면 새 `idempotencyKey`로 관리자 환불을 다시 요청한다(새 `crf_` 키로 토스에 새로 보낸다).
4. 금액이 다르게 취소됐으면(일부만) 2·3을 하지 말고 개발에 넘긴다(원장·주문 금액을 따로 맞춰야 한다).
5. 끝나면 `select credit_reconcile_report();`가 빈 결과인지 확인한다.

## 선불 크레딧 이용 기간 1년 적용 (2026-12-21)

> **상태(2026-12-21)**: 운영 DB에 적용했다(`pocketq-api` 배포 뒤). 함수 4개 본문 md5가 파일과 일치, 실행 권한 service_role만, 원장 유형에 `expire` 포함, `credit_expire_lots(10)` → 0건, 정합성 보고 빈 결과. 적용 시점 충전 주문 1건·lot 0개(만료일 채울 행 없음).

2026-12-21 오너 결정: 충전 크레딧 이용·환불 기간은 충전 거래마다 결제 승인 시각부터 1년(토스 '포인트 충전' 업종 조건). 약관 v1.2 제6조의6 제7항·제6조의7 제4항, 충전 화면 문구는 같은 커밋에서 바뀌었다. **오너만 적용한다.**

선행: C1·C2 적용 완료(운영 2026-12-21). API 배포와 순서 무관 — SQL 없이 새 API가 돌면 tick의 만료 단계는 함수가 없어 0건으로 넘어가고(경고 로그 1회), 새 충전분에 만료일이 들어가지 않는다. 그러니 **크레딧 판매를 열기 전에** 적용한다.

1. **SQL**: `supabase/migrations/20270208000000_credit_expiry_1y.sql`(한 트랜잭션, 재실행 안전). 만드는 것: 원장 유형 `expire`, `credit_expire_account`·`credit_expire_lots`(service_role만), `credit_hold`(차감 전 그 계정 만료 정리)·`credit_order_apply_paid`(lot `expires_at` = 승인 시각 + 1년) 재정의, 이미 지급된 충전 lot 만료일 채우기.
2. **확인**: `select pg_get_constraintdef(oid) from pg_constraint where conname = 'credit_ledger_entry_type_check';` → `expire` 포함. `select public.credit_expire_lots(10);` → `{"accounts": 0, "expired_lots": 0}`(아직 만료 없음). `select public.credit_reconcile_report();` → 빈 결과.
3. 동작: 10분 tick의 `credit_sweep` 단계가 예약 반환 뒤 만료 정리를 한다. 만료는 lot `remaining`을 0으로, 잔액에서 빼고 원장 `expire`(사유 "이용 기간(결제일부터 1년) 만료")를 남긴다. 남은 유상 잔액 환불(`paid_balance`) 견적은 결제일부터 1년이 되는 시각부터 `credits_expired`로 막힌다. `claim`(관리자 판단 환불)은 기간 제한이 없다.
4. 관리자 지급(`credit_admin_adjust` 양수)·C1 `credit_grant` lot은 결제가 없어 만료일이 없다(지금처럼 null).

## AI 키·모델 교체 (Runyour)

키를 다시 발급받았거나 모델을 바꿀 때 순서입니다. 키 값은 코드·문서·채팅에 쓰지 않고 환경변수로만 넣습니다.

1. **로컬에서 먼저 확인**: `apps/api/.env`의 `RUNYOUR_API_KEY`(와 필요하면 `AI_MODEL`)를 바꾸고 `pnpm -F api dev`로 문제 인식·풀이를 한 번 해 본다.
2. **Render 반영**: pocketq-api → Environment → Edit에서 같은 값을 바꾸고 **한 번에** 저장한다. 저장하면 서버가 다시 시작된다(약 1분).
3. **확인**: pocketq-api Logs에서 `PocketQ API listening`과 그 뒤 요청에 오류가 없는지 본다. 키가 틀리면 첫 AI 요청에서 `401`, 모델 ID가 틀리면 `404 model_not_found`가 남는다. `api.openai.com`으로 요청이 가면 `AI_GATEWAY` 값이 정확히 `runyour`가 아닌 것이다.

**모델별 도형(FIG) 지원 (2026-10-28 로컬 확인)**

| `AI_MODEL` | 풀이 | 도형 생성 | 비고 |
|---|---|---|---|
| `openai/gpt-6-astra` | 됨 (완료 5~8초) | **됨** (1회 약 15초) | 권장 |
| `anthropic/claude-sonnet-5` | 됨 (완료 12~14초) | **안 됨** — 도형 JSON 스키마의 재귀 정의(`expr → expr`)를 거부(400) | 도형을 끄고 쓸 때만 |

도형을 화면에 보이려면 모델과 별개로 `FIGURES_ENABLED`(서버)·`VITE_FIGURES_ENABLED`(웹) 플래그를 켜야 한다(켜는 순서는 위 "`pocketq-web` (Static Site)" 절의 도형 플래그 표 아래).

## 배포 전 마지막 확인

- 이번 세션에서 `apps/api`의 컴파일 산출물(`tsc` 빌드)을 `node`로 직접 실행하면 `ERR_MODULE_NOT_FOUND`가 나는 것을 재현·확인했습니다(TypeScript `moduleResolution: "bundler"` 설정이 컴파일된 JS에 `.js` 확장자를 안 붙이기 때문). 그래서 `pocketq-api`는 별도 컴파일 없이 `tsx`로 TypeScript를 직접 실행하도록 구성했습니다(`apps/api/package.json`의 `start` 스크립트, `tsx`는 devDependencies에서 dependencies로 옮김). 이 방식은 정상 동작을 로컬에서 직접 확인했습니다.
- `services/cas`는 `uv.lock` 기반이라 Render 빌드 시 `pip install uv`로 uv 자체를 먼저 설치합니다(README에 "프로덕션 배포는 범위 밖"이라고 명시돼 있던 부분 — 이번에 처음 Render 대상으로 구성).

## 배포 설정 검증 체크리스트

이번 점검에서 아래 항목을 실제로 확인했습니다(코드 변경은 하지 않고 설정/문서만 수정).

| # | 항목 | 결과 |
|---|---|---|
| 1 | `render.yaml`이 Blueprint로 3개 서비스를 생성할 수 있는 구조인가 | `python3 -c "import yaml..."`로 파싱 검증 — `pocketq-web`/`pocketq-api`/`pocketq-cas` 3개 서비스가 정상 파싱됨. Render 실계정 업로드 검증은 여전히 미실시(계정 접근 권한 없음, 위 경고문 참고) |
| 2 | `pocketq-cas`와 `pocketq-api`가 같은 리전인가 | 둘 다 `region: singapore`로 명시 추가(기존에는 리전 미지정으로 암묵적 기본값에 의존 — 이번에 명시적으로 고정) |
| 3 | `pocketq-api`가 CAS의 Render 내부 주소를 쓰는가 | `CAS_SERVICE_URL` env var가 Private Service의 Internal Address를 받도록 이미 구성돼 있음(`apps/api/src/infrastructure/cas/resolveCasClient.ts`가 이 값을 사용, 비어 있으면 스텁 폴백) |
| 4 | `pocketq-web`이 CAS를 직접 호출하지 않고 `pocketq-api`만 호출하는가 | `apps/web/src`에 CAS 관련 참조가 전혀 없음을 grep으로 확인(`CAS_SERVICE_URL`/`casServiceUrl`/CAS 호출 코드 없음) — 프런트는 `VITE_API_BASE_URL`(`pocketq-api`)만 호출 |
| 5 | API가 `process.env.PORT`와 `0.0.0.0`에 바인딩되는가 | `apps/api/src/config/env.ts`가 `process.env.PORT`를 읽고(`apps/api/src/server.ts`), `server.listen(env.port, ...)`에 host를 명시하지 않아 Node 기본 동작대로 모든 인터페이스에 바인딩됨(로컬 전용 `127.0.0.1` 제한 없음) — 코드 변경 불필요, 이미 Render 배포에 적합 |
| 6 | 프런트엔드 React Router용 `/* → /index.html` Rewrite가 있는가 | `render.yaml`의 `pocketq-web.routes`에 이미 존재(변경 없음) |
| 7 | `render.yaml`에 실제 secret 값이 없는가 | 시크릿성 env var(`SUPABASE_SERVICE_ROLE_KEY`, `OPENAI_API_KEY`, `SUPABASE_URL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `CORS_ORIGIN`, `VITE_API_BASE_URL`, `CAS_SERVICE_URL`)가 전부 `sync: false`로 값 없이 선언돼 있음을 재확인. 값이 박혀 있는 항목은 `NODE_ENV=production`/`AI_PROVIDER=openai`/`RATE_LIMIT_*`/`region: singapore` 뿐이며 모두 비민감 설정값 |
| 8 | 환경변수 이름을 서비스별로 표로 정리했는가 | 위 "서비스별 환경변수 체크리스트" 3개 표(`pocketq-cas`/`pocketq-api`/`pocketq-web`)로 이미 정리돼 있음(이번에 값만 새 도메인으로 갱신) |
| 9 | `profiles` 마이그레이션 적용·검증 SQL 순서가 명시돼 있는가 | 위 "`profiles` 테이블 마이그레이션 적용" 절에 적용→스키마 검증→트리거 검증→RLS/정책 검증→동작 검증까지 5단계로 명시(이번에 추가) |
