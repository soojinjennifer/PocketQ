import type { NextFunction, Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";
import { isSignupAiDeclined, OVERSEAS_SIGNUP_METADATA_KEYS, overseasSignupChoiceOf } from "validation";
import { ConsentStoreUnavailableError, type ConsentEventRecord } from "../infrastructure/persistence/consentRepository";
import { AppError } from "../shared/errors/AppError";
import { setRequestUser } from "../shared/lib/request-user";
import { createRequireOverseasConsent, overseasAiAccess } from "./require-overseas-consent";

let seq = 0;
function event(bundle: "storage" | "ai_processing", action: ConsentEventRecord["action"]): ConsentEventRecord {
  seq += 1;
  return { consentType: "overseas_transfer", action, documentVersion: "overseas-transfer-2026-12", scope: { bundle }, occurredAt: new Date(1_000_000 - seq) };
}

describe("overseasAiAccess — 순수 판정(최근 순 기록)", () => {
  it("1. ai_processing 마지막 agree → 허용", () => {
    expect(overseasAiAccess([event("ai_processing", "agree"), event("ai_processing", "withdraw")], false)).toEqual({ allowed: true });
  });
  it("2. ai_processing 마지막 withdraw → 차단(withdrawn)", () => {
    expect(overseasAiAccess([event("ai_processing", "withdraw"), event("ai_processing", "agree")], false)).toEqual({
      allowed: false,
      reason: "withdrawn",
      bundle: "ai_processing",
    });
  });
  it("3. ai_processing 마지막 decline → 차단(declined)", () => {
    expect(overseasAiAccess([event("ai_processing", "decline")], false)).toEqual({ allowed: false, reason: "declined", bundle: "ai_processing" });
  });
  it("4. storage 마지막 withdraw → ai 동의가 있어도 차단", () => {
    expect(overseasAiAccess([event("storage", "withdraw"), event("ai_processing", "agree")], false)).toEqual({
      allowed: false,
      reason: "withdrawn",
      bundle: "storage",
    });
  });
  it("5. 기록 없음 → 허용(D-1 막지 않음)", () => {
    expect(overseasAiAccess([], false)).toEqual({ allowed: true });
  });
  it("6. 기록 없음 + 가입 메타 AI 거부 → 차단(declined)", () => {
    expect(overseasAiAccess([], true)).toEqual({ allowed: false, reason: "declined", bundle: "ai_processing" });
  });
  it("7. 가입 메타 AI 거부여도 서버에 ai agree가 있으면 허용 / storage agree만 있으면 메타 거부로 차단", () => {
    expect(overseasAiAccess([event("ai_processing", "agree")], true)).toEqual({ allowed: true });
    expect(overseasAiAccess([event("storage", "agree")], true)).toEqual({ allowed: false, reason: "declined", bundle: "ai_processing" });
    expect(overseasAiAccess([event("storage", "agree")], false)).toEqual({ allowed: true });
  });
  it("국외 이전이 아닌 기록·묶음 없는 기록은 무시한다", () => {
    const other: ConsentEventRecord = { consentType: "terms", action: "withdraw", documentVersion: "terms-v1.2", scope: { bundle: "ai_processing" }, occurredAt: new Date() };
    const noBundle: ConsentEventRecord = { ...event("ai_processing", "withdraw"), scope: {} };
    expect(overseasAiAccess([other, noBundle], false)).toEqual({ allowed: true });
  });
});

describe("createRequireOverseasConsent", () => {
  it("차단이면 403 overseas_consent_required + details", async () => {
    const req = {} as Request;
    setRequestUser(req, { id: "u1" });
    const next = vi.fn<(error?: unknown) => void>();
    await createRequireOverseasConsent({ latestOverseasEvents: () => Promise.resolve([event("ai_processing", "withdraw")]) })(req, {} as Response, next as NextFunction);
    const error: unknown = next.mock.calls[0]?.[0];
    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ code: "overseas_consent_required", status: 403, details: { reason: "withdrawn", bundle: "ai_processing" } });
  });

  it("테이블 없음 → 허용(로그 없음), 단 가입 메타 거부면 차단", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const [declined, blocked] of [
      [false, false],
      [true, true],
    ] as const) {
      const req = {} as Request;
      setRequestUser(req, { id: "u1", ...(declined ? { signupAiDeclined: true } : {}) });
      const next = vi.fn<(error?: unknown) => void>();
      await createRequireOverseasConsent({ latestOverseasEvents: () => Promise.reject(new ConsentStoreUnavailableError()) })(req, {} as Response, next as NextFunction);
      expect(next.mock.calls[0]?.[0] instanceof AppError).toBe(blocked);
    }
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("기타 오류 → 허용 + console.error(메시지만)", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const req = {} as Request;
    setRequestUser(req, { id: "u1", signupAiDeclined: true });
    const next = vi.fn<(error?: unknown) => void>();
    await createRequireOverseasConsent({ latestOverseasEvents: () => Promise.reject(new Error("db down")) })(req, {} as Response, next as NextFunction);
    expect(next).toHaveBeenCalledWith();
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("[requireOverseasConsent]"), "db down");
    errorSpy.mockRestore();
  });

  it("사용자 없음 → 401", async () => {
    const req = {} as Request;
    const next = vi.fn<(error?: unknown) => void>();
    await createRequireOverseasConsent({ latestOverseasEvents: () => Promise.resolve([]) })(req, {} as Response, next as NextFunction);
    expect(next.mock.calls[0]?.[0]).toMatchObject({ code: "unauthorized", status: 401 });
  });
});

describe("validation — 가입 S02 메타데이터", () => {
  it("키 이름이 계약과 같다", () => {
    expect(OVERSEAS_SIGNUP_METADATA_KEYS).toEqual({
      storageAgreedAt: "overseas_storage_agreed_at",
      aiProcessing: "overseas_ai_processing",
      documentVersion: "overseas_document_version",
    });
  });
  it("값을 읽고, 모양이 틀리면 null", () => {
    expect(
      overseasSignupChoiceOf({
        overseas_storage_agreed_at: "2026-12-30T01:00:00.000Z",
        overseas_ai_processing: "decline",
        overseas_document_version: "overseas-transfer-2026-12",
      }),
    ).toEqual({ storageAgreedAt: "2026-12-30T01:00:00.000Z", aiProcessing: "decline", documentVersion: "overseas-transfer-2026-12" });
    expect(overseasSignupChoiceOf({ overseas_storage_agreed_at: "x".repeat(65), overseas_ai_processing: "yes" })).toEqual({
      storageAgreedAt: null,
      aiProcessing: null,
      documentVersion: null,
    });
    expect(overseasSignupChoiceOf(null)).toEqual({ storageAgreedAt: null, aiProcessing: null, documentVersion: null });
  });
  it("isSignupAiDeclined", () => {
    expect(isSignupAiDeclined({ overseas_ai_processing: "decline" })).toBe(true);
    expect(isSignupAiDeclined({ overseas_ai_processing: "agree" })).toBe(false);
    expect(isSignupAiDeclined({})).toBe(false);
  });
});
