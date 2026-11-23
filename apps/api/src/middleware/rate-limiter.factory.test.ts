import type { NextFunction, Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";
import { createRateLimiter } from "./rate-limiter";

function res(): Response {
  const r: Partial<Response> = {};
  r.status = vi.fn().mockReturnValue(r);
  r.json = vi.fn().mockReturnValue(r);
  return r as Response;
}

describe("createRateLimiter", () => {
  it("인스턴스마다 독립 카운터, 창이 지나면 초기화", () => {
    let now = 0;
    const limiter = createRateLimiter({ max: 2, windowMs: 1000, keyOf: (req) => req.ip ?? "x", nowMs: () => now });
    const other = createRateLimiter({ max: 2, windowMs: 1000, keyOf: (req) => req.ip ?? "x", nowMs: () => now });
    const req = { ip: "1.1.1.1" } as Request;
    const next = vi.fn() as NextFunction;
    limiter(req, res(), next);
    limiter(req, res(), next);
    const blocked = res();
    limiter(req, blocked, next);
    expect(blocked.status).toHaveBeenCalledWith(429);
    expect(next).toHaveBeenCalledTimes(2);
    other(req, res(), next);
    expect(next).toHaveBeenCalledTimes(3);
    now = 1000;
    limiter(req, res(), next);
    expect(next).toHaveBeenCalledTimes(4);
  });
});
