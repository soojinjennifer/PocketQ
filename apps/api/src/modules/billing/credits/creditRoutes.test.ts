/**
 * 선불 크레딧 C1 — 실제 `createApp` + 라우터를 통과하는 통합 테스트. 판정 저장소(billingRepository)·크레딧 저장소(fake)·
 * 문제 저장소만 mock하고 시계를 고정한다. 실제 Supabase·AI 호출 없음.
 *
 * C1 완료 조건(계획 §6): 같은 문제 차감 1건, 오류·done 전 끊김 시 반환, 구독·체험·무료 운영 중 차감 0, 재열람 차감 0,
 * 스위치 off면 기존 동작과 동일.
 */
import { once } from "node:events";
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SolveRequest, SolveStreamEvent } from "../../../infrastructure/ai/adapter";
import type { FakeCreditRepository } from "../../../test-support/fakeCreditRepository";
import { kst, PAID_SETTINGS } from "../../../test-support/billingFixtures";
import { DEFAULT_BILLING_SETTINGS } from "../billingSettings";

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
vi.mock("../../../infrastructure/persistence/billingRepository", () => ({
  billingRepository: repoMock,
  activateBillingDatabase: () => undefined,
  isMissingSchemaError: () => false,
}));

vi.mock("../../../infrastructure/persistence/creditRepository", async () => {
  const { FakeCreditRepository: Fake } = await import("../../../test-support/fakeCreditRepository");
  return { creditRepository: new Fake(), activateCreditDatabase: () => undefined };
});

const problemRepoMock = vi.hoisted(() => ({
  saveProblem: vi.fn(() => Promise.resolve()),
  saveSolution: vi.fn(() => Promise.resolve()),
  saveSolutionFigures: vi.fn(() => Promise.resolve()),
  saveResumeSolution: vi.fn(() => Promise.resolve()),
  saveResumeFigures: vi.fn(() => Promise.resolve()),
  figureColumnsAvailable: vi.fn(() => Promise.resolve(false)),
  resumeTableAvailable: vi.fn(() => Promise.resolve(false)),
  saveChatTurn: vi.fn(() => Promise.resolve()),
  listProblems: vi.fn(() => Promise.resolve({ items: [] })),
  getProblemDetail: vi.fn(),
  deleteProblems: vi.fn(() => Promise.resolve([])),
}));
vi.mock("../../../infrastructure/persistence/problemRepository", () => ({ problemRepository: problemRepoMock }));

const { createApp } = await import("../../../app");
const { FakeLLMAdapter } = await import("../../../infrastructure/ai/fake-adapter");
const { creditRepository } = await import("../../../infrastructure/persistence/creditRepository");
const { inMemoryProblemStore } = await import("../../../infrastructure/store/inMemoryProblemStore");
const credits = creditRepository as unknown as FakeCreditRepository;

const AUTH = { Authorization: "Bearer valid-token" };
const JPEG = { filename: "p.jpg", contentType: "image/jpeg" };
const NOW = "2027-01-10T12:00";

function fakeCas() {
  return {
    verifyWorkLines: vi.fn(() => Promise.resolve([])),
    verifyFinalAnswer: vi.fn(() => Promise.resolve({ verified: true })),
  };
}

let userSeq = 0;
let userId = "";

function signIn(): string {
  userSeq += 1;
  userId = `00000000-0000-4000-8000-${String(userSeq).padStart(12, "0")}`;
  getUserMock.mockResolvedValue({
    data: { user: { id: userId, created_at: kst("2026-10-01T00:00").toISOString(), user_metadata: { grade: "M2" } } },
    error: null,
  });
  return userId;
}

type Mode = "expired" | "basic" | "trial" | "promo";

function scenario(mode: Mode): void {
  repoMock.getSettings.mockResolvedValue(mode === "promo" ? DEFAULT_BILLING_SETTINGS : PAID_SETTINGS);
  repoMock.getTrialEndsAt.mockResolvedValue(mode === "trial" ? kst("2027-01-12T00:00") : kst("2026-10-31T00:00"));
  repoMock.getOpenSubscriptions.mockResolvedValue(
    mode === "basic" ? [{ provider: "toss", status: "active", currentPeriodEnd: kst("2027-02-01T00:00") }] : [],
  );
  repoMock.getLastPaidSubscription.mockResolvedValue(null);
}

async function grant(paid: number, bonus = 0): Promise<void> {
  await credits.grant({ userId, paid, bonus, idempotencyKey: `g-${userId}-${paid}-${bonus}`, source: "admin" });
}

function app(adapter = new FakeLLMAdapter()) {
  return createApp(adapter, fakeCas());
}

async function recognize(target: ReturnType<typeof app>): Promise<request.Response> {
  return request(target).post("/api/problems/recognize").set(AUTH).field("inputType", "photo").field("grade", "M2").attach("image", Buffer.from("img"), JPEG);
}

const solve = (target: ReturnType<typeof app>, id: string) =>
  request(target).post(`/api/problems/${id}/solve`).set(AUTH).send({ options: { concept: true, solution: true } });
const diagnose = (target: ReturnType<typeof app>, id: string) =>
  request(target).post(`/api/problems/${id}/diagnose`).set(AUTH).send({ workLines: [{ lineNo: 1, latex: "2x=4" }] });
const resume = (target: ReturnType<typeof app>, id: string) =>
  request(target).post(`/api/problems/${id}/resume`).set(AUTH).send({ mode: "alternative" });
const chat = (target: ReturnType<typeof app>, id: string) =>
  request(target).post(`/api/problems/${id}/chat`).set(AUTH).send({ question: "왜요?", history: [] });
const suggestions = (target: ReturnType<typeof app>, id: string) => request(target).post(`/api/problems/${id}/suggestions`).set(AUTH).send({});
const workLines = (target: ReturnType<typeof app>, id: string) =>
  request(target).post(`/api/problems/${id}/work-lines`).set(AUTH).attach("image", Buffer.from("img"), JPEG);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(kst(NOW));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  credits.reset();
  credits.settings = { ...credits.settings, enabled: true };
  getUserMock.mockReset();
  for (const fn of Object.values(repoMock)) fn.mockReset();
  problemRepoMock.getProblemDetail.mockReset();
  signIn();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("같은 원본 문제는 한 번만 차감", () => {
  it("인식 → 풀이×3 → 진단 → 이어풀기 → 질문×10 → 추천 질문 = 확정 차감 1건(10크레딧)", async () => {
    scenario("expired");
    await grant(100);
    const target = app();
    const recognized = await recognize(target);
    expect(recognized.status).toBe(200);
    const id = (recognized.body as { problemId: string }).problemId;
    expect(credits.charges).toHaveLength(0); // 인식은 차감 없음

    for (let i = 0; i < 3; i += 1) {
      const res = await solve(target, id);
      expect(res.text).toContain("event: done");
    }
    expect((await diagnose(target, id)).status).toBe(200);
    expect((await resume(target, id)).text).toContain("event: done");
    for (let i = 0; i < 10; i += 1) expect((await chat(target, id)).status).toBe(200);
    expect((await suggestions(target, id)).status).toBe(200);

    expect(credits.charges).toHaveLength(1);
    expect(credits.committedCharges(userId)).toHaveLength(1);
    expect(credits.charges[0]).toMatchObject({ chargeKey: id, route: "solve", credits: 10 });
    expect(credits.balanceOf(userId)).toBe(90);
  });

  it("이미 차감된 문제는 잔액 0이어도 풀이·질문·줄 인식이 된다. 새 문제는 402", async () => {
    scenario("expired");
    await grant(10);
    const target = app();
    const id = ((await recognize(target)).body as { problemId: string }).problemId;
    expect((await solve(target, id)).text).toContain("event: done");
    expect(credits.balanceOf(userId)).toBe(0);

    expect((await solve(target, id)).text).toContain("event: done");
    expect((await chat(target, id)).status).toBe(200);
    expect((await workLines(target, id)).status).toBe(200);
    expect(credits.committedCharges(userId)).toHaveLength(1);

    const fresh = await recognize(target);
    expect(fresh.status).toBe(402);
    expect(fresh.body).toEqual({
      error: {
        code: "subscription_required",
        message: "크레딧이 부족해요. 충전하거나 Basic을 구독하면 학습을 이어갈 수 있어요.",
        details: { reason: "credits_exhausted" },
      },
    });
  });
});

describe("잔액 부족", () => {
  it("차감되지 않은 문제의 풀이는 스트림을 열기 전에 JSON 402(credits_exhausted), 어댑터 미호출", async () => {
    scenario("expired");
    await grant(10);
    const target = app();
    const first = ((await recognize(target)).body as { problemId: string }).problemId;
    await credits.adminAdjust({ userId, delta: -5, kind: "paid", idempotencyKey: `rv-${userId}`, reason: "test" });
    const solveSpy = vi.spyOn(FakeLLMAdapter.prototype, "solve");
    const res = await solve(target, first);
    expect(res.status).toBe(402);
    expect(res.headers["content-type"]).toMatch(/^application\/json/);
    expect((res.body as { error: { details: unknown } }).error.details).toEqual({ reason: "credits_exhausted" });
    expect(solveSpy).not.toHaveBeenCalled();
    expect(credits.charges).toHaveLength(0);
  });

  it("줄 인식: 차감되지 않은 문제 + 잔액 부족이면 402", async () => {
    scenario("expired");
    await grant(10);
    const target = app();
    const id = ((await recognize(target)).body as { problemId: string }).problemId;
    await credits.adminAdjust({ userId, delta: -5, kind: "paid", idempotencyKey: `rv2-${userId}`, reason: "test" });
    const res = await workLines(target, id);
    expect(res.status).toBe(402);
    expect((res.body as { error: { details: unknown } }).error.details).toEqual({ reason: "credits_exhausted" });
  });
});

describe("Q35: 결제 실패와 크레딧 부족이 겹칠 때", () => {
  it("새 문제는 결제 실패 402가 먼저, 이미 차감된 문제는 계속 쓴다", async () => {
    scenario("expired");
    await grant(10);
    const target = app();
    const charged = ((await recognize(target)).body as { problemId: string }).problemId;
    const pending = ((await recognize(target)).body as { problemId: string }).problemId;
    expect((await solve(target, charged)).text).toContain("event: done");
    expect(credits.balanceOf(userId)).toBe(0);
    repoMock.getLastPaidSubscription.mockResolvedValue({
      provider: "toss",
      status: "past_due",
      currentPeriodStart: kst("2026-12-01T00:00"),
      currentPeriodEnd: kst("2027-01-01T00:00"),
      cancelSource: null,
      lastRenewalFailedAt: kst("2027-01-01T03:00"),
      refundedAt: null,
      appleAutoRenew: null,
    });
    const PAYMENT_FAILED = {
      error: {
        code: "subscription_required",
        message: "결제가 완료되지 않아 Basic 이용이 멈췄어요. 카드를 확인해 주세요.",
        details: { reason: "payment_failed" },
      },
    };
    const blocked = await solve(target, pending);
    expect(blocked.status).toBe(402);
    expect(blocked.body).toEqual(PAYMENT_FAILED);
    const fresh = await recognize(target);
    expect(fresh.body).toEqual(PAYMENT_FAILED);
    expect((await chat(target, charged)).status).toBe(200);
    expect(credits.committedCharges(userId)).toHaveLength(1);
  });
});

/** done 전에 던지는 어댑터. */
class FailingSolveAdapter extends FakeLLMAdapter {
  override async *solve(_req: SolveRequest): AsyncIterable<SolveStreamEvent> {
    await Promise.resolve();
    yield { delta: "부분" };
    throw new Error("provider down");
  }
}

/** delta 하나를 보내고 `gate`가 풀릴 때까지 기다렸다가 done을 보내는 어댑터. */
class GatedSolveAdapter extends FakeLLMAdapter {
  constructor(private readonly gate: Promise<void>) {
    super();
  }

  override async *solve(req: SolveRequest): AsyncIterable<SolveStreamEvent> {
    yield { delta: "시작" };
    await this.gate;
    for await (const event of super.solve(req)) {
      if (!("delta" in event)) yield event;
    }
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const started = performance.now();
  while (!predicate()) {
    if (performance.now() - started > timeoutMs) throw new Error("waitFor timeout");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("오류·끊김이면 예약 반환", () => {
  it("어댑터 오류(done 전) → SSE error + 예약 반환, 잔액 그대로", async () => {
    scenario("expired");
    await grant(10);
    const target = app(new FailingSolveAdapter());
    const id = ((await recognize(target)).body as { problemId: string }).problemId;
    const res = await solve(target, id);
    expect(res.text).toContain("event: error");
    expect(res.text).not.toContain("event: done");
    await waitFor(() => credits.charges[0]?.status === "released");
    expect(credits.balanceOf(userId)).toBe(10);
    expect(credits.committedCharges(userId)).toHaveLength(0);
  });

  it("done 전에 클라이언트가 끊으면 → 확정하지 않고 반환", async () => {
    scenario("expired");
    await grant(10);
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const target = app(new GatedSolveAdapter(gate));
    const id = ((await recognize(target)).body as { problemId: string }).problemId;

    const server = target.listen(0);
    await once(server, "listening");
    try {
      const { port } = server.address() as AddressInfo;
      const body = JSON.stringify({ options: { concept: true, solution: true } });
      const req = httpRequest({
        host: "127.0.0.1",
        port,
        method: "POST",
        path: `/api/problems/${id}/solve`,
        headers: { ...AUTH, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
      });
      req.on("error", () => undefined);
      req.end(body);
      const [response] = (await once(req, "response")) as [NodeJS.ReadableStream];
      await once(response, "data");
      expect(credits.charges[0]?.status).toBe("held");
      req.destroy();
      await new Promise((resolve) => setTimeout(resolve, 50));
      open();
      await waitFor(() => credits.charges[0]?.status === "released");
      expect(credits.charges[0]?.releaseReason).toBe("client_closed");
      expect(credits.balanceOf(userId)).toBe(10);
    } finally {
      server.close();
    }
  });

  it("질문 오류(질문이 첫 차감) → 반환, 다음 성공 질문이 차감", async () => {
    scenario("expired");
    await grant(10);
    const adapter = new FakeLLMAdapter();
    const chatSpy = vi.spyOn(adapter, "chat").mockRejectedValueOnce(new Error("provider down"));
    const target = app(adapter);
    const id = ((await recognize(target)).body as { problemId: string }).problemId;
    // 풀이 결과만 메모리에 둔다(풀이 라우트를 거치지 않아 차감 없음) — 질문이 이 문제의 첫 차감이다.
    inMemoryProblemStore.setSolution(id, {
      conceptMd: "개념",
      solutionMd: "풀이",
      answerMd: "2",
      conceptTags: [],
      aiProvider: "openai",
      aiModel: "test",
    });
    const failed = await chat(target, id);
    expect(failed.status).toBeGreaterThanOrEqual(500);
    expect(credits.charges).toHaveLength(1);
    expect(credits.charges[0]).toMatchObject({ route: "chat", status: "released" });
    expect(credits.balanceOf(userId)).toBe(10);

    expect((await chat(target, id)).status).toBe(200);
    expect(chatSpy).toHaveBeenCalledTimes(2);
    // JSON 라우트는 응답을 보낸 뒤 확정한다(응답 지연 없음).
    await waitFor(() => credits.committedCharges(userId).length === 1);
    expect(credits.balanceOf(userId)).toBe(0);
  });
});

describe("구독·체험·무료 운영 중에는 차감 0", () => {
  it.each<Mode>(["basic", "trial", "promo"])("%s: 크레딧이 있어도 차감 RPC를 부르지 않는다", async (mode) => {
    scenario(mode);
    await grant(100);
    const target = app();
    const id = ((await recognize(target)).body as { problemId: string }).problemId;
    expect((await solve(target, id)).text).toContain("event: done");
    expect((await diagnose(target, id)).status).toBe(200);
    expect((await chat(target, id)).status).toBe(200);
    expect(credits.charges).toHaveLength(0);
    expect(credits.calls.hold ?? 0).toBe(0);
    expect(credits.calls.getAccountBalance ?? 0).toBe(0);
    expect(credits.balanceOf(userId)).toBe(100);
  });
});

describe("재열람은 차감하지 않는다(DC-2)", () => {
  it("원본 풀이 차감 뒤 재열람 → 다시 풀기·질문, 재열람의 재열람까지 추가 차감 0", async () => {
    scenario("expired");
    await grant(20);
    const target = app();
    const original = ((await recognize(target)).body as { problemId: string }).problemId;
    expect((await solve(target, original)).text).toContain("event: done");
    expect(credits.balanceOf(userId)).toBe(10);

    const detail = (problemId: string) => ({
      problemId,
      recognizedText: "2x + 1 = 5",
      recognizedLatex: "2x+1=5",
      createdAt: "2027-01-10T00:00:00.000Z",
      solution: null,
      chatMessages: [],
    });
    problemRepoMock.getProblemDetail.mockImplementation((_user: string, problemId: string) => Promise.resolve(detail(problemId)));

    const reopened = await request(target).post(`/api/problems/${original}/reopen`).set(AUTH);
    expect(reopened.status).toBe(200);
    const reopenedId = (reopened.body as { problemId: string }).problemId;
    expect(problemRepoMock.saveProblem).toHaveBeenLastCalledWith(expect.objectContaining({ problemId: reopenedId, sourceProblemId: original }));
    expect((await solve(target, reopenedId)).text).toContain("event: done");
    expect((await chat(target, reopenedId)).status).toBe(200);

    const again = await request(target).post(`/api/problems/${reopenedId}/reopen`).set(AUTH);
    const againId = (again.body as { problemId: string }).problemId;
    expect(problemRepoMock.saveProblem).toHaveBeenLastCalledWith(expect.objectContaining({ problemId: againId, sourceProblemId: original }));
    expect((await solve(target, againId)).text).toContain("event: done");

    expect(credits.charges).toHaveLength(1);
    expect(credits.balanceOf(userId)).toBe(10);
  });
});

describe("스위치 off = 기존 동작", () => {
  const EXPIRED_BODY = {
    error: {
      code: "subscription_required",
      message: "무료 체험이 종료되었어요. Basic으로 학습을 이어가세요.",
      details: { reason: "trial_ended" },
    },
  };

  it("만료 사용자는 잔액이 있어도 7개 AI 라우트 모두 기존 402, 잔액·차감 조회 없음", async () => {
    scenario("expired");
    await grant(100);
    credits.settings = { ...credits.settings, enabled: false };
    const target = app();
    const pid = "44444444-4444-4444-8444-444444444444";
    const responses = await Promise.all([
      recognize(target),
      workLines(target, pid),
      diagnose(target, pid),
      solve(target, pid),
      resume(target, pid),
      chat(target, pid),
      suggestions(target, pid),
    ]);
    for (const res of responses) {
      expect(res.status).toBe(402);
      expect(res.body).toEqual(EXPIRED_BODY);
    }
    expect(credits.calls.getAccountBalance ?? 0).toBe(0);
    expect(credits.calls.hold ?? 0).toBe(0);
  });

  it("체험 사용자는 차감 경로의 크레딧 호출이 0이고 재열람은 계보를 저장하지 않는다", async () => {
    scenario("trial");
    credits.settings = { ...credits.settings, enabled: false };
    const target = app();
    const id = ((await recognize(target)).body as { problemId: string }).problemId;
    expect((await solve(target, id)).text).toContain("event: done");
    problemRepoMock.getProblemDetail.mockResolvedValue({
      problemId: id,
      recognizedText: "x",
      recognizedLatex: "x",
      createdAt: "2027-01-10T00:00:00.000Z",
      solution: null,
      chatMessages: [],
    });
    const reopened = await request(target).post(`/api/problems/${id}/reopen`).set(AUTH);
    expect(reopened.status).toBe(200);
    const saved = problemRepoMock.saveProblem.mock.calls.at(-1) as unknown[] | undefined;
    expect(saved?.[0]).not.toHaveProperty("sourceProblemId");
    // 재열람이 스위치 값을 한 번 읽는 것 말고는 크레딧 저장소 호출이 없다.
    expect(credits.totalCalls()).toBe(credits.calls.getCreditSettings ?? 0);
    expect(credits.calls.getCreditSettings ?? 0).toBe(1);
  });
});

describe("GET /api/billing/credits", () => {
  it("잔액(유상·보너스)·충전권·설정", async () => {
    scenario("expired");
    await grant(300, 20);
    const res = await request(app()).get("/api/billing/credits").set(AUTH);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ enabled: true, balance: 320, paidBalance: 300, bonusBalance: 20, creditsPerProblem: 10, wonPerCredit: 100 });
    expect((res.body as { packs: unknown[] }).packs).toHaveLength(3);
  });

  it("credit 상태면 /status의 entitlement는 credit", async () => {
    scenario("expired");
    await grant(10);
    const res = await request(app()).get("/api/billing/status").set(AUTH);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ entitlement: "credit", canUseAi: true, notice: null });
    expect(res.body).not.toHaveProperty("expiredReason");
  });
});
