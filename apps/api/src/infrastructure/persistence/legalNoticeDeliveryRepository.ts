import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseServerClient } from "../supabase/client";
import { isMissingSchemaError } from "./billingRepository";

/**
 * 법정 고지 메일 발송 기록(`legal_notice_deliveries`)과 대상 회원 목록(Supabase Auth 관리 API).
 * 회원당 1회: `(notice_id, user_id)` 고유. 먼저 'sending' 행을 넣은(또는 'retry' 행을 'sending'으로 바꾼) 호출만 발송한다.
 * 수신 주소 원문은 저장하지 않는다(email_hash).
 */

export type LegalNoticeDeliveryStatus = "sending" | "sent" | "retry" | "failed";

export interface LegalNoticeDelivery {
  userId: string;
  status: LegalNoticeDeliveryStatus;
  attempts: number;
  attemptedAt: Date;
}

export interface LegalNoticeMember {
  userId: string;
  email: string;
  createdAt: Date;
}

/** 테이블이 없다(마이그레이션 적용 전). 작업은 발송하지 않는다. */
export class LegalNoticeStoreUnavailableError extends Error {
  constructor() {
    super("legal_notice_deliveries 테이블이 없습니다");
    this.name = "LegalNoticeStoreUnavailableError";
  }
}

export interface LegalNoticeDeliveryRepository {
  list(noticeId: string): Promise<LegalNoticeDelivery[]>;
  /** 새 'sending' 행을 넣는다. 이미 행이 있으면 false(다른 tick이 맡았거나 끝났다). */
  claimNew(noticeId: string, userId: string, emailHash: string, now: Date): Promise<boolean>;
  /** 'retry' 행을 'sending'으로 바꾼다(시도 횟수가 그대로일 때만). 바뀌지 않았으면 false. */
  claimRetry(noticeId: string, userId: string, expectedAttempts: number, now: Date): Promise<boolean>;
  markSent(noticeId: string, userId: string, providerRequestId: string, now: Date): Promise<void>;
  markFailed(noticeId: string, userId: string, retryable: boolean, error: string): Promise<void>;
}

export interface LegalNoticeMemberDirectory {
  /** 확인된 이메일이 있는 회원 전원(익명 사용자 제외). */
  listMembersWithEmail(): Promise<LegalNoticeMember[]>;
}

function toDate(value: unknown): Date | null {
  if (typeof value !== "string" || value === "") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const STATUSES: readonly LegalNoticeDeliveryStatus[] = ["sending", "sent", "retry", "failed"];

function fail(error: { code?: unknown }, action: string): never {
  if (isMissingSchemaError(error)) throw new LegalNoticeStoreUnavailableError();
  throw new Error(`legal_notice_deliveries ${action} 실패(${typeof error.code === "string" ? error.code : "unknown"})`);
}

export function createLegalNoticeDeliveryRepository(client: () => SupabaseClient = getSupabaseServerClient): LegalNoticeDeliveryRepository {
  const table = () => client().from("legal_notice_deliveries");
  return {
    async list(noticeId) {
      const result: LegalNoticeDelivery[] = [];
      const pageSize = 1000;
      for (let from = 0; ; from += pageSize) {
        const { data, error } = await table()
          .select("user_id, status, attempts, attempted_at")
          .eq("notice_id", noticeId)
          .order("id", { ascending: true })
          .range(from, from + pageSize - 1);
        if (error) fail(error, "select");
        const rows: unknown[] = Array.isArray(data) ? data : [];
        for (const row of rows) {
          if (!isRecord(row)) continue;
          const status = STATUSES.find((item) => item === row["status"]);
          const attemptedAt = toDate(row["attempted_at"]);
          if (typeof row["user_id"] !== "string" || !status || !attemptedAt) continue;
          result.push({ userId: row["user_id"], status, attempts: typeof row["attempts"] === "number" ? row["attempts"] : 0, attemptedAt });
        }
        if (rows.length < pageSize) return result;
      }
    },

    async claimNew(noticeId, userId, emailHash, now) {
      const { data, error } = await table()
        .upsert(
          { notice_id: noticeId, user_id: userId, email_hash: emailHash, status: "sending", attempts: 1, attempted_at: now.toISOString() },
          { onConflict: "notice_id,user_id", ignoreDuplicates: true },
        )
        .select("id");
      if (error) fail(error, "insert");
      return Array.isArray(data) && data.length === 1;
    },

    async claimRetry(noticeId, userId, expectedAttempts, now) {
      const { data, error } = await table()
        .update({ status: "sending", attempts: expectedAttempts + 1, attempted_at: now.toISOString(), error: null })
        .eq("notice_id", noticeId)
        .eq("user_id", userId)
        .eq("status", "retry")
        .eq("attempts", expectedAttempts)
        .select("id");
      if (error) fail(error, "update");
      return Array.isArray(data) && data.length === 1;
    },

    async markSent(noticeId, userId, providerRequestId, now) {
      const { error } = await table()
        .update({ status: "sent", sent_at: now.toISOString(), provider_request_id: providerRequestId, error: null })
        .eq("notice_id", noticeId)
        .eq("user_id", userId);
      if (error) fail(error, "update");
    },

    async markFailed(noticeId, userId, retryable, message) {
      const { error } = await table()
        .update({ status: retryable ? "retry" : "failed", error: message.slice(0, 200) })
        .eq("notice_id", noticeId)
        .eq("user_id", userId);
      if (error) fail(error, "update");
    },
  };
}

/** Supabase Auth 관리 API로 회원을 페이지 단위로 읽는다(perPage 1000). */
export function createLegalNoticeMemberDirectory(client: () => SupabaseClient = getSupabaseServerClient): LegalNoticeMemberDirectory {
  return {
    async listMembersWithEmail() {
      const members: LegalNoticeMember[] = [];
      const perPage = 1000;
      for (let page = 1; ; page += 1) {
        const { data, error } = await client().auth.admin.listUsers({ page, perPage });
        if (error) throw new Error("회원 목록을 읽지 못했습니다");
        const users = data.users;
        for (const user of users) {
          const email = typeof user.email === "string" ? user.email.trim() : "";
          const confirmed = toDate(user.email_confirmed_at) ?? toDate(user.confirmed_at);
          const createdAt = toDate(user.created_at);
          if (email === "" || !confirmed || !createdAt || user.is_anonymous === true) continue;
          members.push({ userId: user.id, email, createdAt });
        }
        if (users.length < perPage) return members;
      }
    },
  };
}
