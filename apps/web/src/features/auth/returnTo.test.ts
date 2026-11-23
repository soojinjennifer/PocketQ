import { describe, expect, it } from "vitest";
import { readReturnToState, sanitizeReturnTo } from "./returnTo";

describe("returnTo (F7)", () => {
  it("/billing/ 경로는 쿼리까지 그대로 허용한다", () => {
    const url = "/billing/checkout/success?checkoutId=c1&authKey=a1&customerKey=k1";
    expect(sanitizeReturnTo(url)).toBe(url);
    expect(readReturnToState({ returnTo: url })).toBe(url);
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
