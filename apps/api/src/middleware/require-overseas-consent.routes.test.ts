/**
 * 정책 2026-12 P1b — AI 라우트 7개의 국외 이전 동의 게이트 통합 테스트. 실제 `createApp`(실제 라우터 체인)을 supertest로 통과한다.
 * 동의 저장소는 메모리 가짜(`FakeConsentRepository`)로, 이용 권한 판정 저장소는 mock으로 바꾼다. 실제 Supabase·AI 호출 없음.
 *
 * 확인: 철회·거부자는 403 `overseas_consent_required`(JSON, SSE 헤더 없음) + 어댑터 호출 0 + 이용 권한 판정 0 + 크레딧 저장소 호출 0.
 * 동의자·기록 없는 기존 회원(D-1)은 기존 동작(게이트 통과 → 이용 권한 판정).
 */
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LLMAdapter } from "../infrastructure/ai/adapter";
import { kst, PAID_SETTINGS } from "../test-support/billingFixtures";
import type { NewConsentEvent } from "../infrastructure/persistence/consentRepository";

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
vi.mock("../infrastructure/persistence/billingRepository", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../infrastructure/persistence/billingRepository")>()),
  billingRepository: repoMock,
  activateBillingDatabase: () => undefined,
}));

const { FakeConsentRepository } = await import("../test-support/fakeConsentRepository");
const consentStore = vi.hoisted(() => ({ current: null as InstanceType<typeof import("../test-support/fakeConsentRepository").FakeConsentRepository> | null }));
vi.mock("../infrastructure/persistence/consentRepository", async (importOriginal) => {
  const original = await importOriginal<typeof import("../infrastructure/persistence/consentRepository")>();
  return {
    ...original,
    // 게이트의 기본 저장소가 테스트마다 바꾸는 메모리 저장소를 읽게 한다.
    createConsentRepository: () => {
      const current = () => {
        if (!consentStore.current) throw new Error("consent store not set");
        return consentStore.current;
      };
      return {
        insertEvents: (events: readonly NewConsentEvent[]) => current().insertEvents(events),
        listForUser: (userId: string) => current().listForUser(userId),
        latestOverseasEvents: (userId: string) => current().latestOverseasEvents(userId),
      };
    },
  };
});

const { createApp } = await import("../app");
const { FakeLLMAdapter } = await import("../infrastructure/ai/fake-adapter");
const { creditRepository } = await import("../infrastructure/persistence/creditRepository");

function store(): InstanceType<typeof FakeConsentRepository> {
  if (!consentStore.current) throw new Error("consent store not set");
  return consentStore.current;
}

const PID = "44444444-4444-4444-8444-444444444444";
const AUTH = { Authorization: "Bearer valid-token" };
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const USER = "overseas-user-1";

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

function signIn(metadata: Record<string, unknown> = { grade: "M2" }): void {
  getUserMock.mockResolvedValue({
    data: { user: { id: USER, created_at: kst("2026-10-01T00:00").toISOString(), user_metadata: metadata } },
    error: null,
  });
}

/** 만료 사용자 — 게이트를 지나 이용 권한 판정까지 가면 402가 난다(동의자 "기존 동작" 확인용). */
function expiredScenario(): void {
  vi.setSystemTime(kst("2027-01-10T12:00"));
  repoMock.getSettings.mockResolvedValue(PAID_SETTINGS);
  repoMock.getTrialEndsAt.mockResolvedValue(kst("2026-10-31T00:00"));
  repoMock.getOpenSubscriptions.mockResolvedValue([]);
  repoMock.getLastPaidSubscription.mockResolvedValue(null);
}

let keySeq = 0;
async function seed(bundle: "storage" | "ai_processing", action: "agree" | "decline" | "withdraw"): Promise<void> {
  keySeq += 1;
  await store().insertEvents([
    {
      subjectUserId: USER,
      actorType: "self",
      consentType: "overseas_transfer",
      documentVersion: "overseas-transfer-2026-12",
      documentRef: "/privacy-v1.1.html",
      scope: { bundle },
      action,
      retentionClass: "membership",
      idempotencyKey: `test-seed-${keySeq}`,
    },
  ]);
}

const creditSpies: ReturnType<typeof vi.spyOn>[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  getUserMock.mockReset();
  for (const mock of Object.values(repoMock)) mock.mockReset();
  let tick = 0;
  // 같은 밀리초에 넣은 기록도 순서가 구분되도록 저장소 시계를 1ms씩 민다.
  consentStore.current = new FakeConsentRepository(() => new Date(Date.parse("2026-12-30T00:00:00Z") + (tick += 1)));
  creditSpies.length = 0;
  for (const key of ["hold", "commit", "release", "getAccountBalance", "getCreditSettings", "hasActiveCharge", "takePrecall"] as const) {
    creditSpies.push(vi.spyOn(creditRepository, key));
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("철회·거부자 — AI 라우트 7개 모두 403, 어댑터·이용 권한·크레딧 호출 0", () => {
  const blocked: [string, () => Promise<void>, Record<string, unknown>, { reason: string; bundle: string }][] = [
    ["ai_processing 철회", () => seed("ai_processing", "withdraw"), { grade: "M2" }, { reason: "withdrawn", bundle: "ai_processing" }],
    ["ai_processing 거부", () => seed("ai_processing", "decline"), { grade: "M2" }, { reason: "declined", bundle: "ai_processing" }],
    ["동의 후 철회(마지막 기록 기준)", async () => {
      await seed("ai_processing", "agree");
      await seed("ai_processing", "withdraw");
    }, { grade: "M2" }, { reason: "withdrawn", bundle: "ai_processing" }],
    ["storage 철회", () => seed("storage", "withdraw"), { grade: "M2" }, { reason: "withdrawn", bundle: "storage" }],
    ["가입 메타 AI 거부 + 서버 기록 없음", () => Promise.resolve(), { grade: "M2", overseas_ai_processing: "decline" }, { reason: "declined", bundle: "ai_processing" }],
  ];

  for (const [label, arrange, metadata, details] of blocked) {
    it.each(AI_ROUTES)(`${label}: %s`, async (_name, call) => {
      signIn(metadata);
      expiredScenario();
      await arrange();
      const { adapter, calls } = recordingAdapter();
      const res = await call(request(createApp(adapter, fakeCas())));
      expect(res.status).toBe(403);
      expect(res.headers["content-type"]).toMatch(/^application\/json/);
      expect(res.headers["content-type"]).not.toMatch(/event-stream/);
      expect(res.body.error.code).toBe("overseas_consent_required");
      expect(res.body.error.details).toEqual(details);
      expect(calls).toEqual([]);
      expect(repoMock.getSettings).not.toHaveBeenCalled();
      expect(repoMock.getTrialEndsAt).not.toHaveBeenCalled();
      for (const spy of creditSpies) expect(spy).not.toHaveBeenCalled();
    });
  }
});

describe("동의자·기록 없는 기존 회원 — 기존 동작(게이트 통과 → 이용 권한 판정)", () => {
  const passing: [string, () => Promise<void>, Record<string, unknown>][] = [
    ["ai_processing 동의", () => seed("ai_processing", "agree"), { grade: "M2" }],
    ["철회 후 다시 동의", async () => {
      await seed("ai_processing", "withdraw");
      await seed("ai_processing", "agree");
    }, { grade: "M2" }],
    ["기록 없음(D-1 막지 않음)", () => Promise.resolve(), { grade: "M2" }],
    ["가입 메타 AI 거부였지만 서버에 동의 기록", () => seed("ai_processing", "agree"), { grade: "M2", overseas_ai_processing: "decline" }],
  ];
  for (const [label, arrange, metadata] of passing) {
    it.each(AI_ROUTES)(`${label}: %s → 402(이용 권한 게이트까지 도달)`, async (_name, call) => {
      signIn(metadata);
      expiredScenario();
      await arrange();
      const res = await call(request(createApp(new FakeLLMAdapter(), fakeCas())));
      expect(res.status).toBe(402);
      expect(res.body.error.code).toBe("subscription_required");
      expect(repoMock.getSettings).toHaveBeenCalled();
    });
  }

  it("허용 기간의 동의자는 인식이 실제로 성공한다(어댑터 호출)", async () => {
    signIn();
    vi.setSystemTime(kst("2026-12-19T12:00"));
    repoMock.getSettings.mockResolvedValue(PAID_SETTINGS);
    repoMock.getTrialEndsAt.mockResolvedValue(kst("2026-10-31T00:00"));
    repoMock.getOpenSubscriptions.mockResolvedValue([]);
    repoMock.getLastPaidSubscription.mockResolvedValue(null);
    await seed("ai_processing", "agree");
    const { adapter, calls } = recordingAdapter();
    const res = await request(createApp(adapter, fakeCas()))
      .post("/api/problems/recognize")
      .set(AUTH)
      .field("inputType", "photo")
      .field("grade", "M2")
      .attach("image", PNG, "p.png");
    expect(res.status).toBe(200);
    expect(calls.length).toBeGreaterThan(0);
  });
});

describe("조회 실패는 허용(D-2 fail-open)", () => {
  it("테이블 없음 → 허용(로그 없음)", async () => {
    signIn();
    expiredScenario();
    store().missingTable = true;
    const [, solve] = AI_ROUTES[3] ?? [];
    if (!solve) throw new Error("route missing");
    const res = await solve(request(createApp(new FakeLLMAdapter(), fakeCas())));
    expect(res.status).toBe(402);
  });

  it("기타 오류 → 허용 + console.error", async () => {
    signIn();
    expiredScenario();
    store().failOverseasLookup = true;
    const [, solve] = AI_ROUTES[3] ?? [];
    if (!solve) throw new Error("route missing");
    const res = await solve(request(createApp(new FakeLLMAdapter(), fakeCas())));
    expect(res.status).toBe(402);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("[requireOverseasConsent]"), expect.any(String));
  });

  it("토큰 없는 요청은 401이고 동의 조회를 하지 않는다", async () => {
    const res = await request(createApp(new FakeLLMAdapter(), fakeCas())).post(`/api/problems/${PID}/solve`).send({});
    expect(res.status).toBe(401);
    expect(store().overseasLookups).toBe(0);
  });
});
