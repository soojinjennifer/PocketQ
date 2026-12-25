import type { AiProvider } from "shared-types";

function readNumber(value: string | undefined, fallback: number): number {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function readString(value: string | undefined, fallback: string): string {
  return value === undefined || value === "" ? fallback : value;
}

function readOptionalNonNegativeInt(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  if (!/^\d+$/.test(value.trim())) return undefined;
  const parsed = Number(value.trim());
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

function readIdList(value: string | undefined): readonly string[] {
  if (value === undefined) return [];
  return value
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "");
}

function readAiGateway(value: string | undefined): "runyour" | undefined {
  return value === "runyour" ? value : undefined;
}

function readWebhookKeyFormat(value: string | undefined): "utf8" | "hex" | undefined {
  return value === "utf8" || value === "hex" ? value : undefined;
}

function readAiProvider(value: string | undefined): AiProvider | undefined {
  return value === "openai" || value === "claude" ? value : undefined;
}

/**
 * 환경변수를 한 곳에서 읽고 기본값을 적용한다.
 * 실제 시크릿 값은 .env(로컬 전용)에서만 채워지며, .env.example에는 빈 값만 둔다.
 */
export const env = {
  nodeEnv: process.env["NODE_ENV"] ?? "development",
  port: readNumber(process.env["PORT"], 4000),
  corsOrigin: readString(process.env["CORS_ORIGIN"], "http://localhost:5173"),
  supabaseUrl: process.env["SUPABASE_URL"] ?? "",
  supabaseServiceRoleKey: process.env["SUPABASE_SERVICE_ROLE_KEY"] ?? "",
  aiProvider: readAiProvider(process.env["AI_PROVIDER"]),
  aiModel: process.env["AI_MODEL"] ?? "",
  anthropicApiKey: process.env["ANTHROPIC_API_KEY"] ?? "",
  openaiApiKey: process.env["OPENAI_API_KEY"] ?? "",
  /**
   * OpenAI 호환 게이트웨이 선택. 정확히 "runyour"일 때만 `AI_PROVIDER=openai` 어댑터가 OpenAI 대신
   * Runyour(`RUNYOUR_BASE_URL`)로 같은 Responses API 요청을 보낸다. 비우면 OpenAI 직접 호출(기존 동작).
   * 원복은 이 값을 비우고 `AI_MODEL`을 이전 OpenAI 모델로 되돌리면 된다.
   */
  aiGateway: readAiGateway(process.env["AI_GATEWAY"]),
  runyourApiKey: process.env["RUNYOUR_API_KEY"] ?? "",
  /**
   * CAS(Computer Algebra System, Python/SymPy 별도 서비스)의 base URL.
   * 빈 문자열이면 "미설정"으로 간주해 `resolveCasClient()`가 기존
   * `stubCasVerification`/`stubResumeCasCheck`로 폴백한다(로컬 개발 환경에서 CAS 서비스를
   * 띄우지 않아도 기존 동작이 그대로 유지된다).
   */
  casServiceUrl: process.env["CAS_SERVICE_URL"] ?? "",
  /**
   * 도형 시각화(PRD §4.12 FIG) 기능 플래그. 정확히 문자열 "true"일 때만 켜진다(기본 off).
   * Stage 3부터 solve·resume 라우터가 읽는다(`createSolutionsRouter`/`createResumeRouter`의
   * `figuresEnabled` 기본값): on이면 `**N단계**` 표지를 요청하고 done 뒤 도형을 생성해 `event: figures`로
   * 보낸다. 끄면 프롬프트·SSE가 기존과 바이트 단위로 같다(`docs/API_SPEC.md`).
   */
  figuresEnabled: process.env["FIGURES_ENABLED"] === "true",
  /**
   * 검증된 도형을 solutions 행에 저장·재조회하는 플래그(Stage 5, `docs/FIGURE_SPEC.md` §8). 정확히 "true"일 때만 on.
   * on이어도 첫 사용 시 `20261025000000_solution_figures.sql`의 컬럼을 탐지하지 못하면 도형 키를 쓰거나 읽지 않는다
   * (`problemRepository.figureColumnsAvailable`). off면 저장 payload·상세 select·응답이 기존과 바이트 단위로 같다.
   */
  figuresPersistEnabled: process.env["FIGURES_PERSIST_ENABLED"] === "true",
  /**
   * CAS 검증을 통과한 이어풀기 결과를 `resume_solutions`에 저장하고 상세 조회에 `resumeSolution`으로 돌려주는 플래그
   * (Stage 5). 정확히 "true"일 때만 on. on이어도 `20261025000100_resume_solutions.sql`의 테이블을 탐지하지 못하면
   * 저장·조회하지 않는다(`problemRepository.resumeTableAvailable`). off면 resume 라우터의 저장소 호출 0.
   */
  resumePersistEnabled: process.env["RESUME_PERSIST_ENABLED"] === "true",
  /**
   * 성공한 진단을 `diagnoses`에 저장하고 이력 목록·상세에 돌려주는 플래그(오답노트, PRD MYPAGE-7·8). 정확히 "true"일 때만 on.
   * on이어도 `20270210000000_diagnoses.sql`의 테이블을 탐지하지 못하면 저장·조회하지 않는다. off면 추가 쿼리·응답 키 0.
   */
  diagnosisPersistEnabled: process.env["DIAGNOSIS_PERSIST_ENABLED"] === "true",
  /**
   * 전체 스위치가 꺼져 있어도 오답노트를 먼저 켜 둘 계정(Supabase user id, 쉼표 구분). 이 계정의 진단만 저장·조회하고 다른 회원은 off와 같다.
   * 비우면 아무에게도 켜지지 않는다. 비밀 값은 아니지만 저장소에 쓰지 않는다.
   */
  diagnosisPersistUserIds: readIdList(process.env["DIAGNOSIS_PERSIST_USER_IDS"]),
  /**
   * 결제·구독 Phase 2(구독 신청·첫 결제) 서버 스위치. 정확히 "true"일 때만 켠다(기본 닫힘, Q-O1).
   * 켜도 토스 키·암호화 키·웹 origin이 유효하고 DB `billing_settings.checkout_opens_at` 등이 채워져야 열린다
   * (`modules/billing/checkoutAvailability.ts`). 닫혀 있으면 토스 클라이언트를 만들지도 부르지도 않는다.
   */
  billingCheckoutEnabled: process.env["BILLING_CHECKOUT_ENABLED"] === "true",
  /** 토스페이먼츠 API 개별 연동 시크릿 키(`test_sk_`/`live_sk_`). 서버 밖으로 내보내거나 로그에 남기지 않는다. */
  tossSecretKey: process.env["TOSS_SECRET_KEY"] ?? "",
  /** 토스페이먼츠 API 개별 연동 클라이언트 키(`test_ck_`/`live_ck_`). 공개값 — checkout/start 응답으로 웹에 준다(Q-O6). */
  tossClientKey: process.env["TOSS_CLIENT_KEY"] ?? "",
  /** live 키 허용. 정확히 "true"가 아니면 live 키가 설정돼 있어도 결제를 닫는다(서버는 정상 기동). */
  tossLiveKeysAllowed: process.env["TOSS_LIVE_KEYS_ALLOWED"] === "true",
  /**
   * 선불 크레딧 충전(C2) 토스 **일반결제** 시크릿 키(`test_sk_`/`live_sk_`). 빌링 키와 따로 둔다(MID가 같은지는 L1 Q39 — 같으면 같은 값을
   * 넣는다). 비우면 충전 결제는 닫힘(preview `available:false`, 나머지 403 `credits_disabled`). **비밀** — 로그·응답에 남기지 않는다.
   */
  tossPaymentSecretKey: process.env["TOSS_PAYMENT_SECRET_KEY"] ?? "",
  /** 충전(C2) 일반결제 클라이언트 키(`test_ck_`/`live_ck_`). 공개값 — `credits/checkout/start` 응답으로 웹에 준다. */
  tossPaymentClientKey: process.env["TOSS_PAYMENT_CLIENT_KEY"] ?? "",
  /**
   * 토스 가맹 심사용 계정(Supabase user id, 쉼표 구분). 일반결제 키가 **테스트 키(`test_`)일 때만** 이 계정들에게 충전 결제를 연다 —
   * `credits_enabled`·약관 시행 시각과 상관없이. 다른 회원은 그대로 닫혀 있다. 라이브 키면 무시한다. 비밀 값은 아니지만 저장소에 쓰지 않는다.
   */
  creditsReviewUserIds: readIdList(process.env["CREDITS_REVIEW_USER_IDS"]),
  /** 충전(C2) 결제 웹훅 서명 키(이름 초안). 비우면 `POST /api/billing/credits/webhook`은 503. **비밀**. */
  tossPaymentWebhookSecret: process.env["TOSS_PAYMENT_WEBHOOK_SECRET"] ?? "",
  /** 빌링키·보호자 연락처 암호화 키(base64, 32바이트). 틀리면 결제를 닫는다. */
  billingEncryptionKey: process.env["BILLING_ENCRYPTION_KEY"] ?? "",
  /** successUrl·failUrl·보호자 링크를 만들 웹 origin(예: https://pocketq.groundmoyo.com, 끝 슬래시 없음). */
  billingWebOrigin: process.env["BILLING_WEB_ORIGIN"] ?? "",
  /**
   * 보호자 동의 발송기. "ncp"(NAVER Cloud SENS 메일 v2 — 옛 Cloud Outbound Mailer 통합, 아래 NCP_* 필요), "dev-outbox"(NODE_ENV≠production일 때만)
   * 또는 비움(= 발송 불가, 503). 운영 "ncp"는 개인정보처리방침 위탁 항목 시행 뒤에만 켠다(docs/DEPLOYMENT.md).
   */
  guardianNotifier: process.env["GUARDIAN_NOTIFIER"] ?? "",
  /** NCP API 인증키(서브 계정 키 권장). Access Key는 요청 헤더로 나가지만 로그에 남기지 않는다. */
  ncpAccessKey: process.env["NCP_ACCESS_KEY"] ?? "",
  /** NCP Secret Key — 서명에만 쓴다. **비밀**: 로그·응답·오류 메시지에 절대 싣지 않는다. */
  ncpSecretKey: process.env["NCP_SECRET_KEY"] ?? "",
  /** 발신 주소(인증한 도메인, 예: no-reply@groundmoyo.com). 비우면 ncp 발송을 끈다. */
  ncpMailSenderAddress: process.env["NCP_MAIL_SENDER_ADDRESS"] ?? "",
  /** 발신자 이름. 비우면 "수풀잉"(69바이트 이하). */
  ncpMailSenderName: process.env["NCP_MAIL_SENDER_NAME"] ?? "",
  /** SENS 콘솔 프로젝트의 메일 serviceId(`ncp:mail:kr:<숫자>:main` 형식, 비밀 아님). 비우거나 형식이 틀리면 ncp 발송을 끈다. */
  ncpMailServiceId: process.env["NCP_MAIL_SERVICE_ID"] ?? "",
  /** SENS API 기준 주소(호스트만). 비우면 https://sens.apigw.ntruss.com. https가 아니거나 경로·쿼리가 붙으면 ncp 발송을 끈다. */
  ncpMailApiBaseUrl: process.env["NCP_MAIL_API_BASE_URL"] ?? "",
  /** 옛 `NCP_MAIL_API_URL`(Cloud Outbound Mailer 발송 URL). 쓰지 않는다 — 값이 남아 있으면 ncp 발송을 끈다(api_url_legacy). */
  ncpMailLegacyApiUrl: process.env["NCP_MAIL_API_URL"] ?? "",
  /** 정수일 때만 `app.set("trust proxy", n)`(F8). 비우면 설정하지 않는다(기존 동작). */
  trustProxyHops: readOptionalNonNegativeInt(process.env["TRUST_PROXY_HOPS"]),
  /**
   * 결제 Phase 3 정기결제(갱신) 서버 스위치. 정확히 "true"일 때만 켠다(기본 닫힘). 켜도 DB `billing_settings.renewals_enabled=true`
   * **그리고** `renewal_dry_run=false`여야 실제로 청구한다(dry-run이면 대상·금액만 기록). 대사·만료 스윕은 이 스위치와 무관하다.
   */
  billingRenewalsEnabled: process.env["BILLING_RENEWALS_ENABLED"] === "true",
  /**
   * Basic 즉시 중도해지·환불(정책 2026-12 P1, `GET /api/billing/refund-quote`·`POST /api/billing/cancel-immediate`). 기본 false(404).
   * 켜기 전에 `supabase/migrations/20270203000000_basic_immediate_refund.sql`을 먼저 적용한다.
   */
  userImmediateRefundEnabled: process.env["USER_IMMEDIATE_REFUND_ENABLED"] === "true",
  /** `/internal/billing/*`(정기 작업 tick) 호출 시크릿. 비우면 내부 엔드포인트는 503(닫힘). 값은 로그에 남기지 않는다. */
  cronSecret: process.env["CRON_SECRET"] ?? "",
  /**
   * 결제 3-2 토스 웹훅 서명 키(개발자센터 API 개별 키 > 보안 키). 비우면 `POST /api/billing/webhook`은 503(닫힘, 토스가 재전송한다).
   * **비밀** — 로그·응답에 남기지 않는다.
   */
  tossWebhookSecret: process.env["TOSS_WEBHOOK_SECRET"] ?? "",
  /**
   * 웹훅 서명 키 해석 방식. 정확히 "utf8"(문자열 바이트) 또는 "hex"(16진수 → 바이트)일 때만 그 방식만 쓴다.
   * 비우면 둘 다 시도하고 맞은 방식을 로그(`variant`)에 남긴다 — 토스 테스트 MID로 실제 수신을 본 뒤 고정한다(위험 R2).
   */
  tossWebhookKeyFormat: readWebhookKeyFormat(process.env["TOSS_WEBHOOK_KEY_FORMAT"]),
  /** 관리자 수동 환불(`/admin/billing/refund`) 토큰. 비우면 관리자 API는 닫힘(401). 값은 로그에 남기지 않는다. */
  billingAdminToken: process.env["BILLING_ADMIN_TOKEN"] ?? "",
  /** 관리자 사용자 id 허용 목록(쉼표 구분 UUID). 비우면 관리자 API는 닫힘. */
  billingAdminUserIds: readIdList(process.env["BILLING_ADMIN_USER_IDS"]),
  /**
   * 결제 3A Apple 인앱결제 서버 스위치. 정확히 "true"일 때만 켠다(기본 닫힘). 켜도 Bundle ID·API 키·루트 인증서가 유효해야 열린다
   * (`infrastructure/payments/apple/appleConfig.ts`). 닫혀 있으면 `/api/billing/apple/*`는 403, 알림 수신은 503이고 Apple API를 부르지 않는다.
   * 구매 자격 확인(eligibility·purchase-start)은 DB `billing_settings.apple_iap_enabled`도 열려야 한다(L1 §6A.1).
   */
  appleIapServerEnabled: process.env["APPLE_IAP_SERVER_ENABLED"] === "true",
  /** 앱 Bundle ID(예: com.groundmoyo.pocketq). */
  appleBundleId: process.env["APPLE_BUNDLE_ID"] ?? "",
  /** App Apple ID(숫자). Production 검증기에 필요하다. */
  appleAppAppleId: process.env["APPLE_APP_APPLE_ID"] ?? "",
  /** App Store Server API 키 ID·Issuer ID. 로그에 남기지 않는다. */
  appleIapKeyId: process.env["APPLE_IAP_KEY_ID"] ?? "",
  appleIapIssuerId: process.env["APPLE_IAP_ISSUER_ID"] ?? "",
  /** In-App Purchase 키(.p8 PEM 전체)를 base64로 인코딩한 값. **비밀** — 저장소·로그·응답에 절대 넣지 않는다. */
  appleIapPrivateKeyBase64: process.env["APPLE_IAP_PRIVATE_KEY_BASE64"] ?? "",
  /** 받아들일 거래 환경(쉼표 구분 Production·Sandbox). 비우면 Production만. 심사 기간에는 "Production,Sandbox"(Q26). */
  appleAcceptedEnvironments: process.env["APPLE_ACCEPTED_ENVIRONMENTS"] ?? "",
  /** Sandbox 거래에 권한을 줄 사용자 id(쉼표 구분 UUID). 이 사용자는 구매 자격 확인에서 DB 스위치·약관 게이트도 건너뛴다(DA-1). */
  appleSandboxAllowedUserIds: readIdList(process.env["APPLE_SANDBOX_ALLOWED_USER_IDS"]),
  /** 인증서 폐기(OCSP) 온라인 확인. 정확히 "false"일 때만 끈다(기본 켬). */
  appleOnlineChecks: process.env["APPLE_ONLINE_CHECKS"] !== "false",
  /** Apple 루트 인증서(DER) 폴더. 비우면 `apps/api/resources/apple-pki`. 파일 지문은 코드에 고정된 값과 비교한다(DA-5). */
  appleRootCertDir: process.env["APPLE_ROOT_CERT_DIR"] ?? "",
  /**
   * 12/22 개정 안내 개별 메일(NCP SENS, `modules/legalNotice`) 스위치. 정확히 "true"일 때만 `/internal/legal-notice/tick`이 발송한다
   * (기본 off — 미리보기·대상 수 확인은 off여도 된다). 발송 설정은 보호자 메일과 같은 `NCP_*`, 링크는 `BILLING_WEB_ORIGIN`을 쓴다.
   */
  legalNoticeMailEnabled: process.env["LEGAL_NOTICE_MAIL_ENABLED"] === "true",
  /**
   * 기존 회원 국외 이전 동의 강제 시작 시각(ISO). 읽기만 하고 어디서도 쓰지 않는다 — 오너 결정 D-1(2026-12-20): 미동의 차단 안 함.
   * AI 경로 게이트(`middleware/require-overseas-consent.ts`)는 철회·거부 기록과 가입 메타 거부만 막는다.
   */
  overseasConsentEnforceFrom: process.env["OVERSEAS_CONSENT_ENFORCE_FROM"] ?? "",
  /**
   * 보호자 본인확인(포트원 V2 본인인증 + KG이니시스 통합인증 채널 — 휴대폰·간편인증, `infrastructure/identity`) 스위치.
   * 정확히 "true"이고 아래 키가 모두 있어야 켜진다(기본 off). 키 발급·스테이징 확인 전에는 끈 채로 둔다(POLICY §9, docs/DEPLOYMENT.md).
   */
  identityVerificationEnabled: process.env["IDENTITY_VERIFICATION_ENABLED"] === "true",
  /** 포트원 V2 API Secret. **비밀** — Render env에만 둔다. 로그·응답·오류 메시지에 싣지 않는다. */
  portoneApiSecret: process.env["PORTONE_API_SECRET"] ?? "",
  /** 포트원 상점 아이디(store-…). 공개값 — 보호자 화면이 서버 응답(`identity.storeId`)으로 받아 SDK에 넘긴다(웹 VITE env 없음). */
  portoneStoreId: process.env["PORTONE_STORE_ID"] ?? "",
  /** 포트원 본인인증 채널 키(KG이니시스 통합인증 채널, channel-key-…). 공개값 — 서버 응답(`identity.channelKey`)으로만 웹에 간다. */
  portoneIdentityChannelKey: process.env["PORTONE_IDENTITY_CHANNEL_KEY"] ?? "",
  /**
   * 만 19세 미만 Basic(토스) 결제 열림 스위치(2026-12-24 D6). 정확히 "true"이고 본인확인이 켜져 있을 때만 열린다(기본 off).
   * 열리면 보호자 동의 승인에 보호자 본인확인이 필요하다. Apple 구매는 이 값과 무관하게 닫혀 있고, 선불 충전은 아래 값으로 따로 연다.
   * **처리방침 v1.2(본인확인 위탁 추가) 7일 고지가 끝난 뒤에만 켠다**(docs/DEPLOYMENT.md). 롤백 = 끈다.
   */
  minorBasicPurchaseEnabled: process.env["MINOR_BASIC_PURCHASE_ENABLED"] === "true",
  /**
   * 만 19세 미만 크레딧 충전 열림 스위치(2026-12-25 오너 결정). 정확히 "true"이고 본인확인·`BILLING_ENCRYPTION_KEY`가 준비됐을 때만 열린다(기본 off).
   * 충전 1건마다 본인확인을 거친 보호자 동의가 필요하다. SQL `20270211000000_guardian_credit_consent.sql` 적용과
   * **처리방침(본인확인 위탁) 고지가 끝난 뒤에만 켠다**(docs/DEPLOYMENT.md). 롤백 = 끈다.
   */
  minorCreditPurchaseEnabled: process.env["MINOR_CREDIT_PURCHASE_ENABLED"] === "true",
  rateLimitMax: readNumber(process.env["RATE_LIMIT_MAX"], 30),
  rateLimitWindowMs: readNumber(process.env["RATE_LIMIT_WINDOW_MS"], 60_000),
} as const;

export const isTestEnv = env.nodeEnv === "test";
