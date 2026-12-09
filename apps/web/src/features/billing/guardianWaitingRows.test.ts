import type { GuardianConsentCurrentResponse } from "shared-types";
import { describe, expect, it } from "vitest";
import { relationShortLabel } from "./guardianStatusLabel";
import { guardianWaitingRows } from "./guardianWaitingRows";

const PENDING: GuardianConsentCurrentResponse = {
  status: "pending",
  guardianNameMasked: "김*희",
  contactMasked: "g***@example.com",
  relation: "mother",
  // KST 12월 30일 10:12 / 1월 6일 10:12
  requestedAt: "2026-12-30T01:12:00.000Z",
  expiresAt: "2027-01-06T01:12:00.000Z",
};

/** 서버 응답은 런타임 검사 없이 들어온다 — 잘못된 타입을 흉내 낸다. */
function malformed(patch: Record<string, unknown>): GuardianConsentCurrentResponse {
  return { ...PENDING, ...patch };
}

describe("relationShortLabel", () => {
  it("부·모·법정대리인(Q-17 오너 확정 2026-12-09), 그 밖의 값은 null", () => {
    expect(relationShortLabel("father")).toBe("부");
    expect(relationShortLabel("mother")).toBe("모");
    expect(relationShortLabel("legal_guardian")).toBe("법정대리인");
    expect(relationShortLabel("uncle")).toBeNull();
    expect(relationShortLabel("toString")).toBeNull();
    expect(relationShortLabel(1)).toBeNull();
    expect(relationShortLabel(undefined)).toBeNull();
  });
});

describe("guardianWaitingRows", () => {
  it("4행: 보호자 '김*희 (모)' · 보낸 곳 · 요청 일시 · 링크 만료(KST M월 D일 HH:MM)", () => {
    expect(guardianWaitingRows(PENDING)).toEqual([
      { label: "보호자", value: "김*희 (모)" },
      { label: "보낸 곳", value: "g***@example.com" },
      { label: "요청 일시", value: "12월 30일 10:12" },
      { label: "링크 만료", value: "1월 6일 10:12" },
    ]);
  });

  it("조회 전(null)이면 행 없음", () => {
    expect(guardianWaitingRows(null)).toEqual([]);
  });

  it("서버가 relation·requestedAt을 안 주면(구 서버) 관계 괄호·요청 일시 행만 빠진다", () => {
    const legacy: GuardianConsentCurrentResponse = {
      status: "pending",
      guardianNameMasked: "김*희",
      contactMasked: "g***@example.com",
      expiresAt: "2027-01-06T01:12:00.000Z",
    };
    expect(guardianWaitingRows(legacy)).toEqual([
      { label: "보호자", value: "김*희" },
      { label: "보낸 곳", value: "g***@example.com" },
      { label: "링크 만료", value: "1월 6일 10:12" },
    ]);
  });

  it("잘못된 타입(관계가 허용 값 아님·시각이 문자열 아님)이면 그 부분만 생략", () => {
    expect(guardianWaitingRows(malformed({ relation: "uncle", requestedAt: 1_767_000_000_000 }))).toEqual([
      { label: "보호자", value: "김*희" },
      { label: "보낸 곳", value: "g***@example.com" },
      { label: "링크 만료", value: "1월 6일 10:12" },
    ]);
    expect(
      guardianWaitingRows(malformed({ guardianNameMasked: null, contactMasked: 3, expiresAt: {} })),
    ).toEqual([{ label: "요청 일시", value: "12월 30일 10:12" }]);
  });
});
