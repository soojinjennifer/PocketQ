import type { NextFunction, Request, Response } from "express";
import { env } from "../config/env";
import { getRequestUser } from "../shared/lib/request-user";

interface Window {
  count: number;
  resetAt: number;
}

/**
 * 아주 단순한 in-memory sliding(고정) window rate limiter.
 * key는 인증된 user.id를 우선하고, 없으면 IP를 사용한다.
 * 서버 프로세스 재시작 시 카운터는 초기화된다 (분산 환경 대응 아님, 이번 단계 범위 밖).
 */
const windows = new Map<string, Window>();

export function rateLimiter(req: Request, res: Response, next: NextFunction): void {
  const key = getRequestUser(req)?.id ?? req.ip ?? "unknown";
  const now = Date.now();
  const existing = windows.get(key);

  if (!existing || existing.resetAt <= now) {
    windows.set(key, { count: 1, resetAt: now + env.rateLimitWindowMs });
    next();
    return;
  }

  if (existing.count >= env.rateLimitMax) {
    res.status(429).json({
      error: { code: "rate_limited", message: "요청이 너무 많습니다. 잠시 후 다시 시도해주세요." },
    });
    return;
  }

  existing.count += 1;
  next();
}

export interface RateLimiterOptions {
  max: number;
  windowMs: number;
  /** 카운터 키. 기본은 기존 rateLimiter와 같다(user.id → IP). */
  keyOf?: (req: Request) => string;
  nowMs?: () => number;
}

/**
 * 독립된 카운터를 가진 rate limiter를 만든다(결제 Phase 2 — 보호자 공개 링크 IP 제한 20회/10분).
 * 기존 `rateLimiter`(전역 카운터, env 한도)는 바꾸지 않는다. IP는 `req.ip`라서 프록시 뒤에서는 `TRUST_PROXY_HOPS`(F8)가 필요하다.
 */
export function createRateLimiter({ max, windowMs, keyOf, nowMs = () => Date.now() }: RateLimiterOptions) {
  const counters = new Map<string, Window>();
  return function limiter(req: Request, res: Response, next: NextFunction): void {
    const key = keyOf ? keyOf(req) : (getRequestUser(req)?.id ?? req.ip ?? "unknown");
    const now = nowMs();
    const existing = counters.get(key);
    if (!existing || existing.resetAt <= now) {
      counters.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }
    if (existing.count >= max) {
      res.status(429).json({
        error: { code: "rate_limited", message: "요청이 너무 많습니다. 잠시 후 다시 시도해주세요." },
      });
      return;
    }
    existing.count += 1;
    next();
  };
}
