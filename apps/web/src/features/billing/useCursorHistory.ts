import { useCallback, useEffect, useRef, useState } from "react";
import { billingErrorMessage } from "./billingErrors";

export type CursorHistoryState<T extends { id: string }> =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | {
      kind: "ready";
      items: T[];
      nextCursor: string | null;
      loadingMore: boolean;
      /** "더 보기" 실패 문구(이미 불러온 행은 그대로 둔다). */
      moreError: string | null;
      /** "더 보기"로 새로 붙은 첫 항목 id — 표가 이 행에 초점을 준다(버튼이 사라져도 초점이 문서로 떨어지지 않게, DN-19). */
      focusItemId: string | null;
    };

export interface CursorPage<T> {
  items: T[];
  nextCursor: string | null;
}

/**
 * 커서로 이어 보는 내역(결제 내역 BILL-11, 크레딧 사용 내역 11B) — 첫 페이지 + "더 보기"(`nextCursor`, DN-8).
 * "더 보기"는 요청 중 비활성 + ref 가드(같은 커서 두 번 요청 방지). 불러오면 새로 붙은 첫 행으로 초점을 옮긴다(사후 검수 DN-19 —
 * 마지막 페이지면 버튼이 사라져 초점이 문서로 떨어지므로).
 */
export function useCursorHistory<T extends { id: string }>(
  fetchPage: (cursor: string | null) => Promise<CursorPage<T>>,
  fallbackMessage: string,
): {
  state: CursorHistoryState<T>;
  loadMore: () => Promise<void>;
  retry: () => void;
} {
  const [state, setState] = useState<CursorHistoryState<T>>({ kind: "loading" });
  const requestIdRef = useRef(0);
  const loadingMoreRef = useRef(false);

  // 첫 문장이 `await`이라 effect에서 불러도 동기 setState가 없다.
  const loadFirst = useCallback(async (requestId: number) => {
    try {
      const page = await fetchPage(null);
      if (requestIdRef.current !== requestId) return;
      setState({ kind: "ready", items: page.items, nextCursor: page.nextCursor, loadingMore: false, moreError: null, focusItemId: null });
    } catch (error) {
      if (requestIdRef.current === requestId) setState({ kind: "error", message: billingErrorMessage(error, fallbackMessage) });
    }
  }, [fetchPage, fallbackMessage]);

  useEffect(() => {
    void loadFirst(++requestIdRef.current);
    return () => {
      requestIdRef.current += 1;
    };
  }, [loadFirst]);

  const retry = useCallback(() => {
    setState({ kind: "loading" });
    void loadFirst(++requestIdRef.current);
  }, [loadFirst]);

  const loadMore = useCallback(async () => {
    if (state.kind !== "ready" || !state.nextCursor || loadingMoreRef.current) return;
    loadingMoreRef.current = true;
    const cursor = state.nextCursor;
    const requestId = requestIdRef.current;
    setState((previous) => (previous.kind === "ready" ? { ...previous, loadingMore: true, moreError: null } : previous));
    try {
      const page = await fetchPage(cursor);
      if (requestIdRef.current !== requestId) return;
      setState((previous) =>
        previous.kind === "ready"
          ? {
              kind: "ready",
              items: [...previous.items, ...page.items],
              nextCursor: page.nextCursor,
              loadingMore: false,
              moreError: null,
              // 빈 페이지면 이미 있던 마지막 행으로(버튼이 사라져도 초점이 표 안에 남게).
              focusItemId: page.items[0]?.id ?? previous.items.at(-1)?.id ?? null,
            }
          : previous,
      );
    } catch (error) {
      if (requestIdRef.current !== requestId) return;
      setState((previous) =>
        previous.kind === "ready"
          ? { ...previous, loadingMore: false, moreError: billingErrorMessage(error, fallbackMessage) }
          : previous,
      );
    } finally {
      loadingMoreRef.current = false;
    }
  }, [state, fetchPage, fallbackMessage]);

  return { state, loadMore, retry };
}
