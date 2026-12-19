import { describe, expect, it } from "vitest";
import { overseasConsentHref, readOverseasConsentReturn } from "./overseasConsentReturn";

describe("overseasConsentReturn", () => {
  it("허용 목록의 정확한 경로만 받는다", () => {
    expect(readOverseasConsentReturn("?returnTo=%2Fsettings%2Foverseas-consent")).toEqual({
      to: "/settings/overseas-consent",
      label: "해외 서버 이용 동의",
    });
    expect(readOverseasConsentReturn("?returnTo=/solve/pencilcanvas")).toEqual({
      to: "/solve/pencilcanvas",
      label: "문제 풀기",
    });
  });

  it("없거나 허용 목록 밖이면 마이페이지", () => {
    for (const search of [
      "",
      "?returnTo=https://evil.example",
      "?returnTo=//evil.example",
      "?returnTo=/billing/manage",
      "?returnTo=/solve/pencilcanvas?x=1",
      "?returnTo=constructor",
      "?returnTo=__proto__",
      "?returnTo=toString",
    ]) {
      expect(readOverseasConsentReturn(search)).toEqual({ to: "/mypage", label: "마이페이지" });
    }
  });

  it("주소를 만들면 다시 읽힌다", () => {
    const href = overseasConsentHref("/settings/overseas-consent");
    expect(href).toBe("/consent/overseas?returnTo=%2Fsettings%2Foverseas-consent");
    expect(readOverseasConsentReturn(href.slice(href.indexOf("?"))).to).toBe(
      "/settings/overseas-consent",
    );
  });
});
