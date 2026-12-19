import { describe, expect, it } from "vitest";
import { aiErrorKindFromCode, toAiErrorKind } from "./aiErrorKind";
import { ApiError } from "./ApiError";
import { NetworkError } from "./NetworkError";

describe("toAiErrorKind", () => {
  it("402 subscription_required → subscription_required", () => {
    expect(toAiErrorKind(new ApiError("subscription_required", "무료 체험이 종료되었어요.", 402))).toBe(
      "subscription_required",
    );
  });

  it("403 overseas_consent_required → overseas_consent_required", () => {
    expect(
      toAiErrorKind(new ApiError("overseas_consent_required", "동의 필요", 403, { reason: "withdrawn", bundle: "ai_processing" })),
    ).toBe("overseas_consent_required");
  });

  it("429 rate_limited → rate_limited", () => {
    expect(toAiErrorKind(new ApiError("rate_limited", "요청이 너무 많아요.", 429))).toBe("rate_limited");
  });

  it("NetworkError(unreachable·timeout) → connection", () => {
    expect(toAiErrorKind(new NetworkError("unreachable"))).toBe("connection");
    expect(toAiErrorKind(new NetworkError("timeout"))).toBe("connection");
  });

  it("그 밖의 ApiError(provider_error 등) → other", () => {
    expect(toAiErrorKind(new ApiError("provider_error", "AI 오류", 502))).toBe("other");
  });

  it("ApiError·NetworkError가 아닌 값 → other", () => {
    expect(toAiErrorKind(new TypeError("Failed to fetch"))).toBe("other");
    expect(toAiErrorKind("oops")).toBe("other");
  });
});

describe("aiErrorKindFromCode", () => {
  it("SSE error 이벤트 코드도 같은 규칙으로 나눈다", () => {
    expect(aiErrorKindFromCode("subscription_required")).toBe("subscription_required");
    expect(aiErrorKindFromCode("rate_limited")).toBe("rate_limited");
    expect(aiErrorKindFromCode("overseas_consent_required")).toBe("overseas_consent_required");
    expect(aiErrorKindFromCode("timeout")).toBe("other");
  });
});
