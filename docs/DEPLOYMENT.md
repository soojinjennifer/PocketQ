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
