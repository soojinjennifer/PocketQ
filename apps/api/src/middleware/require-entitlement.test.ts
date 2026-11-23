import type { NextFunction, Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EntitlementService } from "../modules/billing/getEntitlement";
import { AppError } from "../shared/errors/AppError";
import { setRequestUser } from "../shared/lib/request-user";
import { createRequireEntitlement } from "./require-entitlement";

function service(canUseAi: EntitlementService["canUseAi"]): EntitlementService {
  return { canUseAi, getEntitlement: vi.fn() };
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
    const next = await run(createRequireEntitlement(service(() => Promise.resolve(true))));
    expect(next).toHaveBeenCalledWith();
  });

  it("권한 없음이면 402 subscription_required", async () => {
    const next = await run(createRequireEntitlement(service(() => Promise.resolve(false))));
    const error = next.mock.calls[0]?.[0] as AppError;
    expect(error).toBeInstanceOf(AppError);
    expect(error.status).toBe(402);
    expect(error.code).toBe("subscription_required");
    expect(error.message).toBe("무료 체험이 종료되었어요. Basic으로 학습을 이어가세요.");
  });

  it("판정이 던지면 허용 + console.error(O2)", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const next = await run(createRequireEntitlement(service(() => Promise.reject(new Error("db down")))));
    expect(next).toHaveBeenCalledWith();
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });

  it("인증 사용자가 없으면 401", async () => {
    const canUseAi = vi.fn(() => Promise.resolve(true));
    const next = await run(createRequireEntitlement(service(canUseAi)), false);
    expect((next.mock.calls[0]?.[0] as AppError).status).toBe(401);
    expect(canUseAi).not.toHaveBeenCalled();
  });
});
