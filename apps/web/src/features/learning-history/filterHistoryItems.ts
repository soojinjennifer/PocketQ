import type { ProblemHistoryListItemDto } from "validation";

interface HistoryFilter {
  /** 개념 태그. `null`이면 "전체". */
  tag: string | null;
  /** 켜면 저장된 진단이 있는 문제만 남긴다(오답노트, MYPAGE-7). */
  wrongNoteOnly: boolean;
}

/** 개념 태그와 오답노트 조건을 모두 만족하는 항목만 서버 순서 그대로 남긴다. */
export function filterHistoryItems(
  items: readonly ProblemHistoryListItemDto[],
  { tag, wrongNoteOnly }: HistoryFilter,
): ProblemHistoryListItemDto[] {
  return items.filter(
    (item) =>
      (tag === null || item.conceptTags.includes(tag)) && (!wrongNoteOnly || item.diagnosis !== undefined),
  );
}
