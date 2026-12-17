import type { NextFunction, Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AiAccess, EntitlementService } from "../modules/billing/getEntitlement";
import { AppError } from "../shared/errors/AppError";
import { setRequestUser } from "../shared/lib/request-user";
import { getRequestCreditMode } from "../modules/billing/credits/requestCreditMode";
import { createRequireEntitlement } from "./require-entitlement";

const TRIAL_ENDED: AiAccess = {
  allowed: false,
  reason: "trial_ended",
  message: "무료 체험이 종료되었어요. Basic으로 학습을 이어가세요.",
};

function service(checkAiAccess: EntitlementService["checkAiAccess"]): EntitlementService {
  return { checkAiAccess, canUseAi: vi.fn(), getEntitlement: vi.fn() };
}

function run(handler: ReturnType<typeof createRequireEntitlement>, withUser = true) {
  const req = {} as Request;
  if (withUser) setRequestUser(req, { id: "user-1" });
  const next = vi.fn() as NextFunction & ReturnType<typeof vi.fn>;
  return Promise.resolve(handler(req, {} as Response, next)).then(() => next);
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("requireEntitlement", () => {
  it("허용이면 next()", async () => {
    const next = await run(createRequireEntitlement(service(() => Promise.resolve({ allowed: true }))));
    expect(next).toHaveBeenCalledWith();
  });

  it("권한 없음이면 402 subscription_required", async () => {
    const next = await run(createRequireEntitlement(service(() => Promise.resolve(TRIAL_ENDED))));
    const error = next.mock.calls[0]?.[0] as AppError;
    expect(error).toBeInstanceOf(AppError);
    expect(error.status).toBe(402);
    expect(error.code).toBe("subscription_required");
    expect(error.message).toBe("무료 체험이 종료되었어요. Basic으로 학습을 이어가세요.");
    expect(error.details).toEqual({ reason: "trial_ended" });
  });

  it("V-5: 사유별 문구와 details.reason을 그대로 싣는다", async () => {
    const access: AiAccess = {
      allowed: false,
      reason: "refunded",
      message: "환불이 처리되어 Basic 이용이 끝났어요. 다시 구독하면 학습을 이어갈 수 있어요.",
    };
    const next = await run(createRequireEntitlement(service(() => Promise.resolve(access))));
    const error = next.mock.calls[0]?.[0] as AppError;
    expect(error.message).toBe(access.message);
    expect(error.details).toEqual({ reason: "refunded" });
  });

  it("판정이 던지면 허용 + console.error(O2)", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const next = await run(createRequireEntitlement(service(() => Promise.reject(new Error("db down")))));
    expect(next).toHaveBeenCalledWith();
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });

  it("인증 사용자가 없으면 401", async () => {
    const check = vi.fn(() => Promise.resolve<AiAccess>({ allowed: true }));
    const next = await run(createRequireEntitlement(service(check)), false);
    expect((next.mock.calls[0]?.[0] as AppError).status).toBe(401);
    expect(check).not.toHaveBeenCalled();
  });
});

describe("requireEntitlement — 선불 크레딧(C1)", () => {
  const MODE = {
    kind: "credit" as const,
    userId: "user-1",
    balance: 0,
    sufficient: false,
    settings: {
      enabled: true,
      creditsPerProblem: 10,
      wonPerCredit: 100,
      holdTtlSeconds: 1800,
      chatLimitPerProblem: null,
      unchargedPrecallDailyLimit: null,
    },
  };
  const EXHAUSTED: AiAccess = { allowed: false, reason: "credits_exhausted", message: "크레딧이 부족해요.", mode: MODE };

  function runWithReq(handler: ReturnType<typeof createRequireEntitlement>) {
    const req = {} as Request;
    setRequestUser(req, { id: "user-1" });
    const next = vi.fn() as NextFunction & ReturnType<typeof vi.fn>;
    return Promise.resolve(handler(req, {} as Response, next)).then(() => ({ next, req }));
  }

  it("기본(인식): 크레딧 부족이면 402 credits_exhausted", async () => {
    const { next } = await runWithReq(createRequireEntitlement(service(() => Promise.resolve(EXHAUSTED))));
    const error = next.mock.calls[0]?.[0] as AppError;
    expect(error.status).toBe(402);
    expect(error.details).toEqual({ reason: "credits_exhausted" });
  });

  it("문제 단위: 크레딧 부족이어도 통과하고 요청에 모드를 붙인다", async () => {
    const { next, req } = await runWithReq(createRequireEntitlement(service(() => Promise.resolve(EXHAUSTED)), { perProblem: true }));
    expect(next).toHaveBeenCalledWith();
    expect(getRequestCreditMode(req)).toEqual(MODE);
  });

  it("문제 단위여도 모드 없는 차단(구독·체험 종료, 스위치 off)은 기존대로 402", async () => {
    const { next } = await runWithReq(createRequireEntitlement(service(() => Promise.resolve(TRIAL_ENDED)), { perProblem: true }));
    expect((next.mock.calls[0]?.[0] as AppError).status).toBe(402);
  });

  it("credit 허용이면 모드를 붙이고, 모드 없는 허용은 붙이지 않는다", async () => {
    const credit = await runWithReq(
      createRequireEntitlement(service(() => Promise.resolve<AiAccess>({ allowed: true, mode: { ...MODE, sufficient: true, balance: 50 } }))),
    );
    expect(getRequestCreditMode(credit.req)).toMatchObject({ sufficient: true, balance: 50 });
    const free = await runWithReq(createRequireEntitlement(service(() => Promise.resolve<AiAccess>({ allowed: true }))));
    expect(getRequestCreditMode(free.req)).toBeUndefined();
  });
});
