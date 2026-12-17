import type { LegalNotice, LegalNoticePhase } from "./legalNotices";

export interface ActiveLegalNotice {
  notice: LegalNotice;
  phase: LegalNoticePhase;
}

/** `endsAt`은 초 단위 표기라 그 초 전체(…:59.999)를 포함한다. */
const END_INCLUSIVE_MS = 999;

/**
 * 지금(`nowMs`) 보여 줄 고지를 고른다(순수 함수). 노출 시작 이상·노출 끝 이하인 첫 고지, 없으면 `null`.
 * 시각 문자열에는 KST 오프셋(`+09:00`)이 들어 있어 기기 시간대와 무관하게 판정한다. 해석할 수 없는 시각이면 건너뛴다.
 */
export function selectActiveNotice(notices: readonly LegalNotice[], nowMs: number): ActiveLegalNotice | null {
  for (const notice of notices) {
    const startsAt = Date.parse(notice.noticeStartsAt);
    const endsAt = Date.parse(notice.endsAt);
    const effectiveAt = Date.parse(notice.effectiveAt);
    if (Number.isNaN(startsAt) || Number.isNaN(endsAt) || Number.isNaN(effectiveAt)) continue;
    if (nowMs < startsAt || nowMs > endsAt + END_INCLUSIVE_MS) continue;
    return { notice, phase: nowMs >= effectiveAt ? "effective" : "upcoming" };
  }
  return null;
}

/**
 * 노출을 시작한 고지(끝난 것 포함) 중 첫 번째 — 설정 메뉴 행처럼 배너 기간이 끝나도 비교 페이지로 가는 길은 남긴다.
 */
export function selectPublishedNotice(notices: readonly LegalNotice[], nowMs: number): LegalNotice | null {
  for (const notice of notices) {
    const startsAt = Date.parse(notice.noticeStartsAt);
    if (!Number.isNaN(startsAt) && nowMs >= startsAt) return notice;
  }
  return null;
}
