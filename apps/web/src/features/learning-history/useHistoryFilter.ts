import { useMemo, useState } from "react";
import type { ProblemHistoryListItemDto } from "validation";
import { filterHistoryItems } from "./filterHistoryItems";

/**
 * 풀이 이력 목록의 개념 필터·오답노트 토글·삭제 선택 상태(MYPAGE-4·MYPAGE-7).
 *
 * 화면에 보이지 않는 항목이 삭제되지 않도록 두 번 막는다(`docs/PROJECT_STATUS.md` §3.35 HIGH 결함):
 * 필터나 토글이 바뀌면 같은 렌더에서 선택을 비우고, 삭제 대상(`selectedVisibleIds`)은 항상 보이는 항목과의 교집합이다.
 */
export function useHistoryFilter(items: ProblemHistoryListItemDto[], wrongNoteAvailable: boolean) {
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [isWrongNoteOn, setIsWrongNoteOn] = useState(false);
  const [checkedIds, setCheckedIds] = useState<ReadonlySet<string>>(new Set());

  // 새로고침·삭제 뒤 오답노트를 쓸 수 없게 되면 버튼이 사라지므로, 켜진 상태에 갇히지 않게 전체 이력으로 돌린다.
  const canUseWrongNote = wrongNoteAvailable && items.length > 0;
  if (isWrongNoteOn && !canUseWrongNote) {
    setIsWrongNoteOn(false);
    setSelectedTag(null);
  }

  // 필터 Pill 라벨은 Figma의 정적 예시가 아니라 실제 목록(오답노트가 켜져도 전체 이력)에 등장한 개념 태그에서 뽑는다.
  const tagOptions = useMemo(() => [...new Set(items.flatMap((item) => item.conceptTags))], [items]);
  // 고른 개념의 마지막 문제를 지우면 그 Pill이 사라지므로, 선택 표시 없는 빈 목록에 갇히지 않게 "전체"로 돌린다.
  if (selectedTag !== null && !tagOptions.includes(selectedTag)) setSelectedTag(null);

  // 렌더 중 이전 값과 비교해 조정한다(React "Adjusting state when a prop changes").
  const [prevFilter, setPrevFilter] = useState({ selectedTag, isWrongNoteOn });
  if (prevFilter.selectedTag !== selectedTag || prevFilter.isWrongNoteOn !== isWrongNoteOn) {
    setPrevFilter({ selectedTag, isWrongNoteOn });
    setCheckedIds(new Set());
  }

  const visibleItems = useMemo(
    () => filterHistoryItems(items, { tag: selectedTag, wrongNoteOnly: isWrongNoteOn }),
    [items, selectedTag, isWrongNoteOn],
  );
  const selectedVisibleIds = visibleItems.map((item) => item.problemId).filter((id) => checkedIds.has(id));

  return {
    tagOptions,
    selectedTag,
    selectTag: setSelectedTag,
    canUseWrongNote,
    isWrongNoteOn,
    /** 오답노트에 모인 문제가 하나도 없다(선택한 개념과 무관). */
    isWrongNoteEmpty: isWrongNoteOn && !items.some((item) => item.diagnosis !== undefined),
    toggleWrongNote: () => {
      setIsWrongNoteOn((prev) => !prev);
      setSelectedTag(null);
    },
    visibleItems,
    checkedIds,
    selectedVisibleIds,
    toggleChecked: (problemId: string) =>
      setCheckedIds((prev) => {
        const next = new Set(prev);
        if (!next.delete(problemId)) next.add(problemId);
        return next;
      }),
    clearChecked: () => setCheckedIds(new Set()),
  };
}
