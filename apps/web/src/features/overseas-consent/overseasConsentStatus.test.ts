import type { ConsentStatusResponseDto } from "validation";
import { describe, expect, it } from "vitest";
import { deriveOverseasConsentStatus, overseasSettingsValue } from "./overseasConsentStatus";

type Item = ConsentStatusResponseDto["items"][number];

function item(bundle: "storage" | "ai_processing", action: Item["action"]): Item {
  return {
    consentType: "overseas_transfer",
    bundle,
    action,
    documentVersion: "overseas-transfer-2026-12",
    occurredAt: "2026-12-30T00:00:00.000Z",
  };
}

describe("deriveOverseasConsentStatus", () => {
  it("서버 기록이 이긴다 — agree는 agreed, withdraw·decline은 not_agreed", () => {
    expect(
      deriveOverseasConsentStatus([item("storage", "agree"), item("ai_processing", "withdraw")], {
        overseas_ai_processing: "agree",
      }),
    ).toEqual({
      storage: "agreed",
      ai_processing: "not_agreed",
    });
    expect(
      deriveOverseasConsentStatus([item("ai_processing", "decline")], undefined).ai_processing,
    ).toBe("not_agreed");
  });

  it("기록이 없으면 가입 메타데이터(S02, 동기화 전)를 본다", () => {
    expect(
      deriveOverseasConsentStatus([], {
        overseas_storage_agreed_at: "2026-12-30T00:00:00.000Z",
        overseas_ai_processing: "decline",
      }),
    ).toEqual({ storage: "agreed", ai_processing: "not_agreed" });
  });

  it("기록도 메타도 없으면 none(기존 회원 — 막지 않음)", () => {
    expect(deriveOverseasConsentStatus([], {})).toEqual({ storage: "none", ai_processing: "none" });
  });

  it("다른 동의 유형은 무시한다", () => {
    const terms: Item = {
      consentType: "terms",
      bundle: null,
      action: "agree",
      documentVersion: "terms-v1.2",
      occurredAt: "x",
    };
    expect(deriveOverseasConsentStatus([terms], null)).toEqual({
      storage: "none",
      ai_processing: "none",
    });
  });
});

describe("overseasSettingsValue", () => {
  it("모두 동의 / AI 미동의 / 동의 필요", () => {
    expect(overseasSettingsValue({ storage: "agreed", ai_processing: "agreed" })).toBe("모두 동의");
    expect(overseasSettingsValue({ storage: "agreed", ai_processing: "not_agreed" })).toBe(
      "AI 미동의",
    );
    expect(overseasSettingsValue({ storage: "none", ai_processing: "not_agreed" })).toBe(
      "AI 미동의",
    );
    expect(overseasSettingsValue({ storage: "none", ai_processing: "none" })).toBe("동의 필요");
    expect(overseasSettingsValue({ storage: "agreed", ai_processing: "none" })).toBe("동의 필요");
  });
});
