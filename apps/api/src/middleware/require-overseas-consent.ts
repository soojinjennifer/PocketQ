import type { NextFunction, Request, RequestHandler, Response } from "express";
import { OVERSEAS_TRANSFER_BUNDLES, type OverseasTransferBundle } from "validation";
import {
  ConsentStoreUnavailableError,
  createConsentRepository,
  type ConsentEventRecord,
  type ConsentRepository,
} from "../infrastructure/persistence/consentRepository";
import { AppError } from "../shared/errors/AppError";
import { getRequestUser } from "../shared/lib/request-user";

/**
 * AI를 호출하는 라우트 7개의 국외 이전 동의 게이트(정책 2026-12 P1b, `docs/legal/POLICY_2026-12.md`·처리방침 v1.1 §6).
 * `authenticate` 바로 뒤, `requireEntitlement` 앞에 둔다 — 막히면 이용 권한 판정·크레딧 예약·업로드·SSE 헤더·어댑터 호출이 모두 없다.
 *
 * 판정(`overseasAiAccess`, 오너 결정 D-1 "막지 않음"):
 * - storage 묶음의 마지막 기록이 withdraw·decline → 차단(해외 서버 저장 없이는 AI 결과를 저장할 수 없다)
 * - ai_processing 묶음의 마지막 기록이 agree → 허용 / withdraw·decline → 차단
 * - ai_processing 기록 없음 → 허용. 단 가입 메타데이터에 AI 처리 거부(`signupAiDeclined`)가 있으면 차단
 * - 국외 이전 기록이 하나도 없는 기존 회원은 막지 않는다(D-1). env `OVERSEAS_CONSENT_ENFORCE_FROM`은 쓰지 않는다
 *   (오너 결정 D-1: 미동의 차단 안 함).
 *
 * 차단 → 403 `overseas_consent_required`, `details: { reason: "withdrawn" | "declined", bundle }`.
 * 조회 실패: 테이블 없음(마이그레이션 적용 전) → 허용 / 기타 오류 → 허용 + console.error(D-2 기본값 fail-open).
 */

export type OverseasAiBlockReason = "withdrawn" | "declined";

export type OverseasAiAccess =
  | { allowed: true }
  | { allowed: false; reason: OverseasAiBlockReason; bundle: OverseasTransferBundle };

function bundleOf(record: ConsentEventRecord): OverseasTransferBundle | null {
  const bundle = record.scope["bundle"];
  return OVERSEAS_TRANSFER_BUNDLES.find((item) => item === bundle) ?? null;
}

/** 묶음별 마지막 기록의 행동. `events`는 최근 순이다(처음 본 것이 마지막 기록). */
function latestActions(events: readonly ConsentEventRecord[]): Map<OverseasTransferBundle, ConsentEventRecord["action"]> {
  const latest = new Map<OverseasTransferBundle, ConsentEventRecord["action"]>();
  for (const event of events) {
    if (event.consentType !== "overseas_transfer") continue;
    const bundle = bundleOf(event);
    if (!bundle || latest.has(bundle)) continue;
    latest.set(bundle, event.action);
  }
  return latest;
}

function blockedBy(action: ConsentEventRecord["action"] | undefined): OverseasAiBlockReason | null {
  if (action === "withdraw") return "withdrawn";
  if (action === "decline") return "declined";
  return null;
}

/** 순수 판정. `events`는 회원의 국외 이전 기록(최근 순), `signupAiDeclined`는 가입 메타데이터의 AI 처리 거부. */
export function overseasAiAccess(events: readonly ConsentEventRecord[], signupAiDeclined: boolean): OverseasAiAccess {
  const latest = latestActions(events);
  const storageBlock = blockedBy(latest.get("storage"));
  if (storageBlock) return { allowed: false, reason: storageBlock, bundle: "storage" };
  const aiAction = latest.get("ai_processing");
  if (aiAction === "agree") return { allowed: true };
  const aiBlock = blockedBy(aiAction);
  if (aiBlock) return { allowed: false, reason: aiBlock, bundle: "ai_processing" };
  if (signupAiDeclined) return { allowed: false, reason: "declined", bundle: "ai_processing" };
  return { allowed: true };
}

export const OVERSEAS_CONSENT_REQUIRED_MESSAGE = "해외 AI 처리 동의가 없어 AI 기능을 쓸 수 없어요. 동의하면 다시 이용할 수 있어요.";

export function createRequireOverseasConsent(repository: Pick<ConsentRepository, "latestOverseasEvents">): RequestHandler {
  return async function requireOverseasConsent(req: Request, _res: Response, next: NextFunction): Promise<void> {
    const user = getRequestUser(req);
    if (!user) {
      next(new AppError("unauthorized", "인증이 필요합니다.", 401));
      return;
    }
    let events: ConsentEventRecord[];
    try {
      events = await repository.latestOverseasEvents(user.id);
    } catch (error) {
      if (error instanceof ConsentStoreUnavailableError) {
        // 마이그레이션 적용 전 — 서버 기록이 없으므로 가입 메타데이터만으로 판정한다.
        events = [];
      } else {
        console.error(
          "[requireOverseasConsent] 국외 이전 동의 조회 실패 — 요청을 허용합니다",
          error instanceof Error ? error.message : "unknown",
        );
        next();
        return;
      }
    }
    const access = overseasAiAccess(events, user.signupAiDeclined === true);
    if (!access.allowed) {
      next(
        new AppError("overseas_consent_required", OVERSEAS_CONSENT_REQUIRED_MESSAGE, 403, {
          reason: access.reason,
          bundle: access.bundle,
        }),
      );
      return;
    }
    next();
  };
}

/** 운영 기본 미들웨어(Supabase `consent_events`). AI 라우트 7개가 `authenticate` 바로 뒤에 쓴다. */
export const requireOverseasConsent: RequestHandler = createRequireOverseasConsent(createConsentRepository());
