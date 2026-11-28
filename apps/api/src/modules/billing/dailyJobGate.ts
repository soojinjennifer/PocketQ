/**
 * 일 1회 작업 게이트(Apple 대사·토스 일일 전체 대조 공용, 결제 3-2 §3). 실행 조건을 모두 지킨다:
 * - KST 시작 시각(예: 04:00·04:30) 이후
 * - 마지막 **성공**(lease last_result.succeededAt)에서 intervalMs(20시간) 이상
 * - 마지막 시도(lease last_finished_at)에서 retrySpacingMs(30분) 이상 — 실패·partial 뒤에도 30분 간격으로만 다시 한다
 */
export interface DailyGateLease {
  lastFinishedAt: Date | null;
  lastResult: Record<string, unknown> | null;
}

export interface DailyGateOptions {
  startHourKst: number;
  startMinuteKst?: number;
  intervalMs: number;
  retrySpacingMs: number;
}

export interface DailyGateDecision {
  due: boolean;
  lastSucceededAt: Date | null;
}

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

export function dateFromResult(value: unknown): Date | null {
  if (typeof value !== "string") return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** KST 하루 안 경과 분(0~1439). */
export function kstMinuteOfDay(date: Date): number {
  const kst = new Date(date.getTime() + KST_OFFSET_MS);
  return kst.getUTCHours() * 60 + kst.getUTCMinutes();
}

export function dailyJobDue(lease: DailyGateLease | null, now: Date, options: DailyGateOptions): DailyGateDecision {
  const lastSucceededAt = dateFromResult(lease?.lastResult?.["succeededAt"]);
  if (kstMinuteOfDay(now) < options.startHourKst * 60 + (options.startMinuteKst ?? 0)) return { due: false, lastSucceededAt };
  if (lastSucceededAt && now.getTime() - lastSucceededAt.getTime() < options.intervalMs) return { due: false, lastSucceededAt };
  if (lease?.lastFinishedAt && now.getTime() - lease.lastFinishedAt.getTime() < options.retrySpacingMs) return { due: false, lastSucceededAt };
  return { due: true, lastSucceededAt };
}
