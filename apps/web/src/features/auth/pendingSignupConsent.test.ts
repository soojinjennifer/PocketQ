import { afterEach, describe, expect, it } from "vitest";
import {
  clearPendingSignupConsent,
  PENDING_SIGNUP_CONSENT_TTL_MS,
  readPendingSignupConsent,
  savePendingSignupConsent,
} from "./pendingSignupConsent";

const KEY = "pocketq.pendingSignupConsent";
const AGREED = new Date("2026-12-30T01:00:00.000Z");

afterEach(() => {
  window.sessionStorage.clear();
});

describe("pendingSignupConsent", () => {
  it("저장한 사전 동의를 보관 시간 안에서 읽는다", () => {
    savePendingSignupConsent({
      policyVersion: "2026-12-30",
      agreedAt: AGREED.toISOString(),
      overseasAi: "agree",
    });
    expect(
      readPendingSignupConsent(new Date(AGREED.getTime() + PENDING_SIGNUP_CONSENT_TTL_MS)),
    ).toEqual({
      policyVersion: "2026-12-30",
      agreedAt: AGREED.toISOString(),
      overseasAi: "agree",
    });
  });

  it("보관 시간이 지나면 버리고 지운다", () => {
    savePendingSignupConsent({
      policyVersion: "2026-12-30",
      agreedAt: AGREED.toISOString(),
      overseasAi: "decline",
    });
    expect(
      readPendingSignupConsent(new Date(AGREED.getTime() + PENDING_SIGNUP_CONSENT_TTL_MS + 1)),
    ).toBeNull();
    expect(window.sessionStorage.getItem(KEY)).toBeNull();
  });

  it("구버전·모양이 틀린 값·JSON이 아닌 값은 버린다", () => {
    for (const raw of [
      JSON.stringify({
        policyVersion: "2026-10-29",
        agreedAt: AGREED.toISOString(),
        overseasAi: "agree",
      }),
      JSON.stringify({
        policyVersion: "2026-12-30",
        agreedAt: AGREED.toISOString(),
        overseasAi: "maybe",
      }),
      JSON.stringify({ policyVersion: "2026-12-30", agreedAt: "not-a-date", overseasAi: "agree" }),
      "{broken",
    ]) {
      window.sessionStorage.setItem(KEY, raw);
      expect(readPendingSignupConsent(AGREED)).toBeNull();
      expect(window.sessionStorage.getItem(KEY)).toBeNull();
    }
  });

  it("clear는 지운다", () => {
    savePendingSignupConsent({
      policyVersion: "2026-12-30",
      agreedAt: AGREED.toISOString(),
      overseasAi: "agree",
    });
    clearPendingSignupConsent();
    expect(readPendingSignupConsent(AGREED)).toBeNull();
  });
});
