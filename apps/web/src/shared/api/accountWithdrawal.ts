import type {
  OverseasStorageWithdrawalBlocker,
  OverseasStorageWithdrawalNotice,
  OverseasStorageWithdrawalNoticeCode,
  OverseasStorageWithdrawalPreview,
  OverseasStorageWithdrawalRequest,
} from "shared-types";
import { ApiError, parseApiErrorBody } from "./ApiError";
import {
  buildApiUrl,
  createTimeoutSignal,
  fetchWithNetworkError,
  getAuthHeaders,
} from "./httpClient";

/**
 * 해외 서버 저장(국외 이전 storage) 동의 철회 = 계정 삭제(정책 2026-12 P1b). 설정 "계정 삭제(탈퇴)"도 같은 API다.
 * 약관 v1.2 제11조 3항(2026-12-20 오너 결정): 환불 진행 중·유상 크레딧 남음은 막지 않고 `notices`(탈퇴 전 고지)로 알린다.
 * 막힘(토스 결제 기간·App Store 구독·첫 결제 처리 중)이 있으면 미리보기 `allowed: false`, 삭제 요청은 409 `withdrawal_blocked`.
 */

const BLOCKERS: readonly OverseasStorageWithdrawalBlocker[] = [
  "toss_paid_period",
  "apple_subscription",
  "payment_in_progress",
  "credit_payment_in_progress",
];

const NOTICE_CODES: readonly OverseasStorageWithdrawalNoticeCode[] = [
  "refund_in_progress",
  "paid_credits_remaining",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 문자열이 철회 막힘 이유인지(409 `details.reason`도 같은 값). */
export function toWithdrawalBlocker(value: unknown): OverseasStorageWithdrawalBlocker | null {
  return BLOCKERS.find((blocker) => blocker === value) ?? null;
}

/** 알려진 코드 + 문자열 문구인 고지만 남긴다(모르는 코드는 버린다 — 문구는 서버 것을 그대로 쓴다). */
function parseNotices(value: unknown): OverseasStorageWithdrawalNotice[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => {
    if (!isRecord(item) || typeof item["message"] !== "string") return [];
    const code = NOTICE_CODES.find((known) => known === item["code"]);
    return code ? [{ code, message: item["message"] }] : [];
  });
}

function finiteOrZero(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** 응답 본문 → 미리보기. 모양이 틀리면 null. `remaining`·`notices`가 없으면(구 서버) 0·null·빈 배열로 채운다. */
function parsePreview(body: unknown): OverseasStorageWithdrawalPreview | null {
  if (
    !isRecord(body) ||
    typeof body["allowed"] !== "boolean" ||
    typeof body["message"] !== "string"
  )
    return null;
  const blocker = toWithdrawalBlocker(body["blocker"]);
  const remaining = isRecord(body["remaining"]) ? body["remaining"] : {};
  const periodEnd = remaining["basicPeriodEnd"];
  return {
    allowed: body["allowed"] && blocker === null,
    blocker,
    message: body["message"],
    notices: parseNotices(body["notices"]),
    remaining: {
      paidCredits: finiteOrZero(remaining["paidCredits"]),
      bonusCredits: finiteOrZero(remaining["bonusCredits"]),
      basicPeriodEnd: typeof periodEnd === "string" ? periodEnd : null,
    },
  };
}

/** `GET /api/account/overseas-storage-withdrawal/preview` — 지금 철회(=삭제)할 수 있는지, 서버 문구, 남은 이용(약관 제11조 3항). */
export async function fetchStorageWithdrawalPreview(): Promise<OverseasStorageWithdrawalPreview> {
  const authHeaders = await getAuthHeaders();
  const response = await fetchWithNetworkError(
    buildApiUrl("/api/account/overseas-storage-withdrawal/preview"),
    {
      method: "GET",
      headers: authHeaders,
      signal: createTimeoutSignal(),
    },
  );
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok)
    throw parseApiErrorBody(body, response.status, "철회할 수 있는지 확인하지 못했습니다.");
  const preview = parsePreview(body);
  if (!preview)
    throw new ApiError("internal_error", "철회할 수 있는지 확인하지 못했습니다.", response.status);
  return preview;
}

/**
 * `POST /api/account/overseas-storage-withdrawal` — 철회 기록 후 계정 삭제(204). 같은 `idempotencyKey`로 다시 보내면 기록은 한 번만 남고
 * 삭제만 다시 시도한다. 409(`withdrawal_blocked`, `details.reason`)·503·500은 `ApiError`로 던진다. 세션 정리·이동은 호출부 책임.
 */
export async function withdrawOverseasStorage(idempotencyKey: string): Promise<void> {
  const authHeaders = await getAuthHeaders();
  const request: OverseasStorageWithdrawalRequest = { idempotencyKey };
  const response = await fetchWithNetworkError(
    buildApiUrl("/api/account/overseas-storage-withdrawal"),
    {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify(request),
      signal: createTimeoutSignal(),
    },
  );
  if (response.status === 204) return;
  const body: unknown = await response.json().catch(() => null);
  throw parseApiErrorBody(body, response.status, "계정을 삭제하지 못했습니다.");
}
