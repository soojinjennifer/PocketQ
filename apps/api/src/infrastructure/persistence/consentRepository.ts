import type { SupabaseClient } from "@supabase/supabase-js";
import type { ConsentAction, ConsentRetentionClass, ConsentType } from "validation";
import { getSupabaseServerClient } from "../supabase/client";
import { isUniqueViolation } from "./billingCheckoutRepository";
import { isMissingSchemaError } from "./billingRepository";

/**
 * 동의 이력 저장소(`consent_events`, `supabase/migrations/20270202000000_consent_events.sql`). 추가와 조회만 한다 — 테이블 트리거가
 * UPDATE·DELETE를 막는다. 기록 시각(`occurred_at`)은 DB가 정한다(삽입 트리거가 now()로 덮어쓴다).
 */

export interface NewConsentEvent {
  subjectUserId: string | null;
  pendingSubjectId?: string | null;
  actorType: "self" | "guardian";
  guardianReference?: string | null;
  consentType: ConsentType;
  documentVersion: string;
  documentRef: string | null;
  scope: Record<string, unknown>;
  action: ConsentAction;
  verificationMethod?: string | null;
  verificationReference?: string | null;
  linkedOrderId?: string | null;
  linkedSubscriptionId?: string | null;
  retentionClass: ConsentRetentionClass;
  idempotencyKey: string;
}

export interface ConsentEventRecord {
  consentType: ConsentType;
  action: ConsentAction;
  documentVersion: string;
  scope: Record<string, unknown>;
  occurredAt: Date;
}

export interface ConsentInsertResult {
  /** 새로 넣은 행 수. */
  inserted: number;
  /** 같은 멱등 키가 이미 있어 아무것도 넣지 않았다(재시도). */
  duplicate: boolean;
}

/** 테이블이 없다(마이그레이션 적용 전). 라우터가 503으로 바꾼다. */
export class ConsentStoreUnavailableError extends Error {
  constructor() {
    super("consent_events 테이블이 없습니다");
    this.name = "ConsentStoreUnavailableError";
  }
}

export interface ConsentRepository {
  /** 한 문장(한 트랜잭션)으로 넣는다. 키 하나라도 이미 있으면 전체를 넣지 않고 duplicate. */
  insertEvents(events: readonly NewConsentEvent[]): Promise<ConsentInsertResult>;
  /** 회원의 기록(최근 순). */
  listForUser(userId: string): Promise<ConsentEventRecord[]>;
  /**
   * 회원의 국외 이전(`overseas_transfer`) 기록 최근 몇 건(최근 순). AI 경로 게이트가 요청마다 부르므로 소량만 읽는다
   * (인덱스 `consent_events_subject_type_idx`). 묶음별 마지막 기록을 찾는 데 충분한 수다.
   */
  latestOverseasEvents(userId: string): Promise<ConsentEventRecord[]>;
}

const LIST_LIMIT = 500;
/** 국외 이전 기록 조회 상한. 묶음 2개 × 동의·철회 반복을 넉넉히 덮는다(최근 순이라 마지막 기록은 항상 앞에 있다). */
export const OVERSEAS_EVENTS_LIMIT = 20;

function toRow(event: NewConsentEvent): Record<string, unknown> {
  return {
    subject_user_id: event.subjectUserId,
    pending_subject_id: event.pendingSubjectId ?? null,
    actor_type: event.actorType,
    guardian_reference: event.guardianReference ?? null,
    consent_type: event.consentType,
    document_version: event.documentVersion,
    document_ref: event.documentRef,
    scope: event.scope,
    action: event.action,
    verification_method: event.verificationMethod ?? null,
    verification_reference: event.verificationReference ?? null,
    linked_order_id: event.linkedOrderId ?? null,
    linked_subscription_id: event.linkedSubscriptionId ?? null,
    retention_class: event.retentionClass,
    idempotency_key: event.idempotencyKey,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toRecord(row: Record<string, unknown>): ConsentEventRecord | null {
  const occurredAt = typeof row["occurred_at"] === "string" ? new Date(row["occurred_at"]) : null;
  if (!occurredAt || Number.isNaN(occurredAt.getTime())) return null;
  return {
    consentType: row["consent_type"] as ConsentType,
    action: row["action"] as ConsentAction,
    documentVersion: typeof row["document_version"] === "string" ? row["document_version"] : "",
    scope: isRecord(row["scope"]) ? row["scope"] : {},
    occurredAt,
  };
}

export function createConsentRepository(client: () => SupabaseClient = getSupabaseServerClient): ConsentRepository {
  return {
    async insertEvents(events) {
      if (events.length === 0) return { inserted: 0, duplicate: false };
      const { error } = await client().from("consent_events").insert(events.map(toRow));
      if (error) {
        if (isUniqueViolation(error)) return { inserted: 0, duplicate: true };
        if (isMissingSchemaError(error)) throw new ConsentStoreUnavailableError();
        throw new Error(`consent_events insert 실패(${typeof error.code === "string" ? error.code : "unknown"})`);
      }
      return { inserted: events.length, duplicate: false };
    },

    async listForUser(userId) {
      const { data, error } = await client()
        .from("consent_events")
        .select("consent_type, action, document_version, scope, occurred_at")
        .eq("subject_user_id", userId)
        .order("occurred_at", { ascending: false })
        .limit(LIST_LIMIT);
      if (error) {
        if (isMissingSchemaError(error)) throw new ConsentStoreUnavailableError();
        throw new Error(`consent_events select 실패(${typeof error.code === "string" ? error.code : "unknown"})`);
      }
      const rows: unknown[] = Array.isArray(data) ? data : [];
      return rows.filter(isRecord).map(toRecord).filter((record): record is ConsentEventRecord => record !== null);
    },

    async latestOverseasEvents(userId) {
      const { data, error } = await client()
        .from("consent_events")
        .select("consent_type, action, document_version, scope, occurred_at")
        .eq("subject_user_id", userId)
        .eq("consent_type", "overseas_transfer")
        .order("occurred_at", { ascending: false })
        .limit(OVERSEAS_EVENTS_LIMIT);
      if (error) {
        if (isMissingSchemaError(error)) throw new ConsentStoreUnavailableError();
        throw new Error(`consent_events select 실패(${typeof error.code === "string" ? error.code : "unknown"})`);
      }
      const rows: unknown[] = Array.isArray(data) ? data : [];
      return rows.filter(isRecord).map(toRecord).filter((record): record is ConsentEventRecord => record !== null);
    },
  };
}
