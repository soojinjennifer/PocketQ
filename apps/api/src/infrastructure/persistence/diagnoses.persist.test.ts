/**
 * 오답노트 진단 저장·재조회(PRD MYPAGE-7·8, `DIAGNOSIS_PERSIST_ENABLED` + 테이블 탐지).
 * 메모리 가짜 Supabase(테스트 전용, 실제 연결 없음).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SavedDiagnosis } from "shared-types";
import { problemHistoryDetailSchema, problemHistoryListResponseSchema } from "validation";
import { createFakeSupabase, tablesFor, type FakeCall, type FakeSupabase } from "../../test-support/fakeSupabase";
import { createProblemRepository, PERSIST_REDETECT_AFTER_MS, type ProblemRepositoryOptions } from "./problemRepository";

const USER = "user-1";
const PID = "cccccccc-cccc-4ccc-8ccc-ccccccccccc1";
const PID2 = "cccccccc-cccc-4ccc-8ccc-ccccccccccc2";

const DIAGNOSIS: SavedDiagnosis = {
  lines: [
    { lineNo: 1, latex: "x^2-5x+6=0" },
    { lineNo: 2, latex: "SECRET-풀이" },
  ],
  lastValidLine: 1,
  stallLine: 2,
  errorTypeLabel: "SECRET-유형",
  errorDetail: "SECRET-설명",
  relatedConcepts: ["인수분해"],
  reachedAnswerWithNotes: false,
  isLowConfidence: false,
};
const SUMMARY = { stallLine: 2, reachedAnswerWithNotes: false, isLowConfidence: false };
const SAVE = { problemId: PID, diagnosis: DIAGNOSIS, aiProvider: "openai" as const, aiModel: "gpt-test" };

function row(problemId: string, overrides: Record<string, unknown> = {}) {
  return {
    id: `d-${problemId}`,
    problem_id: problemId,
    work_lines: DIAGNOSIS.lines,
    last_valid_line: 1,
    stall_line: 2,
    error_type_label: DIAGNOSIS.errorTypeLabel,
    error_detail: DIAGNOSIS.errorDetail,
    related_concepts: DIAGNOSIS.relatedConcepts,
    reached_answer_with_notes: false,
    is_low_confidence: false,
    ai_provider: "openai",
    ai_model: "gpt-test",
    ...overrides,
  };
}

function fakeDb({
  table = true,
  problems = true,
  code = "PGRST205",
}: { table?: boolean; problems?: boolean; code?: "PGRST205" | "42P01" } = {}): FakeSupabase {
  const problem = (id: string, createdAt: string) => ({
    id,
    user_id: USER,
    grade: "M3",
    input_type: "photo",
    recognized_text: "방정식을 풀어라",
    recognized_latex: null,
    created_at: createdAt,
  });
  return createFakeSupabase({
    tables: tablesFor({ figureColumns: false, resumeTable: false, diagnosesTable: table }),
    missingTableCode: code,
    rows: { problems: problems ? [problem(PID, "2026-12-22T02:00:00.000Z"), problem(PID2, "2026-12-22T01:00:00.000Z")] : [] },
  });
}

function repo(fake: FakeSupabase, options: ProblemRepositoryOptions = {}) {
  return createProblemRepository(fake.client, {
    diagnosisPersistEnabled: true,
    now: () => Date.UTC(2026, 11, 22, 3, 0, 0),
    ...options,
  });
}

const isProbe = (call: FakeCall) => call.ops.some((op) => op.method === "limit");
const diagnosisCalls = (fake: FakeSupabase) => fake.calls.filter((call) => call.table === "diagnoses");
const logged = () =>
  vi
    .mocked(console.error)
    .mock.calls.flat()
    .map((arg) => (arg instanceof Error ? `${arg.message}${arg.stack ?? ""}` : JSON.stringify(arg)))
    .join("\n");

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("saveDiagnosis", () => {
  it("모든 값을 problem_id 기준으로 upsert하고 상세에서 같은 값을 돌려준다(풀이가 없어도)", async () => {
    const fake = fakeDb();
    const repository = repo(fake);
    await repository.saveDiagnosis(SAVE);
    const upsert = diagnosisCalls(fake).find((call) => call.ops[0]?.method === "upsert");
    const written: Record<string, unknown> = { ...row(PID), updated_at: "2026-12-22T03:00:00.000Z" };
    delete written["id"];
    expect(upsert?.ops[0]?.args).toEqual([written, { onConflict: "problem_id" }]);

    const detail = await repository.getProblemDetail(USER, PID);
    expect(detail?.solution).toBeNull();
    expect(detail?.diagnosis).toEqual(DIAGNOSIS);
    expect(problemHistoryDetailSchema.parse(detail).diagnosis).toEqual(DIAGNOSIS);
  });

  it("다시 진단하면 행 1개가 최신 값으로 교체된다(null로 바뀐 값 포함)", async () => {
    const fake = fakeDb();
    const repository = repo(fake);
    await repository.saveDiagnosis(SAVE);
    const latest: SavedDiagnosis = {
      ...DIAGNOSIS,
      lines: [{ lineNo: 1, latex: "x=2" }],
      stallLine: null,
      errorTypeLabel: null,
      errorDetail: null,
      relatedConcepts: [],
      reachedAnswerWithNotes: true,
    };
    await repository.saveDiagnosis({ ...SAVE, diagnosis: latest });
    expect(fake.rows("diagnoses")).toHaveLength(1);
    expect((await repository.getProblemDetail(USER, PID))?.diagnosis).toEqual(latest);
  });

  it.each([
    ["줄 0개", { lines: [] }],
    ["501자", { lines: [{ lineNo: 1, latex: `SECRET${"x".repeat(500)}` }] }],
    ["줄 번호 중복", { lines: [{ lineNo: 1, latex: "SECRET-a" }, { lineNo: 1, latex: "SECRET-b" }] }],
    ["막힌 줄 0", { stallLine: 0 }],
  ])("%s: 검사 실패면 쓰지 않고 로그에 풀이·진단 내용이 없다", async (_name, patch) => {
    const fake = fakeDb();
    await repo(fake).saveDiagnosis({ ...SAVE, diagnosis: { ...DIAGNOSIS, ...patch } });
    expect(fake.rows("diagnoses")).toHaveLength(0);
    expect(console.error).toHaveBeenCalled();
    expect(logged()).not.toContain("SECRET");
  });

  it("DB 오류·예외에도 reject하지 않고 로그에는 코드만 남긴다", async () => {
    const fake = fakeDb();
    const repository = repo(fake);
    await repository.saveDiagnosis(SAVE);
    fake.intercept(() => ({ data: null, error: { code: "23514", message: "Failing row contains (SECRET-풀이)" } }));
    await expect(repository.saveDiagnosis(SAVE)).resolves.toBeUndefined();
    expect(logged()).toContain("23514");
    fake.intercept(() => {
      throw new Error("SECRET-풀이");
    });
    await expect(repository.saveDiagnosis(SAVE)).resolves.toBeUndefined();
    expect(logged()).not.toContain("SECRET");
  });

  it("테이블이 없으면 쓰지 않고, 5분 뒤 재탐지해 적용 뒤에는 저장한다", async () => {
    const fake = fakeDb({ table: false });
    let clock = 0;
    const repository = repo(fake, { now: () => clock });
    await repository.saveDiagnosis(SAVE);
    await repository.saveDiagnosis(SAVE);
    expect(diagnosisCalls(fake)).toHaveLength(1);
    fake.setTables(tablesFor({ figureColumns: false, resumeTable: false, diagnosesTable: true }));
    clock = PERSIST_REDETECT_AFTER_MS;
    await repository.saveDiagnosis(SAVE);
    expect(fake.rows("diagnoses")).toHaveLength(1);
  });
});

describe("listProblems 진단 요약·wrongNoteAvailable", () => {
  it("off: 테이블과 행이 있어도 진단 쿼리 0, 새 키 0", async () => {
    const fake = fakeDb();
    fake.seed("diagnoses", [row(PID)]);
    const repository = createProblemRepository(fake.client);
    await repository.saveDiagnosis(SAVE);
    const list = await repository.listProblems(USER);
    const detail = await repository.getProblemDetail(USER, PID);
    expect(diagnosisCalls(fake)).toHaveLength(0);
    expect(Object.keys(list)).toEqual(["items"]);
    expect(list.items.some((item) => "diagnosis" in item)).toBe(false);
    expect(detail).not.toHaveProperty("diagnosis");
  });

  it("계정 목록만 켜면 그 계정만 목록·상세에 진단이 나오고, 다른 계정은 off와 같다(진단 쿼리 0)", async () => {
    const options = { diagnosisPersistEnabled: false, diagnosisPersistUserIds: [USER.toUpperCase()] };
    const mine = fakeDb();
    mine.seed("diagnoses", [row(PID)]);
    const list = await repo(mine, options).listProblems(USER);
    expect(list.wrongNoteAvailable).toBe(true);
    expect(list.items[0]?.diagnosis).toEqual(SUMMARY);
    expect(await repo(mine, options).getProblemDetail(USER, PID)).toHaveProperty("diagnosis");

    const others = fakeDb();
    others.seed("diagnoses", [row(PID)]);
    const repository = repo(others, { ...options, diagnosisPersistUserIds: ["someone-else"] });
    const otherList = await repository.listProblems(USER);
    expect(Object.keys(otherList)).toEqual(["items"]);
    expect(otherList.items.some((item) => "diagnosis" in item)).toBe(false);
    expect(await repository.getProblemDetail(USER, PID)).not.toHaveProperty("diagnosis");
    expect(diagnosisCalls(others)).toHaveLength(0);
  });

  it.each(["PGRST205", "42P01"] as const)("테이블 없음(%s): 목록은 그대로, 새 키 0", async (code) => {
    const list = await repo(fakeDb({ table: false, code })).listProblems(USER);
    expect(list.items).toHaveLength(2);
    expect(Object.keys(list)).toEqual(["items"]);
  });

  it.each([
    ["오류 응답", () => ({ data: null, error: { code: "57014", message: "SECRET" } })],
    [
      "예외",
      () => {
        throw new Error("SECRET");
      },
    ],
  ])("조회 실패(%s): 목록은 그대로, 진단 키와 wrongNoteAvailable 없음", async (_name, fail) => {
    const fake = fakeDb();
    fake.seed("diagnoses", [row(PID)]);
    fake.intercept((call) => (call.table === "diagnoses" && !isProbe(call) ? fail() : undefined));
    const list = await repo(fake).listProblems(USER);
    expect(list.items).toHaveLength(2);
    expect(list.items.some((item) => "diagnosis" in item)).toBe(false);
    expect(Object.keys(list)).toEqual(["items"]);
    expect(logged()).not.toContain("SECRET");
  });

  it("정상: 진단이 있는 항목에만 요약이 붙고 응답 스키마를 통과한다", async () => {
    const fake = fakeDb();
    fake.seed("diagnoses", [row(PID2)]);
    const list = await repo(fake).listProblems(USER);
    expect(list.wrongNoteAvailable).toBe(true);
    expect(list.items[0]).not.toHaveProperty("diagnosis");
    expect(list.items[1]?.diagnosis).toEqual(SUMMARY);
    expect(problemHistoryListResponseSchema.parse(list)).toEqual(list);
  });

  it("정상: 진단 0건·이력 0건이어도 wrongNoteAvailable이 true다", async () => {
    expect((await repo(fakeDb()).listProblems(USER)).wrongNoteAvailable).toBe(true);
    expect(await repo(fakeDb({ problems: false })).listProblems(USER)).toEqual({ items: [], wrongNoteAvailable: true });
  });

  it("손상 행: 그 항목의 diagnosis만 빠진다", async () => {
    const fake = fakeDb();
    fake.seed("diagnoses", [row(PID, { stall_line: 0 }), row(PID2)]);
    const list = await repo(fake).listProblems(USER);
    expect(list.wrongNoteAvailable).toBe(true);
    expect(list.items[0]).not.toHaveProperty("diagnosis");
    expect(list.items[1]?.diagnosis).toEqual(SUMMARY);
  });
});

describe("getProblemDetail 진단", () => {
  it("다른 사용자·없는 문제는 null이고 diagnoses를 읽지 않는다", async () => {
    const fake = fakeDb();
    fake.seed("diagnoses", [row(PID)]);
    const repository = repo(fake);
    expect(await repository.getProblemDetail("user-2", PID)).toBeNull();
    expect(await repository.getProblemDetail(USER, "cccccccc-cccc-4ccc-8ccc-ccccccccccc9")).toBeNull();
    expect(diagnosisCalls(fake)).toHaveLength(0);
  });

  it.each([
    ["work_lines 객체", { work_lines: { a: 1 } }],
    ["last_valid_line null", { last_valid_line: null }],
    ["related_concepts 숫자 배열", { related_concepts: [1] }],
    ["is_low_confidence 문자열", { is_low_confidence: "false" }],
  ])("손상 행(%s): 상세는 성공하고 diagnosis 키만 없다", async (_name, tampered) => {
    const fake = fakeDb();
    fake.seed("diagnoses", [row(PID, tampered)]);
    const detail = await repo(fake).getProblemDetail(USER, PID);
    expect(detail?.problemId).toBe(PID);
    expect(detail).not.toHaveProperty("diagnosis");
  });

  it("행 없음·조회 오류·예외: 상세는 성공하고 diagnosis 키만 없다", async () => {
    const fake = fakeDb();
    const repository = repo(fake);
    expect(await repository.getProblemDetail(USER, PID)).not.toHaveProperty("diagnosis");
    fake.seed("diagnoses", [row(PID)]);
    fake.intercept((call) => (call.table === "diagnoses" ? { data: null, error: { code: "57014", message: "SECRET" } } : undefined));
    expect(await repository.getProblemDetail(USER, PID)).not.toHaveProperty("diagnosis");
    fake.intercept((call) => {
      if (call.table === "diagnoses") throw new Error("SECRET");
      return undefined;
    });
    const detail = await repository.getProblemDetail(USER, PID);
    expect(detail?.problemId).toBe(PID);
    expect(detail).not.toHaveProperty("diagnosis");
    expect(logged()).not.toContain("SECRET");
  });
});
