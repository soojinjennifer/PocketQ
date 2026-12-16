import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LANDING_FROM_APP_HREF,
  hasAuthCallbackParams,
  isLandingFromApp,
  isStandaloneDisplay,
} from "./landing";

describe("landing navigation", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(window.navigator, "standalone");
  });

  it("인증 콜백 흔적(오류·토큰·recovery)을 알아본다", () => {
    expect(hasAuthCallbackParams("", "#error=access_denied&error_code=otp_expired")).toBe(true);
    expect(hasAuthCallbackParams("?error=server_error", "")).toBe(true);
    expect(hasAuthCallbackParams("", "#access_token=x&type=recovery")).toBe(true);
    expect(hasAuthCallbackParams("?code=abc", "")).toBe(true);
    expect(hasAuthCallbackParams("", "")).toBe(false);
    expect(hasAuthCallbackParams("?utm_source=naver", "#start")).toBe(false);
  });

  it("앱에서 랜딩으로 가는 주소는 /home.html?from=app이다", () => {
    expect(LANDING_FROM_APP_HREF).toBe("/home.html?from=app");
  });

  it.each([
    ["?from=app", true],
    ["?utm=x&from=app", true],
    ["", false],
    ["?from=web", false],
  ])("isLandingFromApp(%s) → %s", (search, expected) => {
    expect(isLandingFromApp(search)).toBe(expected);
  });

  it("display-mode: standalone이면 설치 앱으로 본다", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(display-mode: standalone)",
    }));
    expect(isStandaloneDisplay()).toBe(true);
  });

  it("iOS navigator.standalone이 true면 설치 앱으로 본다", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    Object.defineProperty(window.navigator, "standalone", { configurable: true, value: true });
    expect(isStandaloneDisplay()).toBe(true);
  });

  it("브라우저 탭이면 설치 앱이 아니다", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    expect(isStandaloneDisplay()).toBe(false);
  });
});
