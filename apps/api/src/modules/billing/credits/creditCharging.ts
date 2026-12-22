import type { Request, Response } from "express";
import type { BillingCreditsResponse } from "shared-types";
import { creditRepository, type CreditHoldInput, type CreditRepository } from "../../../infrastructure/persistence/creditRepository";
import { inMemoryProblemStore } from "../../../infrastructure/store/inMemoryProblemStore";
import { AppError } from "../../../shared/errors/AppError";
import { EXPIRED_MESSAGES } from "../entitlement";
import type { CreditAccessMode } from "../getEntitlement";
import { kstParts } from "../kstTime";
import { billingAlert } from "../opsAlert";
import { basicRefundRepository } from "../../../infrastructure/persistence/basicRefundRepository";
import { createBasicUseRecorder, type BasicUseRecorder } from "../basicUseRecorder";
import { getRequestBasicUse, getRequestCreditMode } from "./requestCreditMode";
import { activeCreditReviewUserIds } from "./creditPaymentConfig";

/**
 * 선불 크레딧 문제 단위 차감(C1, DC-1 B안).
 *
 * - 차감 키 = 원본(root) 문제 id. 재열람 문제는 원본 키를 이어받는다(DC-2) — 다시 풀어도 차감이 없다.
 * - 진단·풀이·이어풀기·질문·추천 질문: 핸들러가 문제를 확인한 뒤 `begin`으로 예약(hold) → 성공하면 `commit`, 오류면 `release`.
 *   같은 문제의 두 번째 호출부터는 이미 확정된 차감을 찾아 새로 깎지 않는다(잔액 0이어도 계속 쓴다).
 * - 인식·줄 인식: 차감 없음. 인식은 미들웨어가 잔액 ≥ 문제당 차감액을 확인하고, 줄 인식은 `admitUnchargedCall`이 본다.
 *   하루 인식 상한(DC-4, L1 §6B.5)은 **아직 차감되지 않은 문제**의 호출만 센다(새 문제 인식은 항상 센다).
 * - 요청에 크레딧 모드가 없으면(Basic·무료 운영·체험·스위치 off·판정 실패 허용) 모든 단계가 아무것도 하지 않는다 — DB 호출 0.
 * - 차감 RPC 오류는 차감 없이 허용하고 `[billing-alert]` credit_charge_failed를 남긴다(DC-6). 이 서비스의 메서드는 던지지 않는다.
 */

export type CreditChargeRoute = "diagnose" | "solve" | "resume" | "chat" | "suggestions";

export interface ChargeTicket {
  /** 이 요청이 차감 대상(예약을 만들었거나 다른 요청의 예약에 합류)이면 true. false면 commit·release는 아무것도 하지 않는다. */
  readonly active: boolean;
  /** 성공: 예약 확정. 여러 번 불러도 한 번만 한다. 던지지 않는다. */
  commit(): Promise<void>;
  /** 실패: 이 요청이 만든 예약이면 반환(확정 뒤에는 아무것도 하지 않음). 던지지 않는다. */
  release(reason: string): Promise<void>;
}

export type BeginChargeResult = { ok: true; ticket: ChargeTicket } | { ok: false; error: AppError };

export interface BeginChargeInput {
  problemId: string;
  route: CreditChargeRoute;
  /** 후속 질문이면 문제당 질문 상한(DC-3)을 함께 센다. */
  chat?: boolean;
}

export interface CreditChargingService {
  begin(req: Request, input: BeginChargeInput): Promise<BeginChargeResult>;
  /**
   * 차감 없는 호출(인식·줄 인식)의 입장 확인. 통과면 null.
   * - `problemId` null(새 문제 인식): 차감된 문제가 있을 수 없다 — 하루 상한만 센다(잔액은 미들웨어가 확인).
   * - `problemId` 있음(줄 인식): 이미 차감된 문제면 잔액·하루 상한과 무관하게 통과(세지 않는다). 아니면 잔액 ≥ 문제당 차감액(아니면 402)
   *   이고 하루 상한을 센다(넘으면 429).
   * 선불 모드가 아니면 DB 호출 없이 통과. 하루 상한은 설정이 있을 때만 센다.
   */
  admitUnchargedCall(req: Request, problemId: string | null): Promise<AppError | null>;
  /**
   * 재열람의 원본(root) 문제 id. 크레딧 스위치가 꺼져 있으면 null(기존 동작 — 계보를 저장하지 않는다).
   * 원본이 메모리에 있으면 그 root, 없으면 DB `problems.source_problem_id`, 그것도 없으면 원본 자신.
   */
  resolveReopenRoot(userId: string, sourceProblemId: string): Promise<string | null>;
}

export interface CreditChargingDeps {
  repo: CreditRepository;
  clock: () => Date;
  /** 정책 2026-12 §2.1: Basic 요청의 성공 제공 뒤 회차별 첫 유료 이용 기록. 생략하면 기록하지 않는다. */
  basicUse?: BasicUseRecorder;
  /**
   * 토스 가맹 심사 계정(테스트 키일 때만 넘긴다). 무료 운영 중에도 차감되므로, 크레딧 스위치가 꺼져 있어도 재열람 계보를 이어
   * 같은 문제를 다시 풀 때 두 번 차감하지 않는다.
   */
  reviewUserIds?: readonly string[];
}

const NOOP_TICKET: ChargeTicket = Object.freeze({
  active: false,
  commit: () => Promise.resolve(),
  release: () => Promise.resolve(),
});

/**
 * 잔액 부족 402(DC-5): 기존 subscription_required. 판정이 정한 사유(결제 실패가 먼저 — Q35)가 있으면 그 사유·문구,
 * 없으면 credits_exhausted.
 */
export function creditsExhaustedError(mode?: Pick<CreditAccessMode, "denial">): AppError {
  const denial = mode?.denial;
  if (denial) return new AppError("subscription_required", denial.message, 402, { reason: denial.reason });
  return new AppError("subscription_required", EXPIRED_MESSAGES.credits_exhausted, 402, { reason: "credits_exhausted" });
}

export const CHAT_LIMIT_MESSAGE = "이 문제에서 할 수 있는 질문을 모두 했어요. 새 문제로 이어가 주세요.";
export const PRECALL_LIMIT_MESSAGE = "오늘 인식할 수 있는 횟수를 모두 썼어요. 내일 다시 시도해 주세요.";

/** 차감 키: 메모리 저장소의 원본 id(재열람 문제), 없으면 문제 id 자신. */
export function chargeKeyFor(problemId: string): string {
  return inMemoryProblemStore.get(problemId)?.rootProblemId ?? problemId;
}

function kstDate(now: Date): string {
  const p = kstParts(now);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string") return code;
  }
  return "unknown";
}

/**
 * Basic 요청용 표(정책 2026-12 §2.1): 차감은 없고(active false), 성공 확정(commit) 때 회차별 첫 유료 이용을 한 번 기록한다.
 * 실패(release)는 아무것도 하지 않는다.
 */
function basicUseTicket(recorder: BasicUseRecorder, userId: string): ChargeTicket {
  let done = false;
  return {
    active: false,
    commit() {
      if (done) return Promise.resolve();
      done = true;
      recorder.record(userId);
      return Promise.resolve();
    },
    release() {
      done = true;
      return Promise.resolve();
    },
  };
}

export function createCreditCharging({ repo, clock, basicUse, reviewUserIds = [] }: CreditChargingDeps): CreditChargingService {
  const reviewers = new Set(reviewUserIds);
  function alert(step: string, mode: CreditAccessMode, error: unknown, extra = ""): void {
    billingAlert("credit_charge_failed", {
      userId: mode.userId,
      step: `credit_${step}`,
      detail: `credit_${step}: ${errorMessage(error)}${extra ? ` ${extra}` : ""}`,
    });
  }

  /**
   * 예약이 확정 전에 반환됐다(기한 만료 tick·다른 요청의 오류 반환). 같은 키로 다시 예약해 바로 확정한다.
   * 잔액이 모자라면 결과는 이미 나갔으므로 알림만 남긴다.
   */
  async function rehold(mode: CreditAccessMode, holdInput: CreditHoldInput): Promise<void> {
    const outcome = await repo.hold(holdInput);
    if (outcome.outcome === "already_charged") return;
    if (outcome.outcome === "insufficient") {
      alert("commit", mode, new Error("hold released before commit and balance is insufficient"), `key=${holdInput.chargeKey.slice(0, 8)}`);
      return;
    }
    const committed = await repo.commit(outcome.chargeId);
    if (committed !== "committed" && committed !== "already_committed") {
      alert("commit", mode, new Error(`re-hold commit returned ${committed}`));
    }
  }

  function createTicket(
    mode: CreditAccessMode,
    chargeId: string,
    owned: boolean,
    alreadyCommitted: boolean,
    holdInput: CreditHoldInput,
  ): ChargeTicket & { chargeId: string; chatCounted: boolean } {
    // settled: 차감 쪽 결론이 났다(확정했거나 반환했거나 이미 확정된 차감). 이 요청의 성공·실패(finished)와는 따로 둔다 —
    // 이미 확정된 문제의 질문이 실패해도 질문 수는 되돌려야 한다.
    let settled = alreadyCommitted;
    let finished = false;
    const ticket = {
      active: true,
      chargeId,
      chatCounted: false,
      async commit() {
        if (finished) return;
        finished = true;
        if (settled) return;
        settled = true;
        try {
          const outcome = await repo.commit(chargeId);
          if (outcome === "released") await rehold(mode, holdInput);
          else if (outcome === "not_found") alert("commit", mode, new Error("charge not found"));
        } catch (error) {
          alert("commit", mode, error);
        }
      },
      async release(reason: string) {
        if (finished) return;
        finished = true;
        if (ticket.chatCounted) {
          try {
            await repo.countChat(chargeId, -1, null);
          } catch (error) {
            console.error("[creditCharging] 질문 수 되돌리기 실패", errorMessage(error));
          }
        }
        if (settled) return;
        settled = true;
        // 다른 요청의 예약에 합류했으면 반환하지 않는다 — 그 요청이 결과에 따라 확정·반환한다.
        if (!owned) return;
        try {
          await repo.release(chargeId, reason);
        } catch (error) {
          // 반환 실패: 예약은 기한 뒤 tick이 반환한다.
          alert("release", mode, error);
        }
      },
    };
    return ticket;
  }

  return {
    async begin(req, { problemId, route, chat = false }) {
      const mode = getRequestCreditMode(req);
      if (!mode) {
        const use = basicUse ? getRequestBasicUse(req) : undefined;
        return { ok: true, ticket: use && basicUse ? basicUseTicket(basicUse, use.userId) : NOOP_TICKET };
      }
      const holdInput: CreditHoldInput = {
        userId: mode.userId,
        chargeKey: chargeKeyFor(problemId),
        credits: mode.settings.creditsPerProblem,
        problemId,
        route,
        ttlSeconds: mode.settings.holdTtlSeconds,
      };
      let ticket: ReturnType<typeof createTicket>;
      try {
        const outcome = await repo.hold(holdInput);
        if (outcome.outcome === "insufficient") return { ok: false, error: creditsExhaustedError(mode) };
        ticket = createTicket(mode, outcome.chargeId, outcome.outcome === "held", outcome.outcome === "already_charged", holdInput);
      } catch (error) {
        alert("hold", mode, error);
        return { ok: true, ticket: NOOP_TICKET };
      }

      const limit = mode.settings.chatLimitPerProblem;
      if (chat && limit !== null) {
        let allowed: boolean;
        try {
          allowed = await repo.countChat(ticket.chargeId, 1, limit);
        } catch (error) {
          alert("chat_count", mode, error);
          return { ok: true, ticket };
        }
        if (!allowed) {
          await ticket.release("chat_limit");
          return { ok: false, error: new AppError("rate_limited", CHAT_LIMIT_MESSAGE, 429, { reason: "chat_limit" }) };
        }
        ticket.chatCounted = true;
      }
      return { ok: true, ticket };
    },

    async admitUnchargedCall(req, problemId) {
      const mode = getRequestCreditMode(req);
      if (!mode) return null;
      const limit = mode.settings.unchargedPrecallDailyLimit;
      // 차감 여부는 줄 인식에서, 잔액이 모자라거나 하루 상한을 셀 때만 읽는다.
      if (problemId !== null && (!mode.sufficient || limit !== null)) {
        let charged: boolean;
        try {
          charged = await repo.hasActiveCharge(mode.userId, chargeKeyFor(problemId));
        } catch (error) {
          alert("charged_check", mode, error);
          return null;
        }
        if (charged) return null;
        if (!mode.sufficient) return creditsExhaustedError(mode);
      }
      if (limit === null) return null;
      try {
        return (await repo.takePrecall(mode.userId, kstDate(clock()), limit))
          ? null
          : new AppError("rate_limited", PRECALL_LIMIT_MESSAGE, 429, { reason: "precall_daily_limit" });
      } catch (error) {
        alert("precall", mode, error);
        return null;
      }
    },

    async resolveReopenRoot(userId, sourceProblemId) {
      let enabled: boolean;
      try {
        enabled = (await repo.getCreditSettings()).enabled;
      } catch {
        enabled = false;
      }
      if (!enabled && !reviewers.has(userId)) return null;
      const stored = inMemoryProblemStore.get(sourceProblemId);
      if (stored && stored.userId === userId) return stored.rootProblemId ?? sourceProblemId;
      try {
        return (await repo.getSourceProblemId(sourceProblemId)) ?? sourceProblemId;
      } catch {
        return sourceProblemId;
      }
    },
  };
}

/**
 * SSE 라우트(solve·resume)용 확정·반환 규칙: `done`을 보낸 뒤 확정, `done` 전에 오류·연결 끊김이면 반환.
 * 차감 대상이 아니면(ticket.active false) 응답에 리스너도 달지 않는다 — 기존 동작과 같다.
 */
export interface StreamCharge {
  /** `done` 이벤트를 쓴 직후 부른다. */
  done(): Promise<void>;
  /** finally에서 부른다. done 전이었거나 done 전에 연결이 끊겼으면 반환한다. */
  finish(): Promise<void>;
}

export function createStreamCharge(res: Response, ticket: ChargeTicket): StreamCharge {
  // 차감 대상이 아니면 리스너를 달지 않는다. `done`은 표의 commit만 부른다(Basic 첫 이용 기록 — 차감 없는 표는 아무것도 하지 않는다).
  if (!ticket.active) return { done: () => ticket.commit(), finish: () => Promise.resolve() };
  let doneSent = false;
  let clientGone = false;
  res.on("close", () => {
    if (!doneSent) clientGone = true;
  });
  return {
    async done() {
      doneSent = true;
      if (!clientGone) await ticket.commit();
    },
    async finish() {
      if (!doneSent || clientGone) await ticket.release(clientGone ? "client_closed" : "error");
    },
  };
}

/** 10분 tick의 기한 지난 예약 반환 단계. */
export const CREDIT_SWEEP_LIMIT = 200;

/** 기한 지난 예약을 반환한 뒤, 이용 기간(1년)이 지난 크레딧을 소멸시킨다. 반환값은 지금처럼 반환한 예약 수다. */
export function createCreditSweep(repo: Pick<CreditRepository, "sweepHolds" | "expireLots">): { sweep(): Promise<number> } {
  return {
    async sweep() {
      const released = await repo.sweepHolds(CREDIT_SWEEP_LIMIT);
      await repo.expireLots(CREDIT_SWEEP_LIMIT);
      return released;
    },
  };
}

/** `GET /api/billing/credits` 응답 조립. */
export interface CreditStatusService {
  getStatus(userId: string): Promise<BillingCreditsResponse>;
}

export function createCreditStatusService(repo: Pick<CreditRepository, "getCreditSettings" | "getBalanceDetail" | "listActivePacks">): CreditStatusService {
  return {
    async getStatus(userId) {
      const [settings, balance, packs] = await Promise.all([repo.getCreditSettings(), repo.getBalanceDetail(userId), repo.listActivePacks()]);
      return {
        enabled: settings.enabled,
        balance: balance.balance,
        paidBalance: balance.paid,
        bonusBalance: balance.bonus,
        creditsPerProblem: settings.creditsPerProblem,
        wonPerCredit: settings.wonPerCredit,
        packs: packs.map((pack) => ({
          id: pack.id,
          name: pack.name,
          amount: pack.amount,
          credits: pack.credits,
          bonusCredits: pack.bonusCredits,
          totalCredits: pack.credits + pack.bonusCredits,
        })),
      };
    },
  };
}

/** 운영 기본 인스턴스. */
export const creditCharging: CreditChargingService = createCreditCharging({
  repo: creditRepository,
  clock: () => new Date(),
  basicUse: createBasicUseRecorder({ repo: basicRefundRepository, clock: () => new Date() }),
  reviewUserIds: activeCreditReviewUserIds(),
});
export const creditStatusService: CreditStatusService = createCreditStatusService(creditRepository);
export const creditSweep = createCreditSweep(creditRepository);
