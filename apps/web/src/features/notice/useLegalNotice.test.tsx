import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TERMS_V1_2_NOTICE } from "./legalNotices";
import { noticeAckKey } from "./noticeAckStore";
import { useLegalNotice, usePublishedLegalNotice } from "./useLegalNotice";

const NOTICES = [TERMS_V1_2_NOTICE];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("useLegalNotice", () => {
  it("노출 시작 1초 전에는 팝업·배너 없음", () => {
    vi.setSystemTime(new Date("2026-12-22T17:59:59+09:00"));
    const { result } = renderHook(() => useLegalNotice("user-a", { notices: NOTICES }));
    expect(result.current.dialog).toBeNull();
    expect(result.current.banner).toBeNull();
  });

  it("노출 시작 시각에는 팝업·배너 있음(시행 예정)", () => {
    vi.setSystemTime(new Date("2026-12-22T18:00:00+09:00"));
    const { result } = renderHook(() => useLegalNotice("user-a", { notices: NOTICES }));
    expect(result.current.dialog?.phase).toBe("upcoming");
    expect(result.current.banner?.phase).toBe("upcoming");
  });

  it("비로그인이면 팝업·배너 없음", () => {
    vi.setSystemTime(new Date("2026-12-23T00:00:00+09:00"));
    const { result } = renderHook(() => useLegalNotice(null, { notices: NOTICES }));
    expect(result.current.dialog).toBeNull();
    expect(result.current.banner).toBeNull();
  });

  it("확인하면 팝업만 닫히고 배너는 남는다, 같은 계정 재마운트에도 팝업 없음, 다른 계정은 팝업", () => {
    vi.setSystemTime(new Date("2026-12-23T00:00:00+09:00"));
    const first = renderHook(() => useLegalNotice("user-a", { notices: NOTICES }));
    act(() => first.result.current.acknowledge());
    expect(first.result.current.dialog).toBeNull();
    expect(first.result.current.banner).not.toBeNull();
    expect(window.localStorage.getItem(noticeAckKey("user-a", TERMS_V1_2_NOTICE))).toBe(
      new Date("2026-12-23T00:00:00+09:00").toISOString(),
    );
    first.unmount();

    expect(renderHook(() => useLegalNotice("user-a", { notices: NOTICES })).result.current.dialog).toBeNull();
    expect(renderHook(() => useLegalNotice("user-b", { notices: NOTICES })).result.current.dialog).not.toBeNull();
  });

  it("저장소 쓰기가 실패해도 이번 마운트에서는 닫히고, 다시 마운트하면 미확인으로 다시 뜬다", () => {
    vi.setSystemTime(new Date("2026-12-23T00:00:00+09:00"));
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("quota", "QuotaExceededError");
    });
    const first = renderHook(() => useLegalNotice("user-a", { notices: NOTICES }));
    act(() => first.result.current.acknowledge());
    expect(first.result.current.dialog).toBeNull();
    first.unmount();
    expect(renderHook(() => useLegalNotice("user-a", { notices: NOTICES })).result.current.dialog).not.toBeNull();
  });

  it("저장소 읽기 예외면 미확인으로 처리해 팝업을 띄운다", () => {
    vi.setSystemTime(new Date("2026-12-23T00:00:00+09:00"));
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });
    expect(renderHook(() => useLegalNotice("user-a", { notices: NOTICES })).result.current.dialog).not.toBeNull();
  });

  it("최신 버전 동의자(hasCurrentConsent)는 팝업 없음·배너 있음(D16), 아니면 기존대로 팝업", () => {
    vi.setSystemTime(new Date("2026-12-23T00:00:00+09:00"));
    const current = renderHook(() => useLegalNotice("user-a", { notices: NOTICES, hasCurrentConsent: true }));
    expect(current.result.current.dialog).toBeNull();
    expect(current.result.current.banner?.phase).toBe("upcoming");
    current.unmount();

    vi.setSystemTime(new Date("2026-12-30T00:00:00+09:00"));
    const afterCutover = renderHook(() => useLegalNotice("user-a", { notices: NOTICES, hasCurrentConsent: true }));
    expect(afterCutover.result.current.dialog).toBeNull();
    expect(afterCutover.result.current.banner?.phase).toBe("effective");
    afterCutover.unmount();

    expect(
      renderHook(() => useLegalNotice("user-a", { notices: NOTICES, hasCurrentConsent: false })).result.current.dialog,
    ).not.toBeNull();
  });

  it("시행일부터는 '시행' 단계", () => {
    vi.setSystemTime(new Date("2026-12-30T00:00:00+09:00"));
    expect(renderHook(() => useLegalNotice("user-a", { notices: NOTICES })).result.current.dialog?.phase).toBe("effective");
  });
});

describe("usePublishedLegalNotice", () => {
  it("노출 시작 전 null, 뒤에는 고지", () => {
    vi.setSystemTime(new Date("2026-12-22T17:59:59+09:00"));
    expect(renderHook(() => usePublishedLegalNotice(NOTICES)).result.current).toBeNull();
    vi.setSystemTime(new Date("2026-12-22T18:00:00+09:00"));
    expect(renderHook(() => usePublishedLegalNotice(NOTICES)).result.current).toBe(TERMS_V1_2_NOTICE);
  });
});
