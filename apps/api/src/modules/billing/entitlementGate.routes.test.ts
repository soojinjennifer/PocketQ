/**
 * 결제 Phase 1 — AI 라우트 7개의 이용 권한 게이트 통합 테스트(L1_BILLING §3.4, §9 Phase 1 완료 기준 "만료 사용자가 API를
 * 직접 호출해도 AI 요청이 402로 차단됨"). 실제 `createApp` + 메모리 어댑터, 기본 판정 저장소만 mock하고 시계를 고정한다.
 * 실제 Supabase·AI 호출 없음.
 */
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LLMAdapter } from "../../infrastructure/ai/adapter";
import { kst, PAID_SETTINGS } from "../../test-support/billingFixtures";
import type { BillingExpiredReason } from "shared-types";
import type { LastPaidSubscriptionSnapshot, SubscriptionSnapshot } from "./entitlement";

const getUserMock = vi.fn();
vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({ auth: { getUser: getUserMock } })),
}));

const repoMock = vi.hoisted(() => ({
  getSettings: vi.fn(),
  getTrialEndsAt: vi.fn(),
  getOpenSubscriptions: vi.fn(),
  getLastPaidSubscription: vi.fn(),
}));
vi.mock("../../infrastructure/persistence/billingRepository", () => ({
  billingRepository: repoMock,
  activateBillingDatabase: () => undefined,
}));

const { createApp } = await import("../../app");
const { FakeLLMAdapter } = await import("../../infrastructure/ai/fake-adapter");

const PID = "44444444-4444-4444-8444-444444444444";
const AUTH = { Authorization: "Bearer valid-token" };
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** 어댑터의 어떤 메서드든 불리면 기록한다. */
function recordingAdapter(): { adapter: LLMAdapter; calls: string[] } {
  const calls: string[] = [];
  const target = new FakeLLMAdapter();
  const adapter = new Proxy(target, {
    get(obj, prop, receiver) {
      const value: unknown = Reflect.get(obj, prop, receiver);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        calls.push(String(prop));
        return (value as (...a: unknown[]) => unknown).apply(obj, args);
      };
    },
  });
  return { adapter, calls };
}

function fakeCas() {
  return {
    verifyWorkLines: vi.fn(() => Promise.resolve([])),
    verifyFinalAnswer: vi.fn(() => Promise.resolve({ verified: true })),
  };
}

type Call = (agent: ReturnType<typeof request>) => request.Test;

const AI_ROUTES: readonly [string, Call][] = [
  ["POST /api/problems/recognize", (a) => a.post("/api/problems/recognize").set(AUTH).field("grade", "M2").attach("image", PNG, "p.png")],
  ["POST /api/problems/:id/work-lines", (a) => a.post(`/api/problems/${PID}/work-lines`).set(AUTH).attach("image", PNG, "w.png")],
  ["POST /api/problems/:id/diagnose", (a) => a.post(`/api/problems/${PID}/diagnose`).set(AUTH).send({})],
  ["POST /api/problems/:id/solve", (a) => a.post(`/api/problems/${PID}/solve`).set(AUTH).send({ options: { concept: true, solution: true } })],
  ["POST /api/problems/:id/resume", (a) => a.post(`/api/problems/${PID}/resume`).set(AUTH).send({ mode: "own" })],
  ["POST /api/problems/:id/chat", (a) => a.post(`/api/problems/${PID}/chat`).set(AUTH).send({ question: "왜요?", history: [] })],
  ["POST /api/problems/:id/suggestions", (a) => a.post(`/api/problems/${PID}/suggestions`).set(AUTH).send({})],
];

const ALLOWED_ROUTES: readonly [string, Call][] = [
  ["GET /api/problems", (a) => a.get("/api/problems").set(AUTH)],
  ["GET /api/problems/:id", (a) => a.get(`/api/problems/${PID}`).set(AUTH)],
  ["POST /api/problems/:id/reopen", (a) => a.post(`/api/problems/${PID}/reopen`).set(AUTH)],
  ["POST /api/problems/bulk-delete", (a) => a.post("/api/problems/bulk-delete").set(AUTH).send({ problemIds: [PID] })],
  ["DELETE /api/account/unconsented", (a) => a.delete("/api/account/unconsented").set(AUTH)],
];

let userSeq = 0;

function signIn(): string {
  userSeq += 1;
  const id = `gate-user-${userSeq}`;
  getUserMock.mockResolvedValue({
    data: { user: { id, created_at: kst("2026-10-01T00:00").toISOString(), user_metadata: { grade: "M2" } } },
    error: null,
  });
  return id;
}

function scenario(opts: {
  now: string;
  trialEndsAt: string | null;
  subscriptions?: SubscriptionSnapshot[];
  lastPaid?: LastPaidSubscriptionSnapshot | null;
}): void {
  vi.setSystemTime(kst(opts.now));
  repoMock.getSettings.mockResolvedValue(PAID_SETTINGS);
  repoMock.getTrialEndsAt.mockResolvedValue(opts.trialEndsAt ? kst(opts.trialEndsAt) : null);
  repoMock.getOpenSubscriptions.mockResolvedValue(opts.subscriptions ?? []);
  repoMock.getLastPaidSubscription.mockResolvedValue(opts.lastPaid ?? null);
}

const EXPIRED = { now: "2027-01-10T12:00", trialEndsAt: "2026-10-31T00:00" };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  getUserMock.mockReset();
  repoMock.getSettings.mockReset();
  repoMock.getTrialEndsAt.mockReset();
  repoMock.getOpenSubscriptions.mockReset();
  repoMock.getLastPaidSubscription.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("만료 사용자 — AI 라우트 7개 모두 402", () => {
  it.each(AI_ROUTES)("%s → 402 subscription_required, JSON(SSE 아님), 어댑터 미호출", async (_name, call) => {
    signIn();
    scenario(EXPIRED);
    const { adapter, calls } = recordingAdapter();
    const res = await call(request(createApp(adapter, fakeCas())));
    expect(res.status).toBe(402);
    expect(res.headers["content-type"]).toMatch(/^application\/json/);
    expect(res.body).toEqual({
      error: {
        code: "subscription_required",
        message: "무료 체험이 종료되었어요. Basic으로 학습을 이어가세요.",
        details: { reason: "trial_ended" },
      },
    });
    expect(calls).toEqual([]);
  });
});

/** 무료 이용 종료(max(체험 10/31, 무료 운영 12/30)) 뒤에 끝난 유료 구독(12/1~1/1). 환불은 12/31 이후여야 구독 사유가 된다. */
function lastPaid(overrides: Partial<LastPaidSubscriptionSnapshot>): LastPaidSubscriptionSnapshot {
  return {
    provider: "toss",
    status: "expired",
    currentPeriodStart: kst("2026-12-01T00:00"),
    currentPeriodEnd: kst("2027-01-01T00:00"),
    cancelSource: null,
    lastRenewalFailedAt: null,
    refundedAt: null,
    appleAutoRenew: null,
    ...overrides,
  };
}

describe("V-5 만료 사유별 402 문구·details.reason", () => {
  const cases: [BillingExpiredReason | "payment_failed(apple)", LastPaidSubscriptionSnapshot | null, string][] = [
    ["trial_ended", null, "무료 체험이 종료되었어요. Basic으로 학습을 이어가세요."],
    [
      "payment_failed",
      lastPaid({ lastRenewalFailedAt: kst("2027-01-01T03:00") }),
      "결제가 완료되지 않아 Basic 이용이 멈췄어요. 카드를 확인해 주세요.",
    ],
    [
      "payment_failed(apple)",
      lastPaid({ provider: "apple", appleAutoRenew: true }),
      "App Store 결제가 완료되지 않아 Basic 이용이 멈췄어요. 결제 수단을 확인해 주세요.",
    ],
    ["canceled", lastPaid({ cancelSource: "user" }), "Basic 구독 기간이 끝났어요. 다시 구독하면 학습을 이어갈 수 있어요."],
    [
      "refunded",
      lastPaid({ status: "refunded", refundedAt: kst("2026-12-31T00:00") }),
      "환불이 처리되어 Basic 이용이 끝났어요. 다시 구독하면 학습을 이어갈 수 있어요.",
    ],
    ["ended", lastPaid({}), "Basic 구독 기간이 끝났어요. 다시 구독하면 학습을 이어갈 수 있어요."],
  ];
  const [, solve] = AI_ROUTES[3] ?? [];
  const [, recognize] = AI_ROUTES[0] ?? [];

  it.each(cases)("%s", async (label, last, message) => {
    const reason = label === "payment_failed(apple)" ? "payment_failed" : label;
    for (const call of [solve, recognize]) {
      if (!call) throw new Error("route missing");
      signIn();
      scenario({ ...EXPIRED, lastPaid: last });
      const { adapter, calls } = recordingAdapter();
      const res = await call(request(createApp(adapter, fakeCas())));
      expect(res.status).toBe(402);
      expect(res.body).toEqual({ error: { code: "subscription_required", message, details: { reason } } });
      expect(calls).toEqual([]);
    }
  });

  it("사유 조회가 실패해도 차단 유지 + 중립 문구(ended)", async () => {
    signIn();
    scenario(EXPIRED);
    repoMock.getLastPaidSubscription.mockRejectedValue(new Error("db down"));
    const { adapter, calls } = recordingAdapter();
    const [, solveCall] = AI_ROUTES[3] ?? [];
    if (!solveCall) throw new Error("route missing");
    const res = await solveCall(request(createApp(adapter, fakeCas())));
    expect(res.status).toBe(402);
    expect(res.body.error.details).toEqual({ reason: "ended" });
    expect(res.body.error.message).toBe("Basic 구독 기간이 끝났어요. 다시 구독하면 학습을 이어갈 수 있어요.");
    expect(calls).toEqual([]);
  });

  it("허용 상태에서는 사유를 조회하지 않는다", async () => {
    signIn();
    scenario({ now: "2026-12-30T09:00", trialEndsAt: "2026-12-31T15:00" });
    const [, solveCall] = AI_ROUTES[3] ?? [];
    if (!solveCall) throw new Error("route missing");
    const res = await solveCall(request(createApp(new FakeLLMAdapter(), fakeCas())));
    expect(res.status).not.toBe(402);
    expect(repoMock.getLastPaidSubscription).not.toHaveBeenCalled();
  });
});

describe("허용 상태 — 402가 아니다", () => {
  const cases: [string, Parameters<typeof scenario>[0]][] = [
    ["open_promo(무료 운영 기간)", { now: "2026-12-19T12:00", trialEndsAt: "2026-10-31T00:00" }],
    ["trial(체험이 더 늦음)", { now: "2026-12-30T09:00", trialEndsAt: "2026-12-31T15:00" }],
    [
      "basic_active(toss)",
      { ...EXPIRED, subscriptions: [{ provider: "toss", status: "active", currentPeriodEnd: kst("2027-02-01T00:00") }] },
    ],
    [
      "basic_active(apple)",
      { ...EXPIRED, subscriptions: [{ provider: "apple", status: "past_due", currentPeriodEnd: kst("2027-02-01T00:00") }] },
    ],
  ];
  it.each(cases)("%s", async (_name, opts) => {
    for (const [name, call] of AI_ROUTES) {
      signIn();
      scenario(opts);
      const res = await call(request(createApp(new FakeLLMAdapter(), fakeCas())));
      expect({ name, status: res.status }).not.toEqual({ name, status: 402 });
    }
  });
});

describe("기록 열람·본인 데이터 삭제는 만료여도 허용", () => {
  it.each(ALLOWED_ROUTES)("%s → 402 아님, 판정 조회 없음", async (_name, call) => {
    signIn();
    scenario(EXPIRED);
    const res = await call(request(createApp(new FakeLLMAdapter(), fakeCas())));
    expect(res.status).not.toBe(402);
    expect(repoMock.getSettings).not.toHaveBeenCalled();
  });
});

describe("인증이 먼저", () => {
  it("토큰 없는 AI 요청은 401이고 판정 조회를 하지 않는다", async () => {
    scenario(EXPIRED);
    const app = createApp(new FakeLLMAdapter(), fakeCas());
    for (const path of ["recognize", `${PID}/work-lines`, `${PID}/diagnose`, `${PID}/solve`, `${PID}/resume`, `${PID}/chat`, `${PID}/suggestions`]) {
      const res = await request(app).post(`/api/problems/${path}`).send({});
      expect(res.status).toBe(401);
    }
    expect(repoMock.getSettings).not.toHaveBeenCalled();
  });
});

interface StackLayer {
  name?: string;
  handle?: { stack?: StackLayer[] };
  route?: { path: string; methods: Record<string, boolean>; stack: StackLayer[] };
}

/** Express 5 라우터 스택에서 (메서드, 경로, 미들웨어 이름 목록)을 모은다. */
function collectRoutes(stack: readonly StackLayer[]): { method: string; path: string; names: string[] }[] {
  const out: { method: string; path: string; names: string[] }[] = [];
  for (const layer of stack) {
    if (layer.route) {
      for (const method of Object.keys(layer.route.methods)) {
        out.push({ method: method.toUpperCase(), path: layer.route.path, names: layer.route.stack.map((l) => l.name ?? "") });
      }
    } else if (layer.handle?.stack) {
      out.push(...collectRoutes(layer.handle.stack));
    }
  }
  return out;
}

describe("라우트 인벤토리 — 새 AI 라우트가 게이트 없이 추가되지 않게", () => {
  it("POST /problems/* 중 reopen·bulk-delete를 뺀 모든 라우트에 requireEntitlement가 authenticate 바로 뒤에 있다", () => {
    const app = createApp(new FakeLLMAdapter(), fakeCas()) as unknown as { router?: { stack?: StackLayer[] } };
    const routes = collectRoutes(app.router?.stack ?? []);
    const gated = routes.filter(
      (r) => r.method === "POST" && r.path.startsWith("/problems/") && !r.path.endsWith("/reopen") && r.path !== "/problems/bulk-delete",
    );
    expect(gated.map((r) => r.path).sort()).toEqual(
      [
        "/problems/recognize",
        "/problems/:problemId/work-lines",
        "/problems/:problemId/diagnose",
        "/problems/:problemId/solve",
        "/problems/:problemId/resume",
        "/problems/:problemId/chat",
        "/problems/:problemId/suggestions",
      ].sort(),
    );
    for (const route of gated) {
      const index = route.names.indexOf("requireEntitlement");
      expect({ path: route.path, gated: index > 0 }).toEqual({ path: route.path, gated: true });
      // authenticate(recognize는 timeMiddleware로 감싼 authMs 미들웨어) → 국외 이전 동의 게이트(P1b) → requireEntitlement
      expect(route.names.slice(0, index).filter((n) => n !== "attachTimings")).toHaveLength(2);
      expect({ path: route.path, before: route.names[index - 1] }).toEqual({ path: route.path, before: "requireOverseasConsent" });
    }
    const allowed = routes.filter((r) => !gated.includes(r));
    for (const route of allowed) expect(route.names).not.toContain("requireEntitlement");
    for (const route of allowed) expect(route.names).not.toContain("requireOverseasConsent");
  });
});
