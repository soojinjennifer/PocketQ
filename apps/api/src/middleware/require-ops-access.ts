import { createHash, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { AppError } from "../shared/errors/AppError";
import { getRequestUser } from "../shared/lib/request-user";

/**
 * 결제 Phase 3 내부·관리자 엔드포인트 보호(계획 §2.1·§2.4, DQ-6). 기본 닫힘 — 시크릿이 비면 열리지 않는다.
 * 비교는 sha256 다이제스트(같은 길이)를 `crypto.timingSafeEqual`로 한다. 받은 값·설정 값은 로그·응답에 남기지 않는다.
 */

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

export function secretMatches(received: string | undefined, expected: string): boolean {
  if (expected === "" || received === undefined || received === "") return false;
  return timingSafeEqual(digest(received), digest(expected));
}

function bearer(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const [scheme, token, extra] = header.split(" ");
  if (scheme !== "Bearer" || !token || extra !== undefined) return undefined;
  return token;
}

export interface FailureLimitOptions {
  /** 창 안에서 허용하는 인증 실패 횟수(IP별). 넘으면 429. */
  maxFailures: number;
  windowMs: number;
  nowMs?: () => number;
}

/**
 * 인증 **실패만** 세는 IP별 제한(QA MEDIUM-2). 올바른 시크릿을 가진 호출은 세지도 막지도 않는다 —
 * 프록시 IP를 공유하더라도(TRUST_PROXY_HOPS 미설정) 틀린 시크릿을 보내는 쪽이 정상 스케줄러를 막을 수 없다.
 */
export function createFailureLimiter({ maxFailures, windowMs, nowMs = () => Date.now() }: FailureLimitOptions) {
  const failures = new Map<string, { count: number; resetAt: number }>();
  return {
    /** 실패 1회를 기록하고, 한도를 넘었으면 true. */
    recordFailure(key: string): boolean {
      const now = nowMs();
      const current = failures.get(key);
      if (!current || current.resetAt <= now) {
        failures.set(key, { count: 1, resetAt: now + windowMs });
        return 1 > maxFailures;
      }
      current.count += 1;
      return current.count > maxFailures;
    },
  };
}

const DEFAULT_FAILURE_LIMIT: FailureLimitOptions = { maxFailures: 30, windowMs: 60_000 };

function failureError(limited: boolean, error: AppError): AppError {
  return limited ? new AppError("rate_limited", "요청이 너무 많습니다. 잠시 후 다시 시도해주세요.", 429) : error;
}

/**
 * `/internal/billing/*`(정기 작업 tick): `Authorization: Bearer ${CRON_SECRET}`. **시크릿을 먼저 확인한다.**
 * CRON_SECRET이 비면 503 `internal_unavailable`(닫힘), 다르면 401(본문에 이유를 넣지 않는다), 실패가 IP별 분당 30회를 넘으면 429.
 */
export function createRequireCronSecret(secret: string, limit: FailureLimitOptions = DEFAULT_FAILURE_LIMIT): RequestHandler {
  const limiter = createFailureLimiter(limit);
  return function requireCronSecret(req: Request, _res: Response, next: NextFunction): void {
    if (secret === "") {
      next(new AppError("internal_unavailable", "사용할 수 없습니다.", 503));
      return;
    }
    if (!secretMatches(bearer(req.header("authorization")), secret)) {
      next(failureError(limiter.recordFailure(req.ip ?? "unknown"), new AppError("unauthorized", "인증이 필요합니다.", 401)));
      return;
    }
    next();
  };
}

/** 관리자 토큰 헤더. `Authorization`은 관리자 본인의 Supabase JWT(authenticate)에 쓰므로 토큰은 별도 헤더로 받는다. */
export const ADMIN_TOKEN_HEADER = "x-admin-token";

/**
 * 관리자 1단계(authenticate 전): `X-Admin-Token: ${BILLING_ADMIN_TOKEN}`. 토큰이나 허용 목록이 비면 닫힘(401).
 */
export function createRequireAdminToken(
  token: string,
  allowedUserIds: readonly string[],
  limit: FailureLimitOptions = { maxFailures: 20, windowMs: 60_000 },
): RequestHandler {
  const limiter = createFailureLimiter(limit);
  return function requireAdminToken(req: Request, _res: Response, next: NextFunction): void {
    if (token === "" || allowedUserIds.length === 0 || !secretMatches(req.header(ADMIN_TOKEN_HEADER), token)) {
      // 실패만 센다 — 올바른 토큰의 관리자 호출은 다른 사람의 실패 때문에 막히지 않는다.
      next(failureError(limiter.recordFailure(req.ip ?? "unknown"), new AppError("admin_unauthorized", "관리자 인증이 필요합니다.", 401)));
      return;
    }
    next();
  };
}

/** 관리자 2단계(authenticate 뒤): 로그인한 사용자 id가 허용 목록에 있어야 한다(403). */
export function createRequireAdminUser(allowedUserIds: readonly string[]): RequestHandler {
  const allowed = new Set(allowedUserIds);
  return function requireAdminUser(req: Request, _res: Response, next: NextFunction): void {
    const user = getRequestUser(req);
    if (!user || !allowed.has(user.id)) {
      next(new AppError("admin_unauthorized", "관리자 권한이 없습니다.", 403));
      return;
    }
    next();
  };
}
