import type { NextFunction, Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AiAccess, EntitlementService } from "../modules/billing/getEntitlement";
import { AppError } from "../shared/errors/AppError";
import { setRequestUser } from "../shared/lib/request-user";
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
