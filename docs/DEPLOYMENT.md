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
| `RATE_LIMIT_MAX` / `RATE_LIMIT_WINDOW_MS` | `30` / `60000` | render.yaml 기본값 그대로 두면 됨(버스트 방지용, §3.37 소프트 캡과는 별개) |
| `BILLING_CHECKOUT_ENABLED` | **설정하지 않음(= 결제 닫힘)** | 결제 Phase 2 서버 스위치. 정확히 `true`일 때만 켠다. 켜도 아래 키·DB 설정이 모두 유효해야 열린다(아래 "결제·구독 Phase 2 적용") |
| `TOSS_SECRET_KEY` / `TOSS_CLIENT_KEY` | 토스페이먼츠 **API 개별 연동 키**(`test_sk_`/`test_ck_`) | 결제위젯 키(`gsk`/`gck`)가 아니다. 시크릿 키는 이 대시보드에만 넣는다(저장소·채팅·로그 금지) |
| `TOSS_LIVE_KEYS_ALLOWED` | **설정하지 않음** | `live_` 키를 넣어도 이 값이 정확히 `true`가 아니면 결제가 닫힌다(실수로 실결제 방지) |
| `BILLING_ENCRYPTION_KEY` | base64 32바이트 무작위 값 | 빌링키·보호자 연락처 암호화. **한 번 정하면 바꾸지 않는다**(바꾸면 저장된 빌링키를 못 연다). 생성 명령은 아래 절 참고 |
| `BILLING_WEB_ORIGIN` | `https://pocketq.groundmoyo.com` | successUrl·failUrl·보호자 링크의 origin(끝 슬래시 없음) |
| `GUARDIAN_NOTIFIER` | **설정하지 않음** | 운영 메일 발송 업체(Q19) 확정 전까지 비운다 → 만 19세 미만 보호자 동의 요청은 503. `dev-outbox`는 운영에서 무시된다 |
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

**유료 전환(12/29 최종 점검 때)**: SQL Editor에서 `update billing_settings set paid_mode_enabled = true;`. 서버가 60초 캐시하므로 **늦어도 60초 뒤** 반영된다(재시작 불필요). 긴급히 되돌릴 때도 `false`로 바꾸면 60초 안에 모두 허용된다.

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

### 결제 열기 (12/29 최종 점검 때, 오너)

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
     checkout_opens_at    = '2026-12-29 00:00+09';   -- 이 시각부터 열린다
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
4. **알림**: 1차 채널은 Render 로그다. `pocketq-api` Logs 알림 규칙을 `[billing-alert]` 접두사로 건다. 종류: `renewal_missed`·`renewal_system_failure`·`renewal_no_card`·`renewal_guardian_missing`·`duplicate_paid`·`duplicate_refund_failed`·`duplicate_refund_pending`·`refund_unresolved_released`·`paid_unapplied`·`period_mismatch`·`orphan_billing_key`·`job_failed`·`amount_mismatch`. 한 줄 JSON이고 키·토큰·전체 이메일은 들어 있지 않다. 관리자 환불은 `[billing-admin]` 로그가 남는다.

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
- 관리자 환불은 UI 없이 `POST /admin/billing/refund`(`docs/API_SPEC.md` § 결제·구독 Phase 3-1)로만 한다. 환불 금액 계산·청약철회 기간 같은 정책 의존부는 3-3(Q2 결정 뒤)이다.
- **환불이 `unknown`(또는 `requested`)에 멈췄을 때** — 아래 "런북: 미확정 환불"
- 로그에 `[billing-alert] paid_unapplied`가 찍히면(토스는 승인인데 주문 반영 실패) 해당 `order_id`를 `payment_orders`·`payment_attempts`와 토스 개발자센터 결제 내역으로 대조한다. `duplicate_paid`는 같은 기간 중복 승인이며 대사가 자동 전액 취소한다(`duplicate_refund_failed`면 수동 확인).

### 런북: 미확정 환불(`payment_refunds.status`가 `requested`·`unknown`)

미확정 환불은 그 주문의 잠금이다(`payment_refunds_one_open_per_order`) — 열려 있는 동안 같은 주문의 새 환불은 `409 refund_in_progress`다. 서버는 **취소를 다시 보내지 않는다**(토스 취소 API의 Idempotency-Key 지원이 확인되기 전에는 재전송이 안전하다고 증명할 수 없다). 대신 다음 순서로 저절로 정리된다.

1. 같은 `idempotencyKey`로 다시 부르거나 tick(10분마다)의 대사가 토스 주문을 **조회만** 한다. 토스에 이번 금액만큼 취소가 있으면 `done`으로 반영(주문 `canceled`/`partial_canceled`, 권한 조정 포함).
2. 환불 요청 뒤 **30분**(`REFUND_UNRESOLVED_RELEASE_MS`)이 지나도 토스에 취소가 없으면 `failed`(`error_code = 'UNRESOLVED_RELEASED'`)로 바꿔 잠금을 풀고 `[billing-alert] refund_unresolved_released`를 **한 번** 남긴다. 30분은 tick 3회 분량이다(취소 호출 타임아웃은 3-2a부터 65초). 같은 키 재호출과 tick이 동시에 정리해도 실제로 상태를 바꾼 쪽만 알린다. 중복 결제 자동 취소(`system:duplicate`)가 이렇게 풀리면 `refund_unresolved_released` 대신 `duplicate_refund_failed` 1건만 남는다.
   - 토스 조회의 취소 합계는 `cancels[].cancelStatus`가 `DONE`(값이 없으면 DONE으로 본다)인 건만 더한다.
3. 토스가 4xx로 거절해도 곧바로 실패로 적지 않고 먼저 조회한다(이미 취소된 결제면 `done`). 조회까지 실패하면 `unknown`으로 두고 1·2가 정리한다.

오너가 할 일:

- `refund_unresolved_released` 알림을 받으면 토스 개발자센터에서 그 `orderId`의 취소 내역을 확인한다. **취소가 없으면** 새 `idempotencyKey`로 `POST /admin/billing/refund`를 다시 보낸다(같은 키는 `409`). **취소가 있으면**(30분 뒤 늦게 반영된 드문 경우) 새로 보내지 말고 DB를 맞춘다 — 개발자와 함께 `billing_apply_refund`가 아닌 수동 SQL로 `payment_orders.canceled_amount`·`status`를 토스 값에 맞춘다.
- 지금 열려 있는 환불 보기: `select id, payment_order_id, amount, status, requested_by, created_at from payment_refunds where status in ('requested','unknown') order by created_at;`
- 중복 결제 자동 취소가 실패하면(`duplicate_refund_failed`) 그 주문은 `attention = 'duplicate_refund_failed'`로 바뀌어 **다시 자동 시도·재알림하지 않는다**. 토스에서 확인한 뒤 관리자 환불을 `entitlementAction: "none"`(구독 불변 — 같은 기간의 다른 결제가 이용 기간을 이미 주고 있다)으로 보내 처리한다. `duplicate_refund_pending`은 같은 주문에 다른 환불이 진행 중이라는 뜻이며 위 1·2가 끝나면 다음 tick에 자동 취소가 다시 시도된다.

### 토스 호출 타임아웃·오류 처리 (결제 3-2a)

- **타임아웃(`tossHttpClient.ts`)**: 자동결제 승인·결제 취소·빌링키 발급·빌링키 삭제(·3-2 거래 조회)는 **65초**(`TOSS_LONG_TIMEOUT_MS`, 토스 문서: 승인·거래 조회 최대 60초), 결제 조회(GET)는 **30초**(`TOSS_LOOKUP_TIMEOUT_MS`). 새 env는 없다.
- **웹**: 브라우저 타임아웃은 첫 결제 확인(`checkout/confirm`) **180초**, 재결제(`retry`)·카드 변경 확인(`card/change/confirm`)·해지 취소(`cancel/undo`, 결제일 당일이면 즉시 갱신) **120초**, 그 밖의 요청 30초다. 화면 변화는 없다.
- **연쇄 값**:
  - 첫 결제 서버 최악 = 발급 65 + 승인 65 + 조회 30 = 160초 < 웹 180초
  - 재결제·해지 취소 즉시 갱신 최악 = 승인 65 + 조회 30 = 95초, 카드 변경 = 발급 65초 + 저장 < 웹 120초
  - tick: 갱신 예산 480초(마지막 청구 시작 ≤ 385초) → 전체 상한 530초(Apple 포함) < Cron `--max-time 540` < lease TTL 600초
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
| 3 | **결제 취소 `Idempotency-Key` 지원** | `POST /v1/payments/{paymentKey}/cancel`에 `Idempotency-Key`(= `payment_refunds.idempotency_key`)를 보낸다. 지원·재생 동작과 유효 기간이 다르면 응답 유실 시 재취소 방지 근거가 약해진다(서버는 유실 시 주문 조회로 확정하므로 이중 취소는 막지만 확인한다) |
| 4 | 영수증 URL(`receipt.url`) 공개 범위·유효 기간 | 결제내역 `receiptUrl`로 그대로 노출한다 |
| 5 | 테스트 키로 빌링 갱신·거절 시나리오 재현(`TossPayments-Test-Code`) | 갱신 실패·past_due 실결제 시험의 가능 범위. 서버 코드는 이 헤더를 넣지 않는다 |
| 6 | 빌링 승인 호출 간 rate limit | 한 번에 최대 50건 순차 처리(`RENEWAL_BATCH_LIMIT`) |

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
