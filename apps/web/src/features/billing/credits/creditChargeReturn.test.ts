import { beforeEach, describe, expect, it } from "vitest";
import {
  CREDIT_RETURN_STORAGE_KEY,
  CREDIT_RETURN_TTL_MS,
  creditChargePath,
  creditReturnBack,
  creditReturnButtonLabel,
  forgetCreditReturn,
  recallCreditReturn,
  rememberCreditReturn,
  resolveCreditReturnTo,
  sanitizeCreditReturnTo,
} from "./creditChargeReturn";

const ORDER = `cr_${"b".repeat(32)}`;

beforeEach(() => {
  window.sessionStorage.clear();
});

describe("creditChargeReturn — 허용 목록", () => {
  it.each(["/settings", "/mypage", "/solve/pencilcanvas"])("%s 허용", (path) => {
    expect(sanitizeCreditReturnTo(path)).toBe(path);
  });

  it.each([
    "https://evil.test",
    "//evil.test",
    "/settings?x=1",
    "/settings#a",
    "/billing/subscribe",
    "/\\evil",
    "",
    null,
    42,
    "constructor",
    "__proto__",
  ])("%s 거부 → 기본 /settings", (value) => {
    expect(sanitizeCreditReturnTo(value)).toBeNull();
    expect(resolveCreditReturnTo(value)).toBe("/settings");
  });

  it("뒤로 가기 라벨·버튼 문구·12B 주소", () => {
    expect(creditReturnBack("/mypage")).toEqual({ to: "/mypage", label: "마이페이지" });
    expect(creditReturnBack("/nope")).toEqual({ to: "/settings", label: "설정" });
    expect(creditReturnButtonLabel("/solve/pencilcanvas")).toBe("문제 풀기로");
    expect(creditChargePath("/settings")).toBe("/billing/credits?returnTo=/settings");
    expect(creditChargePath("https://evil.test")).toBe("/billing/credits?returnTo=/settings");
  });

  it.each(["constructor", "__proto__", "toString", "hasOwnProperty"])(
    "프로토타입 이름 %s는 자기 속성이 아니라 기본값(설정)",
    (name) => {
      expect(creditReturnBack(name)).toEqual({ to: "/settings", label: "설정" });
      expect(creditReturnButtonLabel(name)).toBe("설정으로");
      expect(creditChargePath(name)).toBe("/billing/credits?returnTo=/settings");
    },
  );
});

describe("creditChargeReturn — sessionStorage {orderId → returnTo}, 30분", () => {
  it("남긴 값을 꺼낸다(지우지 않음), forget으로 지운다", () => {
    rememberCreditReturn(ORDER, "/mypage", 1_000);
    expect(recallCreditReturn(ORDER, 2_000)).toBe("/mypage");
    expect(recallCreditReturn(ORDER, 3_000)).toBe("/mypage");
    forgetCreditReturn(ORDER);
    expect(window.sessionStorage.getItem(CREDIT_RETURN_STORAGE_KEY)).toBeNull();
    expect(recallCreditReturn(ORDER, 3_000)).toBe("/settings");
  });

  it("30분이 지나면 기본 /settings, 다음 저장 때 만료 항목 정리", () => {
    rememberCreditReturn(ORDER, "/mypage", 0);
    expect(recallCreditReturn(ORDER, CREDIT_RETURN_TTL_MS)).toBe("/mypage");
    expect(recallCreditReturn(ORDER, CREDIT_RETURN_TTL_MS + 1)).toBe("/settings");
    rememberCreditReturn(`cr_${"c".repeat(32)}`, "/settings", CREDIT_RETURN_TTL_MS + 1);
    const stored = JSON.parse(window.sessionStorage.getItem(CREDIT_RETURN_STORAGE_KEY) ?? "{}") as Record<string, unknown>;
    expect(Object.keys(stored)).toEqual([`cr_${"c".repeat(32)}`]);
  });

  it("허용 목록 밖은 저장하지 않고, 깨진 저장값·주문번호 없음은 기본값", () => {
    rememberCreditReturn(ORDER, "https://evil.test", 0);
    expect(window.sessionStorage.getItem(CREDIT_RETURN_STORAGE_KEY)).toBeNull();
    window.sessionStorage.setItem(CREDIT_RETURN_STORAGE_KEY, "{not json");
    expect(recallCreditReturn(ORDER, 0)).toBe("/settings");
    window.sessionStorage.setItem(CREDIT_RETURN_STORAGE_KEY, JSON.stringify({ [ORDER]: { returnTo: "//evil", savedAt: 0 } }));
    expect(recallCreditReturn(ORDER, 0)).toBe("/settings");
    expect(recallCreditReturn(null, 0)).toBe("/settings");
  });
});
