/**
 * 진단 라우터의 진단 저장(PRD MYPAGE-8). 실제 Express + supertest + 메모리 가짜 Supabase(테스트 전용, 실제 연결 없음).
 * 순서 `res.json` → `ticket.commit()` → 저장, 저장 실패·예외·지연이 응답·크레딧 확정에 영향이 없음을 확인한다.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import express, { type Express } from "express";
import request from "supertest";
import { createFakeSupabase, tablesFor, type FakeSupabase } from "../../test-support/fakeSupabase";
import type { DiagnosisRouteOptions } from "./diagnosis.router";

const getUserMock = vi.fn();
const holder: { fake: FakeSupabase | null } = { fake: null };
vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({
    auth: { getUser: getUserMock },
    from: (table: string) => {
      if (!holder.fake) throw new Error("fake supabase not set");
      return holder.fake.client.from(table);
    },
  })),
}));

const { createDiagnosisRouter } = await import("./diagnosis.router");
const { createProblemsRouter } = await import("../problems/problems.router");
const { creditCharging } = await import("../billing/credits/creditCharging");
const { errorHandler } = await import("../../middleware/error-handler");
const { FakeLLMAdapter } = await import("../../infrastructure/ai/fake-adapter");
const { inMemoryProblemStore } = await import("../../infrastructure/store/inMemoryProblemStore");
const { problemRepository, createProblemRepository } = await import("../../infrastructure/persistence/problemRepository");
const { env } = await import("../../config/env");

const AUTH = { Authorization: "Bearer valid-token" };
const PID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1";
const LINES = [
  { lineNo: 1, latex: "SECRET-1" },
  { lineNo: 2, latex: "SECRET-2" },
];

let fakeDb: FakeSupabase;
let log: string[];
const commit = vi.fn();
const release = vi.fn();

function app(options?: DiagnosisRouteOptions, adapter = new FakeLLMAdapter()): Express {
  const cas = {
    verifyWorkLines: vi.fn(() => Promise.resolve([])),
    verifyFinalAnswer: vi.fn(() => Promise.resolve({ verified: true })),
  };
  const instance = express();
  instance.use(express.json());
  instance.use((_req, res, next) => {
    const json = res.json.bind(res);
    res.json = (body: unknown) => {
      log.push("json");
      return json(body);
    };
    next();
  });
  instance.use("/api", createDiagnosisRouter(adapter, cas, options));
  instance.use("/api", createProblemsRouter());
  instance.use(errorHandler);
  return instance;
}

const ON = { diagnosisPersistEnabled: true };
const diagnose = (target: Express, workLines = LINES) =>
  request(target).post(`/api/problems/${PID}/diagnose`).set(AUTH).send({ workLines });
const logged = () =>
  vi
    .mocked(console.error)
    .mock.calls.flat()
    .map((arg) => (arg instanceof Error ? `${arg.message}${arg.stack ?? ""}` : JSON.stringify(arg)))
    .join("\n");

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  getUserMock.mockReset();
  getUserMock.mockResolvedValue({ data: { user: { id: "user-1", user_metadata: { grade: "M2" } } }, error: null });

  log = [];
  commit.mockReset().mockImplementation(() => {
    log.push("commit");
    return Promise.resolve();
  });
  release.mockReset().mockResolvedValue(undefined);
  vi.spyOn(creditCharging, "begin").mockResolvedValue({ ok: true, ticket: { active: true, commit, release } });

  fakeDb = createFakeSupabase({
    tables: tablesFor({ figureColumns: false, resumeTable: false, diagnosesTable: true }),
    rows: {
      problems: [
        {
          id: PID,
          user_id: "user-1",
          grade: "M2",
          input_type: "photo",
          recognized_text: "2x=4",
          recognized_latex: null,
          created_at: "2026-12-22T00:00:00.000Z",
        },
      ],
    },
  });
  holder.fake = fakeDb;
  // 기본 저장소는 탐지 결과를 기억하므로 테스트마다 새 저장소로 위임한다.
  const repository = createProblemRepository(fakeDb.client, { diagnosisPersistEnabled: true });
  vi.spyOn(problemRepository, "saveDiagnosis").mockImplementation(async (input) => {
    log.push("save");
    await repository.saveDiagnosis(input);
  });
  vi.spyOn(problemRepository, "listProblems").mockImplementation((userId) => repository.listProblems(userId));
  vi.spyOn(problemRepository, "getProblemDetail").mockImplementation((userId, id) => repository.getProblemDetail(userId, id));

  inMemoryProblemStore.clear();
  inMemoryProblemStore.set({
    problemId: PID,
    userId: "user-1",
    grade: "M2",
    problem: { recognizedText: "2x=4", recognizedLatex: null },
    createdAt: "2026-12-22T00:00:00.000Z",
    workLines: [{ lineNo: 1, latex: "인식 원본", isLowConfidence: true }],
  });
});

describe("진단 저장", () => {
  it("응답 → 확정 → 저장 순서로, 진단에 쓴 줄과 응답 값을 저장하고 목록·상세에서 돌려준다", async () => {
    const target = app(ON);
    const res = await diagnose(target, [...LINES].reverse());
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(fakeDb.rows("diagnoses")).toHaveLength(1));
    expect(log).toEqual(["json", "commit", "save"]);
    expect(fakeDb.rows("diagnoses")[0]).toMatchObject({
      problem_id: PID,
      work_lines: LINES,
      ai_provider: env.aiProvider ?? "openai",
      ai_model: env.aiModel,
    });

    const body = res.body as Record<string, unknown>;
    const detail = await request(target).get(`/api/problems/${PID}`).set(AUTH);
    expect(detail.body.solution).toBeNull();
    expect(detail.body.diagnosis).toEqual({
      lines: LINES,
      lastValidLine: body["lastValidLine"],
      stallLine: body["stallLine"],
      errorTypeLabel: body["errorTypeLabel"],
      errorDetail: body["errorDetail"],
      relatedConcepts: body["relatedConcepts"],
      reachedAnswerWithNotes: body["reachedAnswerWithNotes"],
      isLowConfidence: body["isLowConfidence"],
    });
    const list = await request(target).get("/api/problems").set(AUTH);
    expect(list.body.wrongNoteAvailable).toBe(true);
    expect(list.body.items[0].diagnosis).toEqual({
      stallLine: body["stallLine"],
      reachedAnswerWithNotes: body["reachedAnswerWithNotes"],
      isLowConfidence: body["isLowConfidence"],
    });

    getUserMock.mockResolvedValue({ data: { user: { id: "user-2", user_metadata: { grade: "M2" } } }, error: null });
    const other = await request(target).get(`/api/problems/${PID}`).set(AUTH);
    expect(other.status).toBe(404);
    expect(other.text).not.toContain("SECRET");
  });

  it("재진단하면 1행만 남고 최신 줄로 바뀐다", async () => {
    const target = app(ON);
    await diagnose(target);
    await vi.waitFor(() => expect(fakeDb.rows("diagnoses")).toHaveLength(1));
    const edited = [{ lineNo: 1, latex: "x=2" }];
    await diagnose(target, edited);
    await vi.waitFor(() => expect(fakeDb.rows("diagnoses")[0]?.["work_lines"]).toEqual(edited));
    expect(fakeDb.rows("diagnoses")).toHaveLength(1);
  });

  it("계정 목록만 켜면 그 계정의 진단만 저장하고 응답은 같다", async () => {
    const other = await diagnose(app({ diagnosisPersistEnabled: false, diagnosisPersistUserIds: ["user-2"] }));
    expect(other.status).toBe(200);
    expect(log).toEqual(["json", "commit"]);
    expect(fakeDb.rows("diagnoses")).toHaveLength(0);

    const mine = await diagnose(app({ diagnosisPersistEnabled: false, diagnosisPersistUserIds: ["user-1"] }));
    await vi.waitFor(() => expect(fakeDb.rows("diagnoses")).toHaveLength(1));
    expect(mine.text).toBe(other.text);
  });

  it("기본값(off)이면 저장소 호출 0, 응답은 on과 같은 바이트", async () => {
    const off = await diagnose(app());
    expect(off.status).toBe(200);
    expect(log).toEqual(["json", "commit"]);
    expect(fakeDb.calls.filter((call) => call.table === "diagnoses")).toHaveLength(0);
    const on = await diagnose(app(ON));
    expect(on.text).toBe(off.text);
  });
});

describe("저장 실패는 응답·크레딧에 영향이 없다", () => {
  it("DB 오류: 200, commit 1회, release 0, 로그에 풀이 내용 없음", async () => {
    fakeDb.intercept((call) =>
      call.ops[0]?.method === "upsert" ? { data: null, error: { code: "23503", message: "Failing row contains (SECRET-1)" } } : undefined,
    );
    const res = await diagnose(app(ON));
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(logged()).toContain("23503"));
    expect(commit).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();
    expect(logged()).not.toContain("SECRET");
  });

  it("저장소가 던져도 오류 처리기로 새지 않는다", async () => {
    vi.mocked(problemRepository.saveDiagnosis).mockRejectedValue(new Error("SECRET-1"));
    const target = app(ON);
    const res = await diagnose(target);
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(logged()).toContain("진단 저장 실패"));
    expect(commit).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();
    // 오류 처리기가 돌면 두 번째 json이 남는다.
    expect(log).toEqual(["json", "commit"]);
    expect(logged()).not.toContain("SECRET");
  });

  it("저장이 끝나지 않아도 응답과 commit은 끝난다", async () => {
    let finish: () => void = () => undefined;
    vi.mocked(problemRepository.saveDiagnosis).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const res = await diagnose(app(ON));
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(problemRepository.saveDiagnosis).toHaveBeenCalledTimes(1));
    expect(commit).toHaveBeenCalledTimes(1);
    finish();
  });

  it("진단이 실패하면 저장 0, 예약은 반환된다", async () => {
    const adapter = new FakeLLMAdapter();
    vi.spyOn(adapter, "diagnose").mockRejectedValue(new Error("provider down"));
    const res = await diagnose(app(ON, adapter));
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(problemRepository.saveDiagnosis).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledWith("error");
  });
});
