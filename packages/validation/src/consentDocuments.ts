/**
 * 서버 동의 이력(`consent_events`, `docs/legal/POLICY_2026-12.md` §5·§6)의 공용 목록. 웹(동의 화면)과 서버(`POST /api/consents` 검증)가
 * 같은 값을 쓰도록 여기 하나만 둔다. 이 목록에 없는 `consentType`·`documentVersion` 조합은 서버가 400으로 거부한다.
 */
import { z } from "zod";

export const CONSENT_TYPES = [
  "terms",
  "privacy_collection",
  "overseas_transfer",
  "paid_subscription",
  "guardian_payment",
  "guardian_signup",
  "price_increase",
  /** 선불 크레딧 충전 결제 동의(C2 D-4). 충전 `checkout/start`마다 서버가 1건 남긴다. */
  "credit_purchase",
] as const;
export type ConsentType = (typeof CONSENT_TYPES)[number];

export const CONSENT_ACTIONS = ["agree", "decline", "withdraw"] as const;
export type ConsentAction = (typeof CONSENT_ACTIONS)[number];

/**
 * 보관 등급(파기 함수 `consent_events_purge_expired`가 읽는다, POLICY §6).
 * - membership: 회원 관계·동의 증명 기간(탈퇴 후 별도 근거가 없으면 파기)
 * - transaction_5y: 계약·결제 증빙(5년)
 * - pending_5d: 가입 전 임시 대상(보호자 동의 요청 등) — 최초 기록부터 5일
 */
export const CONSENT_RETENTION_CLASSES = ["membership", "transaction_5y", "pending_5d"] as const;
export type ConsentRetentionClass = (typeof CONSENT_RETENTION_CLASSES)[number];

/** 국외 이전 동의의 묶음(`scope.bundle`). 두 묶음은 따로 고른다(privacy-v1.1 §6). */
export const OVERSEAS_TRANSFER_BUNDLES = ["storage", "ai_processing"] as const;
export type OverseasTransferBundle = (typeof OVERSEAS_TRANSFER_BUNDLES)[number];

export interface ConsentDocument {
  consentType: ConsentType;
  /** 서버가 기록하는 문서 버전 식별자. */
  version: string;
  /** 공개 문서 경로(웹 origin 기준). */
  ref: string;
  retentionClass: ConsentRetentionClass;
  /**
   * 로그인한 본인이 `POST /api/consents`로 직접 기록할 수 있는지. 결제·보호자·인상 동의는 해당 서버 흐름(결제 모듈)이 거래와 함께
   * 기록하므로 여기서는 받지 않는다.
   */
  selfRecordable: boolean;
}

/** 약관 v1.2·방침 v1.1 문서 버전. 가입 동의 동기화(`POST /api/consents/signup-sync`)도 이 값을 쓴다. */
export const TERMS_V1_2_DOCUMENT_VERSION = "terms-v1.2";
export const PRIVACY_V1_1_DOCUMENT_VERSION = "privacy-v1.1";
/** 국외 이전 동의 문서(방침 v1.1 §6 표 기준). 표의 업체·국가·항목이 바뀌면 새 버전을 추가한다. */
export const OVERSEAS_TRANSFER_DOCUMENT_VERSION = "overseas-transfer-2026-12";

export const CONSENT_DOCUMENTS: readonly ConsentDocument[] = [
  { consentType: "terms", version: TERMS_V1_2_DOCUMENT_VERSION, ref: "/terms-v1.2.html", retentionClass: "membership", selfRecordable: true },
  {
    consentType: "privacy_collection",
    version: PRIVACY_V1_1_DOCUMENT_VERSION,
    ref: "/privacy-v1.1.html",
    retentionClass: "membership",
    selfRecordable: true,
  },
  {
    consentType: "overseas_transfer",
    version: OVERSEAS_TRANSFER_DOCUMENT_VERSION,
    ref: "/privacy-v1.1.html",
    retentionClass: "membership",
    selfRecordable: true,
  },
  { consentType: "paid_subscription", version: TERMS_V1_2_DOCUMENT_VERSION, ref: "/terms-v1.2.html", retentionClass: "transaction_5y", selfRecordable: false },
  { consentType: "guardian_payment", version: TERMS_V1_2_DOCUMENT_VERSION, ref: "/terms-v1.2.html", retentionClass: "transaction_5y", selfRecordable: false },
  { consentType: "guardian_signup", version: PRIVACY_V1_1_DOCUMENT_VERSION, ref: "/privacy-v1.1.html", retentionClass: "membership", selfRecordable: false },
  { consentType: "price_increase", version: TERMS_V1_2_DOCUMENT_VERSION, ref: "/terms-v1.2.html", retentionClass: "transaction_5y", selfRecordable: false },
  { consentType: "credit_purchase", version: TERMS_V1_2_DOCUMENT_VERSION, ref: "/terms-v1.2.html", retentionClass: "transaction_5y", selfRecordable: false },
];

export function findConsentDocument(consentType: string, version: string): ConsentDocument | null {
  return CONSENT_DOCUMENTS.find((doc) => doc.consentType === consentType && doc.version === version) ?? null;
}

/** 멱등 키: 클라이언트가 한 번의 제출에 붙이는 값(재시도해도 같은 값). */
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_.:-]{8,128}$/;

const consentEventInputSchema = z
  .object({
    consentType: z.enum(CONSENT_TYPES),
    documentVersion: z.string().min(1).max(64),
    action: z.enum(CONSENT_ACTIONS),
    /** 국외 이전은 `{ bundle }`이 필수다. 다른 유형은 비운다. */
    scope: z.object({ bundle: z.enum(OVERSEAS_TRANSFER_BUNDLES) }).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.consentType === "overseas_transfer" && value.scope === undefined) {
      ctx.addIssue({ code: "custom", path: ["scope"], message: "국외 이전 동의에는 묶음(bundle)이 필요합니다." });
    }
    if (value.consentType !== "overseas_transfer" && value.scope !== undefined) {
      ctx.addIssue({ code: "custom", path: ["scope"], message: "이 동의에는 scope를 보내지 않습니다." });
    }
  });

/** `POST /api/consents` 요청. 같은 요청 안에서 같은 (유형, 묶음)은 한 번만 온다. */
export const recordConsentsRequestSchema = z
  .object({
    idempotencyKey: z.string().regex(IDEMPOTENCY_KEY_PATTERN),
    events: z.array(consentEventInputSchema).min(1).max(8),
  })
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    value.events.forEach((event, index) => {
      const key = `${event.consentType}:${event.scope?.bundle ?? ""}`;
      if (seen.has(key)) ctx.addIssue({ code: "custom", path: ["events", index], message: "같은 동의가 두 번 들어 있습니다." });
      seen.add(key);
    });
  });
export type RecordConsentsRequestDto = z.infer<typeof recordConsentsRequestSchema>;
export type ConsentEventInputDto = z.infer<typeof consentEventInputSchema>;

/** `GET /api/consents/me` 한 항목: 유형(국외 이전은 묶음별)의 마지막 기록. */
export const consentStatusItemSchema = z.object({
  consentType: z.enum(CONSENT_TYPES),
  bundle: z.enum(OVERSEAS_TRANSFER_BUNDLES).nullable(),
  action: z.enum(CONSENT_ACTIONS),
  documentVersion: z.string(),
  occurredAt: z.string(),
});
export const consentStatusResponseSchema = z.object({ items: z.array(consentStatusItemSchema) });
export type ConsentStatusResponseDto = z.infer<typeof consentStatusResponseSchema>;

export const recordConsentsResponseSchema = z.object({
  recorded: z.number().int().min(0),
  duplicate: z.boolean(),
});
export type RecordConsentsResponseDto = z.infer<typeof recordConsentsResponseSchema>;

/** `POST /api/account/overseas-storage-withdrawal` 요청(해외 서버 저장 동의 철회 = 계정 삭제, 정책 2026-12 P1b). */
export const overseasStorageWithdrawalRequestSchema = z.object({
  idempotencyKey: z.string().regex(IDEMPOTENCY_KEY_PATTERN),
});
export type OverseasStorageWithdrawalRequestDto = z.infer<typeof overseasStorageWithdrawalRequestSchema>;
