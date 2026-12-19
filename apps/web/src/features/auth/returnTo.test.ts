import { describe, expect, it } from "vitest";
import { readReturnToState, sanitizeReturnTo } from "./returnTo";

describe("returnTo (F7)", () => {
  it("/billing/ 경로는 쿼리까지 그대로 허용한다", () => {
    const url = "/billing/checkout/success?checkoutId=c1&authKey=a1&customerKey=k1";
    expect(sanitizeReturnTo(url)).toBe(url);
    expect(readReturnToState({ returnTo: url })).toBe(url);
  });

  it("국외 이전 동의 화면(/consent/overseas)은 정확히 그 경로만 허용한다", () => {
    expect(sanitizeReturnTo("/consent/overseas")).toBe("/consent/overseas");
    expect(sanitizeReturnTo("/consent/overseas?from=mail")).toBe("/consent/overseas?from=mail");
    expect(sanitizeReturnTo("/consent/overseas/x")).toBeNull();
    expect(sanitizeReturnTo("/consent/other")).toBeNull();
  });

  it.each([
    "/mypage",
    "/solve/pencilcanvas",
    "https://evil.test/billing/",
    "//evil.test/billing/",
    "/billing//evil",
    "/billing/\\evil",
    42,
    null,
  ])("%s는 거부한다", (value) => {
    expect(sanitizeReturnTo(value)).toBeNull();
  });

  it("state 모양이 다르면 null", () => {
    expect(readReturnToState(null)).toBeNull();
    expect(readReturnToState({})).toBeNull();
    expect(readReturnToState("x")).toBeNull();
  });
});
