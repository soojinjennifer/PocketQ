import {
  CONSENT_CUTOVER_AT,
  CONSENT_VERSION_FROM_CUTOVER,
  findConsentDocument,
  hasConsentedToVersion,
  OVERSEAS_TRANSFER_BUNDLES,
  OVERSEAS_TRANSFER_DOCUMENT_VERSION,
  overseasSignupChoiceOf,
  PRIVACY_V1_1_DOCUMENT_VERSION,
  TERMS_V1_2_DOCUMENT_VERSION,
  type ConsentAction,
  type ConsentStatusResponseDto,
  type ConsentType,
  type OverseasTransferBundle,
  type RecordConsentsRequestDto,
  type RecordConsentsResponseDto,
} from "validation";
import type { ConsentInsertResult, ConsentRepository, NewConsentEvent } from "../../infrastructure/persistence/consentRepository";
import { AppError } from "../../shared/errors/AppError";

/**
 * 동의 이력 서비스(POLICY §5: 서버 전용 증빙, `user_metadata`는 캐시일 뿐이다).
 * - record: 로그인한 본인의 동의·거부·철회를 기록한다. 문서 버전은 `validation`의 `CONSENT_DOCUMENTS`에 있고 본인 기록이 허용된 것만.
 * - status: 유형별(국외 이전은 묶음별) 마지막 기록.
 * - syncSignup: 가입 동의(`user_metadata`)를 서버가 다시 읽어 12/30 이후 개정본 동의를 terms·privacy_collection 이벤트로 남긴다.
 *   `user_metadata`는 사용자가 고칠 수 있으므로 그 문자열을 멱등 키·scope에 그대로 넣지 않는다 — 키는 (회원, 유형, 문서 버전)마다 고정이라
 *   메타데이터를 바꿔 여러 번 불러도 (회원, 유형, 버전)당 최대 한 행이다. 시각 문자열은 길이를 검사하고, 참고값은 서버가 다시 만든 ISO 시각만 남긴다.
 *   가입 때 받은 국외 이전 동의(S02: `overseas_storage_agreed_at`·`overseas_ai_processing`·`overseas_document_version`)도 같은 방식으로
 *   `overseas_transfer` storage agree·ai_processing agree/decline 이벤트로 남긴다(정책 2026-12 P1b). **약관 묶음과 따로 insert한다** —
 *   `insertEvents`는 키 하나라도 이미 있으면 전체를 넣지 않으므로, 약관이 이미 기록된 회원의 S02가 버려지지 않게 한다.
 */

const CUTOVER_MS = Date.parse(CONSENT_CUTOVER_AT);

/** `terms_agreed_at`으로 받을 문자열 길이 상한(ISO 8601은 30자 안팎). 넘으면 개정본 동의로 보지 않는다(DB check·500 방지). */
export const SIGNUP_AGREED_AT_MAX_LENGTH = 64;

/** 가입 동의 동기화 멱등 키 — (회원, 유형, 문서 버전)마다 고정. 사용자 입력을 넣지 않는다. */
export function signupSyncIdempotencyKey(userId: string, consentType: ConsentType, documentVersion: string): string {
  return `signup-sync:${userId}:${consentType}:${documentVersion}`;
}

/** 가입 국외 이전 동의 동기화 멱등 키 — (회원, 묶음, 문서 버전)마다 고정. */
export function signupOverseasSyncIdempotencyKey(userId: string, bundle: OverseasTransferBundle, documentVersion: string): string {
  return `signup-sync:${userId}:overseas_transfer:${bundle}:${documentVersion}`;
}

/** 시행 시각 이후의 읽을 수 있는 시각이면 서버가 다시 만든 ISO 문자열, 아니면 null. */
function revisedAgreedAt(value: unknown): string | null {
  const ms = typeof value === "string" && value.length <= SIGNUP_AGREED_AT_MAX_LENGTH ? Date.parse(value) : Number.NaN;
  // 개정본은 12/30부터 보여 준다. 그 전 시각의 기록은 개정본 동의로 보지 않는다(F-11: 시행 전 버전 표기 오류 가능성).
  if (!Number.isFinite(ms) || ms < CUTOVER_MS) return null;
  return new Date(ms).toISOString();
}

export interface SignupSyncResult {
  recorded: number;
  reason: "recorded" | "duplicate" | "before_cutover" | "no_revised_consent";
}

export interface ConsentService {
  record(userId: string, request: RecordConsentsRequestDto): Promise<RecordConsentsResponseDto>;
  status(userId: string): Promise<ConsentStatusResponseDto>;
  syncSignup(userId: string, metadata: unknown): Promise<SignupSyncResult>;
}

function bundleOf(scope: Record<string, unknown>): OverseasTransferBundle | null {
  const bundle = scope["bundle"];
  return OVERSEAS_TRANSFER_BUNDLES.find((item) => item === bundle) ?? null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function createConsentService(repository: ConsentRepository, clock: () => Date = () => new Date()): ConsentService {
  return {
    async record(userId, request) {
      const events: NewConsentEvent[] = request.events.map((event) => {
        const document = findConsentDocument(event.consentType, event.documentVersion);
        if (!document || !document.selfRecordable) {
          throw new AppError("validation_error", "요청 형식이 올바르지 않습니다.", 400, { reason: "unknown_document" });
        }
        // 약관 v1.2·방침 v1.1은 12/30부터 보여 주고 기록한다(POLICY §7). 그 전에는 받지 않는다.
        if ((event.consentType === "terms" || event.consentType === "privacy_collection") && clock().getTime() < CUTOVER_MS) {
          throw new AppError("validation_error", "요청 형식이 올바르지 않습니다.", 400, { reason: "document_not_effective" });
        }
        const bundle = event.scope?.bundle ?? null;
        return {
          subjectUserId: userId,
          actorType: "self",
          consentType: event.consentType,
          documentVersion: document.version,
          documentRef: document.ref,
          scope: bundle ? { bundle } : {},
          action: event.action,
          retentionClass: document.retentionClass,
          // 사용자별로 묶어 다른 사용자의 키와 부딪히지 않게 한다. 같은 제출의 재시도는 같은 키 → 한 번만 남는다.
          idempotencyKey: `self:${userId}:${request.idempotencyKey}:${event.consentType}:${bundle ?? "-"}`,
        };
      });
      const result = await repository.insertEvents(events);
      return { recorded: result.inserted, duplicate: result.duplicate };
    },

    async status(userId) {
      const records = await repository.listForUser(userId);
      const latest = new Map<string, ConsentStatusResponseDto["items"][number]>();
      // 최근 순으로 오므로 처음 본 것이 마지막 기록이다.
      for (const record of records) {
        const bundle = record.consentType === "overseas_transfer" ? bundleOf(record.scope) : null;
        const key = `${record.consentType}:${bundle ?? ""}`;
        if (latest.has(key)) continue;
        latest.set(key, {
          consentType: record.consentType,
          bundle,
          action: record.action,
          documentVersion: record.documentVersion,
          occurredAt: record.occurredAt.toISOString(),
        });
      }
      return { items: [...latest.values()] };
    },

    async syncSignup(userId, metadata) {
      if (clock().getTime() < CUTOVER_MS) return { recorded: 0, reason: "before_cutover" };
      const outcomes: ConsentInsertResult[] = [];
      const termsEvents = signupTermsEvents(userId, metadata);
      if (termsEvents.length > 0) outcomes.push(await repository.insertEvents(termsEvents));
      // S02는 약관 묶음과 따로 넣는다(키 하나 중복이면 묶음 전체가 빠지는 insertEvents 의미 때문).
      const overseasEvents = signupOverseasEvents(userId, metadata);
      if (overseasEvents.length > 0) outcomes.push(await repository.insertEvents(overseasEvents));
      if (outcomes.length === 0) return { recorded: 0, reason: "no_revised_consent" };
      const recorded = outcomes.reduce((sum, outcome) => sum + outcome.inserted, 0);
      if (recorded > 0) return { recorded, reason: "recorded" };
      return { recorded: 0, reason: "duplicate" };
    },
  };
}

/** 약관 v1.2·방침 v1.1(수집·이용) 가입 동의 이벤트. 개정본 동의가 아니면 빈 배열. */
function signupTermsEvents(userId: string, metadata: unknown): NewConsentEvent[] {
  if (!hasConsentedToVersion(metadata, CONSENT_VERSION_FROM_CUTOVER) || !isRecord(metadata)) return [];
  // 원문 대신 서버가 다시 만든 ISO 시각(길이 고정)만 참고값으로 남긴다.
  const clientAgreedAt = revisedAgreedAt(metadata["terms_agreed_at"]);
  if (!clientAgreedAt) return [];
  const pairs: ReadonlyArray<readonly [ConsentType, string]> = [
    ["terms", TERMS_V1_2_DOCUMENT_VERSION],
    ["privacy_collection", PRIVACY_V1_1_DOCUMENT_VERSION],
  ];
  const action: ConsentAction = "agree";
  return pairs.map(([consentType, version]) => {
    const document = findConsentDocument(consentType, version);
    return {
      subjectUserId: userId,
      actorType: "self",
      consentType,
      documentVersion: version,
      documentRef: document?.ref ?? null,
      // 화면에서 동의한 시각(클라이언트 기록)은 참고값으로만 남긴다. occurred_at은 서버가 본 시각이다.
      scope: { source: "signup_metadata", clientAgreedAt },
      action,
      retentionClass: document?.retentionClass ?? "membership",
      idempotencyKey: signupSyncIdempotencyKey(userId, consentType, version),
    };
  });
}

/**
 * 가입 국외 이전 동의(S02) 이벤트. 해외 서버 저장(storage) 동의 일시가 시행 시각 이후이고 문서 버전이 서버 목록의 국외 이전 문서일 때만 만든다.
 * storage agree 1행 + (선택값이 있으면) ai_processing agree/decline 1행. storage 없이 ai만 있으면 기록하지 않는다(storage는 필수 항목).
 */
function signupOverseasEvents(userId: string, metadata: unknown): NewConsentEvent[] {
  const choice = overseasSignupChoiceOf(metadata);
  if (choice.documentVersion !== OVERSEAS_TRANSFER_DOCUMENT_VERSION) return [];
  const document = findConsentDocument("overseas_transfer", OVERSEAS_TRANSFER_DOCUMENT_VERSION);
  if (!document) return [];
  const clientAgreedAt = revisedAgreedAt(choice.storageAgreedAt);
  if (!clientAgreedAt) return [];
  const event = (bundle: OverseasTransferBundle, action: ConsentAction): NewConsentEvent => ({
    subjectUserId: userId,
    actorType: "self",
    consentType: "overseas_transfer",
    documentVersion: document.version,
    documentRef: document.ref,
    scope: { bundle, source: "signup_metadata", clientAgreedAt },
    action,
    retentionClass: document.retentionClass,
    idempotencyKey: signupOverseasSyncIdempotencyKey(userId, bundle, document.version),
  });
  const events = [event("storage", "agree")];
  if (choice.aiProcessing) events.push(event("ai_processing", choice.aiProcessing));
  return events;
}
