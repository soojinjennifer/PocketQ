# 12/29 최종 점검 · 12/30 유료 판매 시작 체크리스트 (오너용)

- **2026-12-23 정정: 판매 시작일은 미정이고 12/30은 목표일이다.** 오답노트를 먼저 안정화하고 카드 심사가 끝난 뒤 날짜를 정한다. 7절의 선택 B(종료일 미정)로 진행 중이다. 아래의 12/29·12/30은 "판매 시작 전날·당일"로 읽고, 유료 전환(4.2)은 `open_promo_end_at`을 판매 시작 시각으로 함께 바꾼다.
- **2026-12-25: 크레딧 충전으로 먼저 연다.** 순서는 `docs/CREDIT_OPENING_CHECKLIST_2026-12-30.md`를 따른다. 이 문서는 Basic을 열 때 쓴다.
- 작성: 2026-12-20. 모든 시각은 **KST**(DB에는 UTC로 저장된다. Render Cron 스케줄도 UTC다).
- 근거: `docs/DEPLOYMENT.md`("결제 열기", "결제·구독 Phase 3-1 적용", 3-2·3-3, "보호자 동의 메일(NCP) 적용", "선불 크레딧 C1 적용"), `render.yaml`, `apps/api/src/config/env.ts`, `supabase/migrations/*billing*`·`20270202~20270204`, `docs/legal/POLICY_2026-12.md`, `docs/legal/FACT_CHECKS.md`.
- 코드와 문서가 다르면 **코드를 기준으로 썼다**. 다른 곳은 본문에 **확인 필요**로 표시하고 맨 끝 목록에 모았다.
- 운영 도메인: 웹 `https://pocketq.groundmoyo.com`, API `https://pocketq-api.groundmoyo.com`. (`app.groundmoyo.com`은 "내편문서" 도메인이다. 건드리지 않는다.)

## 0. 시작 전에 꼭 지킬 것

- **비밀 값(키·토큰·시크릿)은 Render 대시보드와 비밀번호 관리자에만 넣는다.** 저장소·채팅·스크린샷·메모 앱에는 넣지 않는다. 이 문서에도 이름과 만드는 방법만 적었다.
- curl에 쓰는 시크릿은 **셸에 직접 넣는다. `apps/api/.env`를 `source`하지 않는다**(로컬 키가 섞이고 셸 기록에 남는다). 화면에 보이지 않고 기록에도 남지 않게 넣는 방법:
  ```bash
  read -rs CRON_SECRET && export CRON_SECRET   # 붙여 넣고 Enter. 화면에 안 보인다.
  # 작업이 끝나면
  unset CRON_SECRET OLD_CRON_SECRET
  ```
  `echo $CRON_SECRET`처럼 값을 출력하지 않는다. 화면 공유 중에는 Render의 값 보기(눈 아이콘)를 누르지 않는다.
- Render에서 환경변수를 저장하면 그 서비스가 다시 배포된다(약 1분). 여러 개를 바꿀 때는 한 번에 저장한다.
- `billing_settings`는 서버가 **60초 캐시**한다. SQL로 바꾼 값은 늦어도 60초 뒤에 반영되고, 재시작은 필요 없다.

## 1. 한눈에 보는 순서표

| 언제 | 할 일 | 절 |
|---|---|---|
| **지금 ~ 12/22 18:00 전** | CRON_SECRET 회전(값이 스크린샷에 노출됨) | 2.1 |
| 지금 ~ 12/22 18:00 전 | `LEGAL_NOTICE_MAIL_ENABLED=true` 저장, `pocketq-legal-notice-tick` Cron 완성, 미리보기 다시 확인 | 2.2 |
| 12/22 18:00 이후 | 개정 안내 메일 발송 진행 확인 | 2.2 |
| 12/29 이전 (토스 계약 상황에 따라) | 토스 라이브 키를 받았는지 확인. 못 받았으면 **7절을 읽고 12/27까지 방향을 정한다** | 7 |
| 12/29 이전 | 키 만들기: `BILLING_ENCRYPTION_KEY`, `BILLING_ADMIN_TOKEN` | 2.3 |
| 12/29 이전 | `pocketq-api` 유료 인스턴스 확인 | 2.4 |
| **12/29 당일** | ① 운영 DB 상태 점검(SQL) | 3.1 |
| 12/29 당일 | ② 이번 API 배포 + 환경변수 일괄 입력 | 3.2 |
| 12/29 당일 | ③ 배포 직후 `20270204000000_consent_ip_ua_purge.sql` 적용 | 3.3 |
| 12/29 당일 | ④ 결제 tick Cron Job(`pocketq-billing-tick`) 만들기 | 3.4 |
| 12/29 당일 | ⑤ 관리자 환불 인증 확인(환불은 일어나지 않음) | 3.5 |
| 12/29 당일 | ⑥ 고지 문구·버전·판매 시작 시각 입력(`checkout_opens_at`) | 3.6 |
| 12/29 당일 | ⑦ 무료 프로모션 종료 시각 확인 → **`paid_mode_enabled = true`**, 갱신 스위치는 닫힌 채로 둔다 | 4 |
| **12/30 00:00 이후** | 무료 프로모션이 자동 종료되고 판매가 시작된다 → 스모크 테스트 | 5 |
| 12/30 00:00 이후 | (오너가 정하면) `GUARDIAN_NOTIFIER=ncp` | 5.7 |
| 1/26까지 | 토스 웹훅 등록, `TOSS_WEBHOOK_SECRET` | 4.3 |
| 1/27 | 갱신 dry-run 켜기 | 4.3 |
| **1/28 22:00까지** | 실제 청구로 전환(`renewal_dry_run = false`) | 4.3 |

## 2. 12/29 이전

### 2.1 CRON_SECRET 회전 (지금 바로)

예전 값이 스크린샷에 보였으므로 새 값으로 바꾼다. 예전 값을 아는 사람은 `/internal/billing/*`와 `/internal/legal-notice/*`(개정 안내 메일 발송 포함)를 부를 수 있다.

- [ ] **새 값 만들기**(로컬 터미널, 출력은 바로 비밀번호 관리자에 붙여 넣는다):
  ```bash
  node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
  ```
- [ ] **Render → `pocketq-api` → Environment**: `CRON_SECRET`을 새 값으로 바꾸고 저장 → 재배포. Logs에 `PocketQ API listening`이 나올 때까지 기다린다.
- [ ] **Render → 모든 Cron Job → Environment**: 같은 새 값으로 `CRON_SECRET`을 바꾼다.
  - `pocketq-legal-notice-tick`
  - `pocketq-billing-tick`(아직 없으면 3.4에서 만들 때 새 값을 넣는다)
  - API와 Cron 값이 다른 동안(1~2분) Cron 호출은 401이다. 10분 간격이라 영향은 거의 없다.
- [ ] **확인 1, 새 값이 통하는지**: 각 Cron Job에서 **Trigger Run** → 실행 로그가 HTTP 200인지 본다(`curl -f`라서 401이면 실행이 실패로 표시된다).
  - 직접 확인할 때는 발송이 없는 미리보기를 쓴다:
    ```bash
    read -rs CRON_SECRET && export CRON_SECRET
    curl -sS -o /dev/null -w "%{http_code}\n" -H "Authorization: Bearer $CRON_SECRET" \
      https://pocketq-api.groundmoyo.com/internal/legal-notice/preview
    ```
    기대 `200`.
- [ ] **확인 2, 예전 값이 막히는지**:
  ```bash
  read -rs OLD_CRON_SECRET && export OLD_CRON_SECRET
  curl -sS -o /dev/null -w "%{http_code}\n" -H "Authorization: Bearer $OLD_CRON_SECRET" \
    https://pocketq-api.groundmoyo.com/internal/legal-notice/preview
  curl -sS -o /dev/null -w "%{http_code}\n" -X POST -H "Authorization: Bearer $OLD_CRON_SECRET" \
    https://pocketq-api.groundmoyo.com/internal/billing/tick
  unset OLD_CRON_SECRET
  ```
  둘 다 `401`이어야 한다. 예전 값으로는 아무 작업도 실행되지 않는다. 같은 IP에서 분당 30회 넘게 틀리면 `429`가 나므로 여러 번 반복하지 않는다.
- [ ] 예전 값이 들어간 스크린샷을 지운다(메신저·클라우드 사진첩 포함).
- 되돌리기: 예전 값으로 되돌리지 않는다. 새 값이 문제면 2.1을 다시 해서 또 다른 새 값을 만든다.

### 2.2 법정 고지 메일(12/22 개정 안내)

코드 기준: 발송 창은 `2026-12-22 18:00` 이상 ~ `2027-01-22 00:00` 미만, 대상은 `2026-12-30 00:00` 전에 가입한 회원, 회원당 1회(`legal_notice_deliveries`)다. `LEGAL_NOTICE_MAIL_ENABLED=true`여도 18:00 전 tick은 `reason: "before_window"`로 아무것도 보내지 않는다.

- [ ] Render `pocketq-api` Environment: `LEGAL_NOTICE_MAIL_ENABLED` = `true`(정확히 소문자 `true`) 저장 → 재배포.
- [ ] Cron Job `pocketq-legal-notice-tick`:
  - 리전 `singapore`, 스케줄 `*/10 * * * *`(UTC, 10분마다)
  - 명령 예: `curl -fsS --max-time 120 -X POST -H "Authorization: Bearer $CRON_SECRET" "$LEGAL_NOTICE_TICK_URL"`
  - 환경변수 `CRON_SECRET`(2.1의 새 값), `LEGAL_NOTICE_TICK_URL` = `https://pocketq-api.groundmoyo.com/internal/legal-notice/tick`
  - 이 Cron의 `--max-time` 권장값은 문서에 없다(**확인 필요**, 아래 목록 Q4).
- [ ] 미리보기를 다시 본다(발송 없음):
  ```bash
  curl -sS -H "Authorization: Bearer $CRON_SECRET" https://pocketq-api.groundmoyo.com/internal/legal-notice/preview
  ```
  기대: `"enabled":true`, `"mailerReady":true`, `"webOriginReady":true`, `counts.targets`가 대상 수(지금 10명, 12/30 전 가입자가 늘면 함께 늘어난다), `counts.sent` 0.
- [ ] **12/22 18:10 이후**: 같은 미리보기에서 `counts.sent`가 늘고 `notStarted`가 줄어드는지 본다. Logs `[legal-notice] tick notice-2026-12-22: 시도 …, 성공 …`.
  - `failed`나 `sending`이 0이 아니면 자동으로 다시 보내지 않는다. NCP 콘솔 SENS > Mail > 발송 내역에서 실제 발송 여부를 확인한다. 202 접수는 도착을 뜻하지 않는다.
- 되돌리기(발송 멈춤): `LEGAL_NOTICE_MAIL_ENABLED`를 지우고 저장하거나 Cron Job을 Suspend한다. 이미 보낸 회원에게는 다시 보내지 않는다.

### 2.3 결제용 키 만들기 (값은 비밀번호 관리자에 보관)

- [ ] **`BILLING_ENCRYPTION_KEY`**: base64로 쓴 32바이트 값이다. 빌링키와 보호자 연락처를 암호화한다. **한 번 정하면 바꾸지 않는다.** 바꾸면 저장된 빌링키를 열 수 없고 카드 지문도 다시 계산해야 한다.
  ```bash
  node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
  ```
  비밀번호 관리자에 반드시 백업한다(잃어버리면 모든 정기결제 카드를 다시 등록받아야 한다).
- [ ] **`BILLING_ADMIN_TOKEN`**: 관리자 수동 환불 헤더 `X-Admin-Token`에 쓰는 무작위 값이다.
  ```bash
  node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
  ```
- [ ] **`BILLING_ADMIN_USER_IDS`**: 오너 계정의 Supabase user id다(Supabase → Authentication → Users에서 복사, 여러 개면 쉼표로 구분). 비밀 값은 아니지만 저장소에는 쓰지 않는다.
- [ ] **토스 키**(`TOSS_SECRET_KEY`·`TOSS_CLIENT_KEY`): 토스 개발자센터 → API 키 → **API 개별 연동 키**를 쓴다. 결제위젯 키(`gsk`/`gck`)는 쓰지 않는다. 운영에는 계약 후 받은 **라이브 키 한 쌍**(`live_sk_…`/`live_ck_…`)만 넣는다. 받지 못했으면 7절로 간다.
  - **운영에 테스트 키(`test_…`)를 넣고 판매를 열지 않는다.** 테스트 키는 실제로 청구하지 않으므로 일반 사용자가 돈을 내지 않고 Basic을 얻는다.

### 2.4 Render 인스턴스

- [ ] `pocketq-api`가 유료 인스턴스인지 확인한다(대시보드 → Settings → Instance Type). Free 인스턴스는 15분 동안 요청이 없으면 잠들어 결제 확인과 tick이 콜드스타트에 걸린다. `render.yaml`에는 아직 `plan: free`로 적혀 있다. 대시보드 값이 우선이다(**확인 필요** Q6).

## 3. 12/29 당일 — 배포와 설정

### 3.1 운영 DB 상태 점검 (Supabase SQL Editor, 읽기 전용)

- [ ] 마이그레이션 적용 여부(모두 null이 아니어야 한다):
  ```sql
  select to_regclass('public.billing_settings')        as phase1,
         to_regclass('public.billing_checkout_sessions') as phase2,
         to_regclass('public.payment_refunds')           as phase3_1,
         to_regclass('public.toss_webhook_events')       as phase3_2,
         to_regclass('public.credit_ledger')             as credits,
         to_regclass('public.consent_events')            as consent_events,
         to_regclass('public.legal_notice_deliveries')   as legal_notice;
  select count(*) as first_paid_use_at_column   -- basic_immediate_refund 적용 확인, 기대 1
    from information_schema.columns
   where table_name = 'payment_orders' and column_name = 'first_paid_use_at';
  ```
  - 3-3(`20270112000000_billing_phase3_3.sql`)과 카드사 백필(`20270119000000`)은 테이블을 새로 만들지 않아 위 쿼리로는 확인할 수 없다. 적용 기록(SQL Editor 기록이나 메모)으로 확인한다(**확인 필요** Q7).
- [ ] 현재 `billing_settings`(한 행):
  ```sql
  select open_promo_start_at, open_promo_end_at, paid_mode_enabled,
         trial_days, legacy_trial_days, apple_iap_enabled,
         checkout_opens_at, paid_terms_version, refund_policy_version, refund_notice, refund_policy_url,
         renewals_enabled, renewal_dry_run,
         credits_enabled, credits_per_problem, won_per_credit, chat_limit_per_problem, uncharged_precall_daily_limit,
         updated_at
    from billing_settings;
  ```
  기대(12/29 작업 전):

  | 컬럼 | 기대값 | 비고 |
  |---|---|---|
  | `open_promo_end_at` | `2026-12-29 15:00:00+00`(= 12/30 00:00 KST) | 오너 결정: 12/30 00:00 종료. 다르면 4.1에서 고친다 |
  | `paid_mode_enabled` | `false` | 4절에서 켠다 |
  | `trial_days` / `legacy_trial_days` | `7` / `30` | 바꾸지 않는다 |
  | `apple_iap_enabled` | `false` | 이번 웹 출시 범위 밖 |
  | `checkout_opens_at` | `null` | 3.6에서 넣는다 |
  | `renewals_enabled` / `renewal_dry_run` | `false` / `true` | 1/27까지 그대로 |
  | `credits_enabled` | `false` | 12/30에는 Basic만 판매(POLICY §9). 그대로 둔다 |
  | `chat_limit_per_problem` / `uncharged_precall_daily_limit` | `null`이면 제한 없음 | 결제 화면에 실제 값이 표시된다(FACT_CHECKS F-04). 의도한 값인지 본다 |
- [ ] 가격 확인: `select id, amount, is_active from plans;` → `basic_monthly`, `27000`, `true`. **`plans.amount`는 수정하지 않는다**(바꾸면 고지·재동의 없이 다음 갱신부터 새 금액이 청구된다).

### 3.2 API 배포 + 환경변수 (Render → `pocketq-api`)

배포할 코드: 이번 정책 반영본(동의 기록에 IP·UA를 넣지 않는 코드, 즉시 중도해지, 법정 고지 메일 포함)이 `main`에 머지된 커밋이다. 어떤 커밋을 배포할지는 **확인 필요**(Q1).

- [ ] Environment에 아래 값을 **한 번에** 입력하고 저장한다(저장하면 재배포된다). 표의 "12/30 상태"를 따른다.

  | 키 | 12/30 상태 | 값 / 검증 규칙(코드 기준) |
  |---|---|---|
  | `BILLING_CHECKOUT_ENABLED` | **켬** | 정확히 `true`. 다른 값이면 결제 닫힘 |
  | `TOSS_SECRET_KEY` | **넣음** | `live_sk_…` 형식(정규식 `^(test\|live)_sk_[A-Za-z0-9]+$`). 클라이언트 키와 같은 환경이어야 한다 |
  | `TOSS_CLIENT_KEY` | **넣음** | `live_ck_…` 형식 |
  | `TOSS_LIVE_KEYS_ALLOWED` | **켬**(라이브 키일 때) | 정확히 `true`. 없으면 라이브 키를 넣어도 결제가 닫힌다(`toss_live_keys_not_allowed`) |
  | `BILLING_ENCRYPTION_KEY` | **넣음** | 2.3의 값(base64, 32바이트). 틀리면 `encryption_key_invalid`로 닫힘 |
  | `BILLING_WEB_ORIGIN` | 이미 있음 | `https://pocketq.groundmoyo.com`(끝 슬래시 없음, 운영은 https만) |
  | `TRUST_PROXY_HOPS` | **넣음** | 정수(보통 `1`). 정수가 아니면 무시된다. 값은 **확인 필요**(Q2, 3.2 끝의 확인 방법 참고) |
  | `CRON_SECRET` | 이미 있음 | 2.1의 새 값 |
  | `BILLING_ADMIN_TOKEN` | **넣음** | 2.3의 값 |
  | `BILLING_ADMIN_USER_IDS` | **넣음** | 오너 user id(쉼표 구분). 토큰과 함께 있어야 관리자 환불이 열린다 |
  | `USER_IMMEDIATE_REFUND_ENABLED` | **켬(권장)**, 오너 확인 | 정확히 `true`. 약관 v1.2와 POLICY §2.1·§9가 즉시 중도해지·환불을 약속한다. 마이그레이션 `20270203000000_basic_immediate_refund.sql`은 적용됨. 끄면 `/api/billing/refund-quote`·`/api/billing/cancel-immediate`가 404다(Q3) |
  | `BILLING_RENEWALS_ENABLED` | **넣지 않음** | 1/27에 넣는다(4.3) |
  | `TOSS_WEBHOOK_SECRET` | 넣지 않아도 됨 | 1/26까지(4.3). 없으면 웹훅이 503이고 토스가 다시 보낸다. 갱신을 막지는 않는다 |
  | `TOSS_WEBHOOK_KEY_FORMAT` | 비움 | 실제 수신을 확인한 뒤 `utf8` 또는 `hex`로 고정한다 |
  | `GUARDIAN_NOTIFIER` | **넣지 않음** | 12/30 00:00 처리방침 v1.1 시행 뒤에만 넣는다(DEPLOYMENT D8, 5.7). 비어 있으면 보호자 메일이 503이다. 미성년 결제는 이 값과 무관하게 막힌다(2026-12-20 `minorPaymentPolicy`, 5.7) |
  | `NCP_ACCESS_KEY`·`NCP_SECRET_KEY`·`NCP_MAIL_SENDER_ADDRESS`·`NCP_MAIL_SERVICE_ID` | 이미 있음 | 법정 고지 메일과 보호자 메일이 함께 쓴다. `NCP_MAIL_API_BASE_URL`은 넣지 않는다. 예전 이름 `NCP_MAIL_API_URL`이 있으면 지운다 |
  | `LEGAL_NOTICE_MAIL_ENABLED` | 켬 | 2.2 |
  | `IDENTITY_VERIFICATION_ENABLED` / `PORTONE_*` | **넣지 않음** | 본인확인 업체 미계약(FACT_CHECKS F-16) |
  | `APPLE_IAP_SERVER_ENABLED` / `APPLE_*` | **넣지 않음** | 이번 웹 출시 범위 밖 |
  | `OVERSEAS_CONSENT_ENFORCE_FROM` | 넣지 않음 | 코드가 읽기만 하고 쓰지 않는다(D-1: 미동의 차단 안 함) |

- [ ] 배포 확인(Logs):
  - `PocketQ API listening`
  - `[billing] … 결제를 닫습니다(이유: …)`가 **없어야 한다**. 있으면 이유 코드로 고친다: `switch_off`, `toss_keys_missing`, `toss_keys_invalid`, `toss_live_keys_not_allowed`, `encryption_key_invalid`, `web_origin_invalid`. DB 쪽 이유인 `opens_at_missing`, `not_open_yet`, `terms_missing`, `settings_unavailable`는 3.6 전에는 정상이다.
  - `[billing] … TRUST_PROXY_HOPS가 없습니다` 경고가 없어야 한다.
  - `guardian_notifier_config_invalid`가 없어야 한다.
- [ ] `TRUST_PROXY_HOPS` 값 확인 방법(Q2): DEPLOYMENT의 기존 실측 방법(`subscription_consents.ip`를 내 공인 IP와 비교)은 **이번 코드에서 쓸 수 없다**. 이번 코드는 동의 기록에 IP를 넣지 않는다(항상 null). 남은 방법:
  1. Render 공식 문서에서 Web Service 앞단 프록시 홉 수를 확인한다.
  2. 보조 확인: 네트워크 A(집 Wi-Fi)에서 틀린 시크릿으로 `POST /internal/billing/tick`을 31번 보내 `429`를 받은 직후, 네트워크 B(휴대폰 테더링)에서 1번 보낸다. B에서 `401`이 나오면 IP를 구분하고 있다는 뜻이다. B도 `429`면 모든 호출이 프록시 IP 하나로 세어지는 것이므로 값을 1 올려 재배포한다.
  - 값이 실제 홉 수보다 크면 사용자가 보낸 `X-Forwarded-For`를 믿게 되어 IP를 속일 수 있다. 필요 이상으로 올리지 않는다.
- [ ] 동작 확인(로그인한 브라우저 → 개발자도구 → Network에서 `GET /api/billing/status` 응답):
  - `checkoutAvailable: false`(3.6 전), `entitlement: "open_promo"`, `openPromoEndAt: "2026-12-29T15:00:00.000Z"`.
- 되돌리기: 이전 배포로 Rollback(Render → Events → 이전 배포 → Rollback). SQL은 추가 위주라 이전 코드가 새 컬럼을 무시한다. 단 3.3을 이미 적용했다면 이전 코드가 다시 IP·UA를 기록하므로, 다시 배포한 뒤 3.3을 한 번 더 실행한다.

### 3.3 이번 배포 후 적용: `20270204000000_consent_ip_ua_purge.sql`

> **상태(2026-12-21)**: 운영 DB에 이미 적용했다(`pocketq-api` 수동 배포 뒤). 남은 IP·UA 행 `subscription_consents` 0·`guardian_consents` 0(적용 전 2·1). 12/29에는 아래 확인 쿼리만 다시 돌려 0인지 본다. 그 사이 이전 코드로 되돌린 배포가 있었다면 한 번 더 실행한다.

**순서 고정: 3.2 API 배포가 끝난 뒤에 적용한다.** 순서가 바뀌면 그 사이 새 기록에 IP·UA가 다시 남는다. 그때는 이 파일을 한 번 더 실행한다.

- [ ] 적용 전 확인(결과가 비어 있어야 한다. 비어 있지 않으면 적용하지 말고 개발자와 확인):
  ```sql
  select event_object_table, trigger_name, action_timing, event_manipulation
    from information_schema.triggers
   where event_object_schema = 'public' and event_object_table in ('subscription_consents', 'guardian_consents');
  ```
- [ ] SQL Editor에 `supabase/migrations/20270204000000_consent_ip_ua_purge.sql` 내용을 그대로 붙여 넣어 실행한다. 한 트랜잭션이고, 기존 값을 null로 바꾸기만 한다. 컬럼은 지우지 않는다.
- [ ] 적용 뒤 확인(둘 다 `0`):
  ```sql
  select count(*) from subscription_consents where ip is not null or user_agent is not null;
  select count(*) from guardian_consents
   where decided_ip is not null or decided_user_agent is not null or revoked_ip is not null or revoked_user_agent is not null;
  ```
- 되돌리기: 없다(지운 값은 복구할 수 없다). 다시 실행해도 안전하다(두 번째 실행은 0행).

### 3.3-1 선불 크레딧 C1·C2 SQL: 이미 적용됨 (2026-12-21)

**상태(2026-12-21)**: 토스 단건결제 심사(테스트 키 결제창 확인)를 위해 오너 요청으로 운영 DB에 순서대로 적용했다. `credits_enabled = false`(일반 회원에게는 닫힘)는 그대로다.

- 적용 순서: `20270126000000_billing_credits.sql`(C1) → `20270204000000_consent_ip_ua_purge.sql`(3.3) → `20270206000000_billing_credits_c2.sql`(C2).
- **테스트 브랜치에 먼저 적용하지 않고 운영에 바로 적용했다**(원래 계획과 다름). 대신 적용 직후 운영에서 다음을 확인했다:
  - C1·C2 함수 본문 md5가 파일과 일치(C1 10개, C2 12개. `credit_hold`는 C2의 FIFO 본문). 옛 `credit_order_begin_confirm(text, text)`는 없음.
  - `supabase/checks/billing_credits_c2_verify.sql` V1~V7 모두 기대값과 같음. V4~V6b는 끝에서 일부러 오류를 내 롤백되게 돌렸고, 돌린 뒤 `credit_orders`·`credit_refunds`·`credit_lots`·`credit_ledger`·`credit_charges`·`credit_accounts`가 모두 0행인 것을 확인했다.
- [ ] 12/29에는 확인만 한다: `credits_enabled = false`(3.1), `select public.credit_reconcile_report();` → `{"accounts": [], "orders": [], "charges": []}`.
- [ ] 심사 계정(`CREDITS_REVIEW_USER_IDS`)으로 테스트 충전을 했다면 라이브 키로 바꾸기 전에 정리한다(`docs/DEPLOYMENT.md` C2 "전환 전에 할 일").

### 3.4 결제 tick Cron Job 만들기 (`pocketq-billing-tick`)

- [ ] Render → New → Cron Job:
  - 이름 `pocketq-billing-tick`, 리전 `singapore`, 스케줄 `*/10 * * * *`(UTC)
  - 명령: `curl -fsS --max-time 540 -X POST -H "Authorization: Bearer $CRON_SECRET" "$BILLING_TICK_URL"`. `--max-time`은 **540**이다(120이 아니다). tick 한 번이 최대 약 530초 걸린다.
  - 환경변수 `CRON_SECRET`(= `pocketq-api`와 같은 새 값), `BILLING_TICK_URL` = `https://pocketq-api.groundmoyo.com/internal/billing/tick`
  - Render Cron의 실행 시간 한도가 540초 이상인지(**확인 필요** Q5)
- [ ] Trigger Run → 로그 확인. 직접 확인:
  ```bash
  curl -sS -X POST -H "Authorization: Bearer $CRON_SECRET" https://pocketq-api.groundmoyo.com/internal/billing/tick
  ```
  기대(구독이 없을 때): `"ran":true`, `"renewals":{…"dryRun":true,"enabled":false}`, `reconcile`·`expired`가 숫자. 동시에 두 번 부르면 하나는 `"ran":false,"leaseHeld":true`를 받는다(정상). `401` = 시크릿 불일치, `503` = API에 `CRON_SECRET`이 없음.
- [ ] Logs 알림 규칙: `[billing-alert]` + `"level":"critical"`이면 즉시(메일·푸시), `"level":"warn"`이면 매일 확인한다.
- 되돌리기: Cron Job Suspend. 대사·만료·갱신이 모두 멈추고, 30분 넘게 tick이 없으면 다음 tick에 `tick_gap` 경고가 난다.

### 3.5 관리자 환불 인증 확인 (환불은 일어나지 않음)

- [ ] 오너 계정으로 로그인한 브라우저에서 Supabase 세션의 access token을 얻는 방법은 **확인 필요**(Q8). 셸에는 `read -rs`로 넣는다.
- [ ] **존재하지 않는 orderId**로 `POST /admin/billing/refund`를 보낸다. 본문 형식은 `docs/API_SPEC.md` "결제·구독 Phase 3-1"에 있다. `orderId`는 영문·숫자·`_-` 6~64자, `idempotencyKey`는 8~128자다. `amount`를 빼면 남은 전액이지만, 주문이 없으므로 환불은 일어나지 않는다.
  ```bash
  read -rs BILLING_ADMIN_TOKEN && export BILLING_ADMIN_TOKEN
  read -rs OWNER_JWT && export OWNER_JWT
  curl -sS -X POST https://pocketq-api.groundmoyo.com/admin/billing/refund \
    -H "Authorization: Bearer $OWNER_JWT" -H "X-Admin-Token: $BILLING_ADMIN_TOKEN" \
    -H "Content-Type: application/json" \
    -d '{"orderId":"launchcheck-notfound-0001","reason":"launch auth check","entitlementAction":"none","idempotencyKey":"launchcheck-0001"}'
  unset BILLING_ADMIN_TOKEN OWNER_JWT
  ```
  기대: `404 order_not_found`(인증은 통과하고 환불은 일어나지 않는다). `401`이면 토큰, 허용 목록, JWT 중 하나가 틀렸다.

### 3.6 고지 문구·버전·판매 시작 시각 (SQL Editor)

결제가 열리는 조건(코드 `checkoutAvailability.ts`): env 쪽(3.2)이 모두 유효하고, `checkout_opens_at`이 not null이며 지금이 그 시각 이후이고, `paid_terms_version`·`refund_policy_version`·`refund_notice`가 비어 있지 않아야 한다. `refund_policy_url`은 없어도 된다.

- [ ] 값을 넣는다(꺾쇠 안은 오너가 정한다):
  ```sql
  update billing_settings set
    paid_terms_version    = '<약관 버전, 예 v1.2>',
    refund_policy_version = '<환불 정책 버전>',
    refund_notice         = '<결제 화면·보호자 화면에 보일 환불 기준 요약>',
    refund_policy_url     = '<환불 조항 URL, 예 https://pocketq.groundmoyo.com/terms-v1.2.html#… 또는 null>',
    checkout_opens_at     = '2026-12-30 00:00+09';
  ```
  - DEPLOYMENT 예시는 `'2026-12-29 00:00+09'`지만, POLICY §7의 판매 시작일은 12/30이다. 또 코드상 무료 이용(무료 프로모션·체험) 중에는 구독 신청이 `409 free_access_active`로 막히고, 12/29에는 모든 회원이 무료 프로모션 중이다. 그래서 12/29에 열어도 실제 결제는 일어나지 않는다. 이 문서는 **12/30 00:00**을 권장한다(Q9).
  - `refund_notice` 문구는 약관 v1.2 환불 조항(7일 미사용 전액, 중도해지 잔여기간 환불, 수수료 없음)과 맞춘다. 공개 문안에 "확인 필요"를 남기지 않는다(FACT_CHECKS).
- [ ] 확인: `select checkout_opens_at, paid_terms_version, refund_policy_version, refund_policy_url, length(refund_notice) from billing_settings;`
- [ ] 12/30 00:01 이후 `GET /api/billing/status`가 `checkoutAvailable: true`가 되는지 본다(5.1).
- 되돌리기(신청만 닫기): `update billing_settings set checkout_opens_at = null;`(60초 안에 반영). 이미 결제한 구독의 이용 권한과 갱신은 그대로다.

## 4. 마지막 단계 — 유료 전환과 갱신 스위치

### 4.1 무료 프로모션 종료 시각 확인

코드 기준 판정(`entitlement.ts`의 `isOpenPromo`):
- `paid_mode_enabled = false`이면 **날짜와 상관없이 모두 무료**다(무료 프로모션이 끝나지 않는다).
- `paid_mode_enabled = true`이면 `[open_promo_start_at, open_promo_end_at)` 동안만 무료다. 그 뒤에는 체험, 구독, 크레딧, 만료 순으로 판정한다.
- 그래서 12/29에 `true`로 켜도 **12/30 00:00 전까지는 아무것도 바뀌지 않는다**. 00:00에 자동으로 종료된다.

- [ ] `select open_promo_end_at from billing_settings;` → `2026-12-29 15:00:00+00`.
- [ ] 다르면(오너 결정: 12/30 00:00 종료):
  ```sql
  update billing_settings set open_promo_end_at = '2026-12-30 00:00+09';
  ```
  제약상 `open_promo_end_at > open_promo_start_at`이어야 한다.

### 4.2 유료 전환 (12/29, 3.2~3.6이 모두 끝난 뒤)

**전제**: 3.2의 결제 env가 유효하고(로그에 "결제를 닫습니다"가 없음) 3.6의 `checkout_opens_at`이 들어가 있다. 결제를 열 수 없는 상태에서 유료 전환을 하면, 12/30 00:00 이후 체험이 끝난 회원은 만료되는데 결제할 방법이 없다. 그 경우에는 켜지 말고 7절로 간다.

- [ ] 갱신 스위치가 닫혀 있는지 먼저 확인한다:
  ```sql
  select renewals_enabled, renewal_dry_run, credits_enabled from billing_settings;  -- 기대 false, true, false
  ```
- [ ] **유료 전환**:
  ```sql
  update billing_settings set open_promo_end_at = '<판매 시작 시각>+09', paid_mode_enabled = true;
  ```
- [ ] 확인: `select paid_mode_enabled, open_promo_end_at, checkout_opens_at, updated_at from billing_settings;`
- [ ] 60초 뒤 `GET /api/billing/status`가 여전히 `entitlement: "open_promo"`이고, `notice.message`가 `오픈 기념 무료 이용 중 · <판매 시작 전날>까지`인지 본다. 날짜 표기는 `open_promo_end_at - 1ms`의 KST 날짜다.
- 되돌리기(비상): `update billing_settings set paid_mode_enabled = false;`. 60초 안에 모든 회원이 다시 무료가 된다. 이미 결제한 구독은 그대로 유지된다.

### 4.3 갱신(정기결제) 스위치 순서

갱신 청구는 아래 네 가지가 **모두** 참일 때만 일어난다. ① env `BILLING_RENEWALS_ENABLED=true` ② env 결제 설정 유효 ③ DB `renewals_enabled = true` ④ DB `renewal_dry_run = false`. 청구 시각은 결제일 03:00 KST 이후(`next_billing_at + 3시간`)다.

**첫 갱신 날짜(확인 필요 Q10)**: DEPLOYMENT와 L1은 "12/29에 결제한 사람이 있으면 1/29 03:00"이라고 적었다. 하지만 코드상 12/29에는 모든 회원이 무료 프로모션 중이라 결제할 수 없다(`free_access_active`). 그래서 코드 기준 가장 이른 대상은 **12/30 결제자, 즉 1/30 03:00**이다. 아래 표는 보수적으로 DEPLOYMENT의 1/29 기준을 따른다. 정확한 날짜는 1/27~28에 미리보기의 가장 이른 `attemptAt`으로 정한다.

| 시점 | 어디서 | 작업 | 확인 |
|---|---|---|---|
| 12/29 | — | 아무것도 켜지 않는다. tick은 대사·만료만 한다 | tick 응답 `renewals.enabled: false`, `dryRun: true` |
| ~1/26 | 토스 개발자센터, Render env | 웹훅 등록(`https://pocketq-api.groundmoyo.com/api/billing/webhook`, 이벤트 `BILLING_DELETED`만, 테스트 MID 먼저 → 라이브), `TOSS_WEBHOOK_SECRET` 입력 | Logs `[toss-webhook] {…"variant":…}` → 그 값으로 `TOSS_WEBHOOK_KEY_FORMAT` 고정. 갱신을 켜기 위한 조건은 아니다 |
| 1/27 | Render env → SQL | `BILLING_RENEWALS_ENABLED=true` 저장(재배포) → `update billing_settings set renewals_enabled = true;` (**`renewal_dry_run`은 true 그대로**) | 미리보기(아래) `switches`의 `envEnabled`·`configOk`·`dbEnabled`가 true, `dryRun` true, `charging` false. Logs `[billing-renewal] dry-run 대상 구독 …` |
| 1/27~28 | 셸, SQL | 미리보기 목록을 SQL과 1:1로 맞춰 본다. `summary.amount` = `ok` 수 × 27,000. `ok`가 아닌 항목(`no_card`·`guardian_missing`·`inflight`·`already_ordered`)은 원인을 본다 | 일일 대조 `GET /internal/billing/reconcile-report` 불일치 0 |
| **1/28 22:00까지** (가장 이른 `attemptAt`이 1/30 03:00으로 확인되면 1/29 22:00까지) | SQL | `update billing_settings set renewal_dry_run = false;` | 미리보기 `charging: true`, 다음 tick 응답 `dryRun: false` |
| 첫 대상 03:00 이후 | 셸, Logs | 실시간으로 지켜본다 | tick 응답 `renewals.charged` = 미리보기 `ok` 수, `failed`·`unknown` 0. 대상 회원 `nextBillingDate`가 한 달 뒤. `[billing-alert]` critical 0 |
| 결제일 12:00 | Logs | 반영되지 않은 active 구독이 있으면 `renewal_overdue`(critical) | 0건 |

```bash
# 미리보기(읽기 전용). 시각은 Z(UTC)로 쓴다. 아래는 1/29 00:00 ~ 2/1 00:00 KST.
curl -sS -H "Authorization: Bearer $CRON_SECRET" \
  "https://pocketq-api.groundmoyo.com/internal/billing/renewal-preview?from=2027-01-28T15:00:00Z&to=2027-01-31T15:00:00Z"
```
```sql
select id, next_billing_at, current_period_end, billing_anchor_day
  from subscriptions where provider = 'toss' and status = 'active' order by next_billing_at;
```

- **dry-run을 첫 대상 03:00 뒤까지 켜 두지 않는다.** dry-run은 청구하지 않으므로 그 구독은 갱신되지 않은 채 기간이 끝난다.
- 갱신 즉시 중지: `update billing_settings set renewals_enabled = false;`(60초 안). 이미 시작된 주문은 대사가 조회로 마무리하고 다시 청구하지 않는다.

## 5. 12/30 00:00 이후 — 켠 뒤 스모크 테스트

- [ ] **5.1 상태 전환**(00:01 이후, 브라우저 Network의 `GET /api/billing/status`):
  - `checkoutAvailable: true`
  - 체험이 끝난 계정은 `entitlement: "expired"`, 체험 중인 계정은 `"trial"`(30일 기존 체험 회원 포함), 구독자는 `"basic_active"`
  - 같은 시각 Logs에 `[requireEntitlement]` 오류가 몰리지 않는지 본다.
- [ ] **5.2 공지·안내 배너**:
  - 법정 고지 배너: 12/22 18:00 ~ 1/29 23:59:59에 보이고, 12/30 00:00부터 시행 후 문구로 바뀐다(`legalNotices.ts` 코드 기준).
  - 결제 안내 배너: 무료 프로모션 배너가 사라지고, 체험 중이면 `무료 체험이 N일 남았어요`, 만료면 만료 안내가 보인다.
- [ ] **5.3 구독 신청 화면**(체험이 끝난 성인 테스트 계정, 웹 `https://pocketq.groundmoyo.com`):
  - 설정 → 구독 신청 진입점이 보인다.
  - 금액 27,000원/월, 환불 요약(`refund_notice`), 약관 링크, 한도 표시(`chat_limit_per_problem` 등)가 보인다.
  - 체험 중 계정으로 신청하면 "무료 체험이 끝난 뒤 구독할 수 있어요…"(409 `free_access_active`)가 나와야 정상이다.
- [ ] **5.4 실결제 1건 → 즉시 취소·환불**(오너 본인 카드, 오너가 직접 결제):
  1. 체험이 끝난 오너 계정에서 Basic을 신청하고 카드를 등록해 결제한다.
  2. 결과를 확인한다: `GET /api/billing/subscription`의 `status: active`, 설정 화면 결제내역에 영수증 링크가 있다. 토스 개발자센터에도 같은 주문이 있다.
     ```sql
     select order_id, status, amount, approved_amount, paid_at, period_start, period_end
       from payment_orders order by created_at desc limit 3;
     ```
  3. **AI 기능을 쓰지 않은 채로**(7일 미사용 전액 환불 조건) 즉시 해지·환불을 한다.
     - `USER_IMMEDIATE_REFUND_ENABLED=true`이면: 설정 → 구독 관리 → 즉시 해지·환불. 견적이 27,000원인지 보고 실행한다.
     - 꺼 두었다면: 관리자 수동 환불(`docs/DEPLOYMENT.md` "런북: 관리자 수동 환불(Q2)", `entitlementAction: "revoke_now"`).
  4. 확인: 주문 `status = 'canceled'`, `canceled_amount = 27000`, 구독 `refunded`, 토스 개발자센터에 취소 내역이 있다. 미확정 환불이 남지 않았는지 본다:
     ```sql
     select id, status, amount, resend_count, last_toss_code from payment_refunds order by created_at desc limit 3;
     ```
     `unknown`·`requested`가 남으면 DEPLOYMENT "런북: 미확정 환불"을 따른다.
  5. 이 계정의 남은 상태(`refunded`)를 기록해 둔다. 테스트 주문은 일일 대조에서 정상 취소로 잡힌다.
- [ ] **5.5 설정 화면**: 구독 관리(해지 예약, 해지 취소, 카드 변경), 결제내역, 영수증 링크, 약관 v1.2·처리방침 v1.1 링크가 열린다.
- [ ] **5.6 tick 응답과 알림 로그**:
  - `POST /internal/billing/tick` → `ran: true`, `renewals.enabled: false`, `reconcile.checked`가 5.4의 주문을 반영한다.
  - Logs `[billing-alert]` critical 0건. `paid_unapplied`·`amount_mismatch`가 있으면 즉시 대조한다.
  - 04:30 이후 첫 일일 대조: `curl -sS -H "Authorization: Bearer $CRON_SECRET" https://pocketq-api.groundmoyo.com/internal/billing/reconcile-report` → 그날 `mismatches: 0`.
  - 동의 이력이 쌓이는지 본다(12/30부터 기록, IP·UA 없음): `select count(*) from consent_events where occurred_at > '2026-12-30 00:00+09';`.
- [ ] **5.7 (오너가 정하면) 보호자 메일 `GUARDIAN_NOTIFIER=ncp`**: 처리방침 v1.1(NAVER Cloud 위탁 항목)이 12/30 00:00에 시행된 **뒤에만** 넣는다(D8). ~~**먼저 Q12를 결정한다.** … `ncp`를 켜면 미성년이 본인확인 없이 보호자 이메일 동의만으로 결제할 수 있게 된다. 비워 두면 미성년 결제는 503으로 막힌다.~~ **(2026-12-20 갱신)** 오너 결정(약관 v1.2 제6조의8 제2항대로)에 따라 코드(`minorPaymentPolicy.ts`)가 보호자 본인확인 절차 전에는 만 19세 미만 Basic(토스·Apple) 결제를 막는다. 이제 **`GUARDIAN_NOTIFIER=ncp`를 켜도 미성년 결제는 열리지 않는다** — 보호자 동의 요청 POST는 발송기 여부와 상관없이 `403 guardian_consent_required`(`details.reason: "guardian_verification_unavailable"`)이고, 이미 승인된 동의가 있어도 `checkout/start`·`confirm`·`retry`·Apple 구매 자격이 같은 403이다. env로 여는 스위치는 없다(코드 상수 `GUARDIAN_IDENTITY_FLOW_READY = false`). `ncp`는 만 14세 미만 가입 보호자 동의 메일 등 결제 밖 용도로만 의미가 있다.
  - 스위치 전 확인 SQL(정책 이전에 열린 미성년 결제가 있는지, Supabase SQL Editor). 둘 중 하나라도 0이 아니면 **오너에게 알린다**(기존 구독은 갱신·해지 규칙대로 유지되고 이 변경으로 바뀌지 않는다):
    ```sql
    -- ① 만 19세 미만 + 구독(토스·Apple)이 이용 중·해지 예약·결제 실패 상태인 수, provider별
    select s.provider, count(*) from subscriptions s join profiles p on p.id = s.user_id
     where p.age_declaration = 'minor_under_19'
       and s.status in ('active', 'cancel_scheduled', 'past_due')
     group by s.provider;
    -- ② 승인된 보호자 동의 수
    select count(*) from guardian_consents where status = 'approved';
    ```
  - 켠다면: 저장 → 재배포 → Logs에 `guardian_notifier_config_invalid`가 없는지 확인 → 오너 본인 주소로 동의 요청 1회 → 수신하고 SPF·DKIM·DMARC PASS를 확인한다.
  - 되돌리기: `GUARDIAN_NOTIFIER`를 지우고 재배포. 이미 보낸 링크는 계속 동작한다.

## 6. 비상 롤백 요약

| 상황 | 가장 빠른 조치 | 어디서 | 반영 |
|---|---|---|---|
| 구독 신청만 막기 | `update billing_settings set checkout_opens_at = null;` | SQL | 60초. 갱신·이용 권한 영향 없음 |
| 유료 전환 취소(모두 무료로) | `update billing_settings set paid_mode_enabled = false;` | SQL | 60초. 결제한 구독은 유지 |
| 갱신 청구 멈춤 | `update billing_settings set renewals_enabled = false;` (또는 env `BILLING_RENEWALS_ENABLED` 삭제) | SQL / env | 60초 / 재배포 |
| 결제 기능 전체 정지 | env `BILLING_CHECKOUT_ENABLED` 삭제 | env | 재배포. **신청뿐 아니라 갱신·카드 변경·관리자 환불·토스 조회까지 모두 멈춘다.** 해지·결제내역·만료는 계속 동작 |
| 즉시 해지·환불 끄기 | env `USER_IMMEDIATE_REFUND_ENABLED` 삭제 | env | 재배포. 엔드포인트 404 |
| 정기 작업 전체 정지 | Cron Job `pocketq-billing-tick` Suspend (더 강하게는 `CRON_SECRET` 삭제 → `/internal/*` 503. 이때 법정 고지 메일 tick도 멈춘다) | Render Cron / env | 즉시 / 재배포 |
| 법정 고지 메일 정지 | Cron Job `pocketq-legal-notice-tick` Suspend 또는 `LEGAL_NOTICE_MAIL_ENABLED` 삭제 | Render | 즉시 / 재배포 |
| 관리자 환불 닫기 | `BILLING_ADMIN_TOKEN` 또는 `BILLING_ADMIN_USER_IDS` 삭제 | env | 재배포 |
| 보호자 메일 정지 | `GUARDIAN_NOTIFIER` 삭제 | env | 재배포 |
| 크레딧(켰다면) 끄기 | `update billing_settings set credits_enabled = false;` | SQL | 60초 |
| API 코드 되돌리기 | Render → Events → 이전 배포 Rollback | Render | 재배포. 되돌리기 전에 `select count(*) from payment_orders where status = 'duplicate';`가 0인지 확인한다. 3.3 이후 되돌렸다면 다시 배포한 뒤 3.3을 한 번 더 실행한다 |

## 7. 토스 계약 미완료 시 (오너가 정한다)

FACT_CHECKS F-02(토스 빌링 계약, 과세)는 아직 확인 전이다(보안 서류 회신 대기). **12/29까지 라이브 키가 없으면 판매를 열 수 없다.** 테스트 키로 판매를 열면 실제로 청구되지 않아 사용자가 돈을 내지 않고 Basic을 얻는다. 아래는 결정이 아니라 선택지와 영향이다. **12/27까지 하나를 골라 주세요.**

공통 사실(코드 기준):
- 판매를 열지 못한 채 `paid_mode_enabled = true`이고 무료 프로모션이 끝나면, 체험이 끝난 회원은 `expired`(AI 사용 불가)가 되는데 결제할 방법이 없다. 그래서 **판매를 열 수 없으면 무료 이용을 어떤 방식으로든 이어 가야 한다.**
- 12/22 개정 안내(메일·배너·약관 v1.2 변경표)는 "12/30 판매 시작"을 전제로 쓰였다. 날짜가 바뀌면 공지를 바꿔야 한다. POLICY §7에 따르면 공지가 늦어지면 1/22 적용일도 같은 간격만큼 미뤄진다. 약관·처리방침의 시행일 자체를 바꿀지는 법률 검토 사항이다(Q13).

| 선택 | 필요한 설정 | 사용자에게 보이는 것 | 필요한 공지 | 영향·주의 |
|---|---|---|---|---|
| **A. 무료 기간 연장(종료일을 정해서)** | `update billing_settings set open_promo_end_at = '<새 종료 시각>+09';` + `paid_mode_enabled = true`(4.2). `checkout_opens_at`도 같은 시각으로 | 배너 "오픈 기념 무료 이용 중 · <새 날짜 하루 전>까지" | 화면 공지·개별 메일: "판매 시작이 <날짜>로 바뀌고 그때까지 무료" | 그 날짜에 자동으로 유료로 넘어간다. 그때도 키가 없으면 같은 결정을 다시 해야 한다. 첫 갱신 날짜(4.3)도 함께 밀린다 |
| **B. 무료 기간 연장(종료일 미정)** | `paid_mode_enabled = false` 유지(4.2를 하지 않음). `checkout_opens_at`은 null | 결제 안내 배너가 사라진다(무료 프로모션 종료 시각이 지났고 유료 전환이 꺼져 있으면 배너 없음). 모두 계속 무료 | "판매 시작 연기, 정해지면 다시 안내" | 날짜를 정하면 A로 바꾼다. 무료 기간이 길어질수록 AI 비용이 계속 나간다 |
| **C. 판매 시작일만 연기, 무료도 종료** | `paid_mode_enabled = true` + 판매 닫힘 | 체험이 끝난 회원은 만료되고 결제 수단이 없다 | — | **사용자가 쓸 수 있는 경로가 없다.** 이 문서는 권하지 않는다. 고르면 영향을 따로 검토해야 한다 |
| **D. 그 밖(예: 크레딧만 판매, 다른 결제사)** | ~~크레딧 충전 결제(C2)와 화면(C4)이 아직 개발 전이라 12/30에는 불가(POLICY §9)~~ (2026-12-21) C2·C4 코드는 main에 있다(스위치 꺼짐). 크레딧만 팔려면 단건결제 심사 통과·라이브 키, 12A/12D, 별도 고지가 남아 있다(C1·C2 SQL은 2026-12-21 운영 적용 — 3.3-1) | — | — | 개발 일정이 필요하다 |

- 어느 쪽이든 `TOSS_*`·`TOSS_LIVE_KEYS_ALLOWED`는 넣지 않는다. `BILLING_CHECKOUT_ENABLED`는 넣어도 키가 없으면 닫혀 있다(`toss_keys_missing`). 3.3(IP·UA 비우기), 3.4(tick Cron), 2.x(CRON_SECRET 회전, 법정 고지 메일)는 계약과 상관없이 진행한다.
- 토스 심사 계정(`CREDITS_REVIEW_USER_IDS`)을 썼다면, 라이브 키를 넣기 **전에** 그 계정의 테스트 크레딧을 관리자 조정으로 0으로 회수하고 계정을 탈퇴시킨 뒤 env를 지운다(DEPLOYMENT `CREDITS_REVIEW_USER_IDS` 행).
- 키를 받은 날: 3.2(토스 키 3종) → 3.6(`checkout_opens_at`) → 4.2 → 5 순서로 그대로 진행한다.

## 8. 확인 필요 목록

| # | 확인할 것 | 왜 / 근거 |
|---|---|---|
| Q1 | 12/29에 배포할 정확한 커밋(이번 정책 반영본이 `main`에 머지됐는지) | 3.2, 3.3 순서의 전제 |
| Q2 | `TRUST_PROXY_HOPS` 실제 값 | DEPLOYMENT의 실측 방법(`subscription_consents.ip`)은 이번 코드가 IP를 null로 저장해 쓸 수 없다. Render 문서와 3.2의 보조 확인으로 정한다 |
| Q3 | `USER_IMMEDIATE_REFUND_ENABLED`를 12/30부터 켤지 | 약관 v1.2와 POLICY §9가 즉시 중도해지·토스 취소 즉시 실행을 약속한다. 이 문서는 켜기를 권장한다 |
| Q4 | `pocketq-legal-notice-tick` Cron의 `--max-time` 값과 명령 | DEPLOYMENT에 이 Cron 절이 없다. 한 번에 보내는 묶음 크기와 소요 시간 확인 |
| Q5 | Render Cron Job 실행 시간 한도 ≥ 540초, 최소 과금·재시도 정책 | DEPLOYMENT "Render 유료 인스턴스 + Cron Job" |
| Q6 | `pocketq-api` 인스턴스가 유료인지 | `render.yaml`은 `plan: free`. 대시보드 값 확인 |
| Q7 | 3-3(`20270112000000`)·카드사 백필(`20270119000000`) 운영 적용 여부 | 테이블이 새로 생기지 않아 3.1 쿼리로 확인할 수 없다 |
| Q8 | 관리자 환불 확인용 오너 access token(Supabase 세션 JWT)을 얻는 방법 | 운영 문서에 절차가 없다 |
| Q9 | `checkout_opens_at`을 12/29 00:00(DEPLOYMENT 예시)로 할지 12/30 00:00(POLICY §7)으로 할지 | 코드상 12/29에는 `free_access_active`로 결제가 막혀 실질적인 차이는 없다. 이 문서는 12/30을 권장한다 |
| Q10 | 첫 갱신 날짜: 1/29 03:00(DEPLOYMENT·L1)인지 1/30 03:00(코드)인지 | 12/29에는 무료 이용 중이라 결제가 막힌다. 1/27~28 미리보기의 가장 이른 `attemptAt`으로 정한다 |
| Q12 | 12/30 뒤 `GUARDIAN_NOTIFIER=ncp`를 켤지 | ~~D8은 처리방침 v1.1 시행 뒤 허용한다. 하지만 POLICY §9는 본인확인 계약 전 미성년 결제 차단을 요구하고, 코드에는 본인확인이 보호자 결제 흐름에 연결돼 있지 않다~~ (2026-12-20) 미성년 결제 차단은 코드(`minorPaymentPolicy.ts`)가 맡아 `ncp`를 켜도 미성년 결제는 열리지 않는다. 남은 판단은 결제 밖 용도(만 14세 미만 가입 보호자 메일)로 켤지와 5.7 확인 SQL 결과뿐이다 |
| Q13 | 토스 계약 미완료 시 선택(7절)과, 그때 약관·처리방침 시행일과 공지를 어떻게 바꿀지 | FACT_CHECKS F-02, POLICY §7 |
| Q14 | `refund_notice`·`refund_policy_version`·`refund_policy_url`의 확정 문구와 앵커 | 약관 v1.2 환불 조항과 맞춘다. 공개 문안에 "확인 필요"를 남기지 않는다 |
| Q15 | 운영 `chat_limit_per_problem`·`uncharged_precall_daily_limit` 값(null = 제한 없음) | FACT_CHECKS F-04, 결제 화면 표시 |
| Q16 | 과세 유형(27,000원에 VAT 포함인지) | FACT_CHECKS F-02 |
| Q17 | FACT_CHECKS F-11의 `CONSENT_POLICY_VERSION=2026-12-30` | `env.ts`에 이 환경변수는 없다(코드에는 `consent_policy_version` 메타데이터 키만 있다). 운영 배포본의 값을 확인한다 |
| Q18 | 12/22 개별 메일의 발송 근거(현행 처리방침 v1.0 위탁 목록에 NCP가 없음) | FACT_CHECKS F-15 |

## 9. 토스에 확인할 것 (2026-12-20 정리)

저장소 문서(FACT_CHECKS F-02, L1_BILLING Q29·Q39·Q40·Q42, DEPLOYMENT "토스 확인 필요", 이 문서 §7)에 흩어진 미해결 질문을 모았다. 답을 받으면 해당 문서의 항목도 함께 고친다.

### 9.1 계약 담당자에게 (12/30 Basic 판매 전 — 급함)

| # | 확인할 것 | 근거 / 영향 |
|---|---|---|
| T1 | 자동결제(빌링) 추가 계약과 리스크 검토가 12/29까지 끝나는지, 라이브 키(`live_sk_`/`live_ck_`, API 개별 연동 키)를 언제 받는지 | F-02, §7. 안 되면 §7 선택지 A~D **답(2026-12-21): 지금 계약(`nideais043`)에 빌링을 추가할 수 없고 빌링결제로 새로 신청해야 한다.** → 12/30 Basic 판매는 §7 선택 |
| T2 | 과세 유형: 월 27,000원이 VAT 포함인지, 계약상 최종 결제금액 | F-02, Q16 |
| T3 | 등록 홈페이지를 전자책 랜딩에서 `https://pocketq.groundmoyo.com/home.html`로 바꿀 수 있는지 | 메일 초안 |
| T4 | 수풀잉과 내편 문서(`https://app.groundmoyo.com/`)를 한 계약(MID)에 함께 등록할 수 있는지, 따로 MID가 필요한지 | 메일 초안 |
| T5 | 내편 문서가 정기 구독형이 아니어도 자동결제를 쓸 수 있는지(일반결제만 되는지) | 토스 자동결제 정책 |
| T6 | 만 19세 미만 회원 결제에 대해 토스가 요구하는 조건이 있는지 | Q12, 약관 제6조의8 제2항 |

### 9.2 계약 담당자에게 (선불 크레딧 C2 — 12/30 이후, 급하지 않음)

| # | 확인할 것 | 근거 / 영향 |
|---|---|---|
| T7 | 일반결제(카드) 계약이 따로 필요한지, 기존 계약에 포함되는지 | L1 Q29. 확인 전 `credits_enabled` 켜지 않음 **답(2026-12-21): 지금 계약이 단건결제다.** 심사 재개 조건: 등록 URL 1개 회신, 심사용 테스트 계정, 테스트 키 결제창 확인(`CREDITS_REVIEW_USER_IDS`, DEPLOYMENT) |
| T8 | **일반결제 키·MID가 자동결제 키와 따로인지** | L1 Q39. env를 `TOSS_PAYMENT_*`로 따로 둠. 같으면 웹훅 경로를 하나로 합침 **답(2026-12-21): 다르다**(빌링은 새 신청·다른 MID) |

### 9.3 기술 확인 (테스트 키 또는 techsupport@tosspayments.com)

| # | 확인할 것 | 코드가 가정한 값 |
|---|---|---|
| T9 | **같은 `orderId`로 결제창을 다시 열 수 있는지** | L1 Q40. 기본안: 매번 새 주문, 이전 `pending`은 `expired` |
| T10 | **일반결제 승인 유효 시간이 10분인지 30분인지** | L1 Q42. 기본안 10분, 넘기면 `NOT_FOUND_PAYMENT_SESSION` |
| T11 | 계약 전 테스트 키로 빌링 결제 승인까지 되는지 | DEPLOYMENT 236행 |
| T12 | 같은 authKey로 빌링키 발급을 다시 요청하면 결과를 재생하는지, 실제 오류 코드 | DEPLOYMENT "토스 확인 필요" #2, 422행 |
| T13 | 빌링키 삭제에서 404 `NOT_FOUND_BILLING`이 실제로 오는지, 개발자센터 화면에서 빌링키를 지울 수 있는지 | #1, 751행 |
| T14 | 같은 `Idempotency-Key`에 본문이 다르면 어떻게 되는지 | #3 |
| T15 | 영수증 URL(`receipt.url`) 공개 범위·유효 기간 | #4 |
| T16 | 테스트 키로 갱신 실패·거절 재현(`TossPayments-Test-Code`) 범위 | #5 |
| T17 | 빌링 승인 호출 rate limit(한 번에 최대 50건 순차) | #6 |
