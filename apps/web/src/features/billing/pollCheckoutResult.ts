import type { CheckoutResult } from "shared-types";

/** processing이면 같은 요청을 다시 보내는 간격·최대 횟수(계획 "useCheckoutReturn": 3초 간격 최대 10회). */
export const PROCESSING_RETRY_INTERVAL_MS = 3_000;
export const PROCESSING_MAX_ATTEMPTS = 10;

export interface PollOptions {
  /** 화면을 떠났으면 true — 더 보내지 않는다. */
  isCancelled: () => boolean;
  /** processing 응답마다(첫 응답 포함) 호출 — 화면을 "확인 중"으로 바꾼다. */
  onProcessing?: (result: CheckoutResult) => void;
  sleep?: (ms: number) => Promise<void>;
  intervalMs?: number;
  maxAttempts?: number;
}

export type PollOutcome =
  | { kind: "settled"; result: CheckoutResult }
  | { kind: "exhausted"; result: CheckoutResult }
  | { kind: "cancelled" };

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * `call`(confirm·retry)을 보내고 `processing`이면 같은 요청을 간격을 두고 다시 보낸다. 서버는 같은 authKey·진행 중 주문에
 * 대해 토스를 다시 청구하지 않고 정리된 결과를 돌려준다(API_SPEC confirm "같은 authKey 재방문"). 오류는 그대로 던진다.
 * 최대 횟수(첫 요청 포함)를 넘기면 `exhausted` — 화면은 "확인이 늦어지고 있어요"로 멈추고 새로고침을 안내한다.
 */
export async function pollWhileProcessing(
  call: () => Promise<CheckoutResult>,
  options: PollOptions,
): Promise<PollOutcome> {
  const sleep = options.sleep ?? defaultSleep;
  const intervalMs = options.intervalMs ?? PROCESSING_RETRY_INTERVAL_MS;
  const maxAttempts = options.maxAttempts ?? PROCESSING_MAX_ATTEMPTS;

  for (let attempt = 1; ; attempt += 1) {
    const result = await call();
    if (options.isCancelled()) return { kind: "cancelled" };
    if (result.outcome !== "processing") return { kind: "settled", result };
    options.onProcessing?.(result);
    if (attempt >= maxAttempts) return { kind: "exhausted", result };
    await sleep(intervalMs);
    if (options.isCancelled()) return { kind: "cancelled" };
  }
}
