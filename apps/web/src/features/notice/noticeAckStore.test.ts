import { afterEach, describe, expect, it, vi } from "vitest";
import { TERMS_V1_2_NOTICE } from "./legalNotices";
import { acknowledgeNotice, isNoticeAcknowledged, noticeAckKey, type NoticeAckStorage } from "./noticeAckStore";

const NOW = new Date("2026-12-23T00:00:00+09:00");

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

function throwingStorage(): NoticeAckStorage {
  return {
    getItem: () => {
      throw new DOMException("denied", "SecurityError");
    },
    setItem: () => {
      throw new DOMException("quota", "QuotaExceededError");
    },
  };
}

describe("noticeAckStore", () => {
  it("키는 pocketq.notice.ack.{userId}.{id}@{version}", () => {
    expect(noticeAckKey("user-a", TERMS_V1_2_NOTICE)).toBe("pocketq.notice.ack.user-a.terms-v1.2@4");
  });

  it("확인 전에는 미확인, 확인하면 같은 계정은 확인됨(값은 확인 시각)", () => {
    expect(isNoticeAcknowledged("user-a", TERMS_V1_2_NOTICE)).toBe(false);
    expect(acknowledgeNotice("user-a", TERMS_V1_2_NOTICE, NOW)).toBe(true);
    expect(isNoticeAcknowledged("user-a", TERMS_V1_2_NOTICE)).toBe(true);
    expect(window.localStorage.getItem("pocketq.notice.ack.user-a.terms-v1.2@4")).toBe(NOW.toISOString());
  });

  it("사용자별 키 — 다른 계정은 여전히 미확인", () => {
    acknowledgeNotice("user-a", TERMS_V1_2_NOTICE, NOW);
    expect(isNoticeAcknowledged("user-b", TERMS_V1_2_NOTICE)).toBe(false);
  });

  it("고지 버전이 오르면 다시 미확인", () => {
    acknowledgeNotice("user-a", TERMS_V1_2_NOTICE, NOW);
    expect(isNoticeAcknowledged("user-a", { ...TERMS_V1_2_NOTICE, version: TERMS_V1_2_NOTICE.version + 1 })).toBe(false);
  });

  it("저장소 읽기 예외는 미확인, 쓰기 예외는 false(던지지 않음)", () => {
    const storage = throwingStorage();
    expect(isNoticeAcknowledged("user-a", TERMS_V1_2_NOTICE, storage)).toBe(false);
    expect(acknowledgeNotice("user-a", TERMS_V1_2_NOTICE, NOW, storage)).toBe(false);
  });

  it("저장소 자체를 쓸 수 없으면(null) 미확인·쓰기 실패", () => {
    expect(isNoticeAcknowledged("user-a", TERMS_V1_2_NOTICE, null)).toBe(false);
    expect(acknowledgeNotice("user-a", TERMS_V1_2_NOTICE, NOW, null)).toBe(false);
  });

  it("window.localStorage 접근이 던져도 미확인으로 처리", () => {
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });
    expect(isNoticeAcknowledged("user-a", TERMS_V1_2_NOTICE)).toBe(false);
    expect(acknowledgeNotice("user-a", TERMS_V1_2_NOTICE, NOW)).toBe(false);
  });
});
