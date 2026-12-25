/** 오답노트(PRD MYPAGE-7~9) 화면 통합 테스트 — 토글·필터·삭제 안전·빈 상태·상세 진단·다시 풀기. */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProblemHistoryDetailDto, ProblemHistoryListItemDto } from "validation";
import { AuthContext, type AuthContextValue } from "../../features/auth/AuthContext";
import { createFakeSession } from "../../test/supabaseTestUtils";

vi.mock("../../shared/lib/supabase/client", () => ({ supabase: { auth: { signOut: vi.fn() } } }));
vi.mock("../../shared/api/problemHistory", () => ({
  listProblemHistory: vi.fn(),
  getProblemHistoryDetail: vi.fn(),
  bulkDeleteProblemHistory: vi.fn(),
}));

const { bulkDeleteProblemHistory, getProblemHistoryDetail, listProblemHistory } = await import(
  "../../shared/api/problemHistory"
);
const { MyPage } = await import("./MyPage");

const AT = "2026-12-22T01:00:00.000Z";
const STALLED = { stallLine: 2, reachedAnswerWithNotes: false, isLowConfidence: false };
const A: ProblemHistoryListItemDto = { problemId: "a", recognizedText: "문제A", conceptTags: ["함수"], createdAt: AT, diagnosis: STALLED };
const B: ProblemHistoryListItemDto = { problemId: "b", recognizedText: "문제B", conceptTags: ["함수"], createdAt: AT };
const C: ProblemHistoryListItemDto = { problemId: "c", recognizedText: "문제C", conceptTags: [], createdAt: AT, diagnosis: { ...STALLED, stallLine: null } };
const D: ProblemHistoryListItemDto = { problemId: "d", recognizedText: "문제D", conceptTags: ["수열"], createdAt: AT };
const ITEMS = [A, B, C, D];

const DIAGNOSIS = {
  lines: [
    { lineNo: 1, latex: "x + 1 = 3" },
    { lineNo: 2, latex: "x = 4" },
  ],
  lastValidLine: 1,
  stallLine: 2,
  errorTypeLabel: "부호 오류",
  errorDetail: "이항할 때 부호를 바꿔요.",
  relatedConcepts: ["일차방정식"],
  reachedAnswerWithNotes: false,
  isLowConfidence: false,
};
const WORK = { lines: DIAGNOSIS.lines, lastValidLine: 1, stallLine: 2 };
const RESUME = { mode: "own" as const, methodName: "2번째 줄부터 이어가기", solutionMd: "이어서", answerMd: "2", verified: true };
const SOLUTION = {
  conceptMd: null,
  solutionMd: "저장된 AI 풀이",
  answerMd: "42",
  conceptTags: ["함수"],
  aiProvider: "openai" as const,
  aiModel: "m",
};

function detail(overrides: Partial<ProblemHistoryDetailDto>): ProblemHistoryDetailDto {
  return { problemId: "a", recognizedText: "문제A", recognizedLatex: null, createdAt: AT, solution: null, chatMessages: [], ...overrides };
}

function StateProbe() {
  const location = useLocation();
  return <div data-testid="destination">{JSON.stringify({ pathname: location.pathname, state: location.state as unknown })}</div>;
}

function renderMyPage() {
  const authValue: AuthContextValue = {
    status: "authenticated",
    user: createFakeSession({ user_metadata: { nickname: "지민", grade: "H1" } }).user,
    holdPublicRedirect: false,
    setHoldPublicRedirect: () => undefined,
    isPasswordRecovery: false,
    setIsPasswordRecovery: () => undefined,
  };
  return render(
    <MemoryRouter initialEntries={["/mypage"]}>
      <AuthContext.Provider value={authValue}>
        <Routes>
          <Route path="/mypage" element={<MyPage />} />
          <Route path="/solve/*" element={<StateProbe />} />
        </Routes>
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const check = (text: string) => fireEvent.click(screen.getByRole("checkbox", { name: `${text} 선택` }));
const visible = () => screen.queryAllByRole("checkbox").map((box) => box.getAttribute("aria-label")?.replace(" 선택", ""));

async function renderLoaded(items = ITEMS) {
  vi.mocked(listProblemHistory).mockResolvedValue({ items, wrongNoteAvailable: true });
  const view = renderMyPage();
  await screen.findByRole("button", { name: "오답노트" });
  return view;
}

async function openDetail(overrides: Partial<ProblemHistoryDetailDto>, items = ITEMS) {
  vi.mocked(getProblemHistoryDetail).mockResolvedValue(detail(overrides));
  await renderLoaded(items);
  fireEvent.click(screen.getByRole("button", { name: /^문제A/ }));
  const dialog = await screen.findByRole("dialog");
  await waitFor(() => expect(dialog.textContent).not.toContain("풀이를 불러오는 중"));
  return dialog;
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("오답노트 토글", () => {
  it("wrongNoteAvailable이 없으면 버튼·상태 알림이 없다", async () => {
    vi.mocked(listProblemHistory).mockResolvedValue({ items: ITEMS });
    renderMyPage();
    await screen.findByRole("button", { name: "풀이 내역 지우기" });
    expect(screen.queryByRole("button", { name: "오답노트" })).not.toBeInTheDocument();
    expect(screen.queryByText("막힌 지점 있음")).not.toBeInTheDocument();
  });

  it("전체 이력이 0건이면 버튼이 없고 기존 빈 상태가 나온다", async () => {
    vi.mocked(listProblemHistory).mockResolvedValue({ items: [], wrongNoteAvailable: true });
    renderMyPage();
    expect(await screen.findByText("아직 풀이한 문제가 없어요")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "오답노트" })).not.toBeInTheDocument();
  });

  it("삭제 버튼 왼쪽에 있고, 켜면 진단받은 문제와 배지만 보이고 끄면 돌아온다", async () => {
    await renderLoaded();
    const toggle = button("오답노트");
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(toggle.compareDocumentPosition(button("풀이 내역 지우기")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText("막힌 지점 있음")).not.toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(visible()).toEqual(["문제A", "문제C"]);
    expect(screen.getByText("막힌 지점 있음")).toBeInTheDocument();
    expect(screen.getByText("막힌 줄 없음")).toBeInTheDocument();
    expect(screen.getByText("오답노트 2문제")).toHaveAttribute("role", "status");

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(visible()).toEqual(["문제A", "문제B", "문제C", "문제D"]);
    expect(screen.queryByText("막힌 지점 있음")).not.toBeInTheDocument();
  });

  it("개념 필터와 함께 적용되고, 카테고리는 전체 이력 기준이며, 토글하면 '전체'로 돌아간다", async () => {
    await renderLoaded();
    click("함수");
    expect(visible()).toEqual(["문제A", "문제B"]);
    click("오답노트");
    expect(button("전체")).toHaveAttribute("aria-pressed", "true");
    expect(button("수열")).toBeInTheDocument();
    click("함수");
    expect(visible()).toEqual(["문제A"]);
    click("오답노트");
    expect(button("전체")).toHaveAttribute("aria-pressed", "true");
    expect(visible()).toHaveLength(4);
  });

  it("삭제 뒤 새로고침에서 사용 불가가 되면 전체 이력으로 돌아온다", async () => {
    await renderLoaded();
    click("오답노트");
    check("문제A");
    click("풀이 내역 지우기");
    vi.mocked(listProblemHistory).mockResolvedValue({ items: [B, C, D] });
    vi.mocked(bulkDeleteProblemHistory).mockResolvedValue({ deletedProblemIds: ["a"] });
    click("삭제");
    await waitFor(() => expect(visible()).toEqual(["문제B", "문제C", "문제D"]));
    expect(screen.queryByRole("button", { name: "오답노트" })).not.toBeInTheDocument();
    expect(screen.queryByText("막힌 줄 없음")).not.toBeInTheDocument();
  });
});

describe("숨은 항목 삭제 방지", () => {
  async function deleteAndGetIds() {
    vi.mocked(bulkDeleteProblemHistory).mockResolvedValue({ deletedProblemIds: [] });
    click("풀이 내역 지우기");
    click("삭제");
    await waitFor(() => expect(bulkDeleteProblemHistory).toHaveBeenCalledTimes(1));
    return vi.mocked(bulkDeleteProblemHistory).mock.calls[0]?.[0];
  }

  it.each([
    ["켤 때", false],
    ["끌 때", true],
  ])("토글을 %s 선택이 비워지고 새로 고른 항목만 삭제된다", async (_name, startOn) => {
    await renderLoaded();
    if (startOn) click("오답노트");
    check("문제A");
    if (!startOn) check("문제B");
    click("오답노트");
    expect(button("풀이 내역 지우기")).toBeDisabled();
    check("문제C");
    expect(await deleteAndGetIds()).toEqual(["c"]);
  });

  it("카테고리에서 고른 뒤 토글·카테고리를 바꿔도 이전 선택은 삭제되지 않는다", async () => {
    await renderLoaded();
    click("함수");
    check("문제B");
    click("오답노트");
    check("문제C");
    click("함수");
    expect(button("풀이 내역 지우기")).toBeDisabled();
    check("문제A");
    expect(await deleteAndGetIds()).toEqual(["a"]);
  });
});

describe("고른 개념이 사라졌을 때", () => {
  it.each([true, false])("그 개념의 마지막 문제를 지우면 '전체'로 돌아간다(오답노트 켬: %s)", async (on) => {
    await renderLoaded([A, C]);
    if (on) click("오답노트");
    click("함수");
    check("문제A");
    click("풀이 내역 지우기");
    vi.mocked(bulkDeleteProblemHistory).mockResolvedValue({ deletedProblemIds: ["a"] });
    vi.mocked(listProblemHistory).mockResolvedValue({ items: [C], wrongNoteAvailable: true });
    click("삭제");
    await waitFor(() => expect(visible()).toEqual(["문제C"]));
    expect(button("오답노트")).toHaveAttribute("aria-pressed", String(on));
  });
});

describe("빈 상태", () => {
  it("모인 문제가 하나도 없으면 오답노트 안내와 CTA가 나온다", async () => {
    await renderLoaded([B, D]);
    click("오답노트");
    expect(screen.getByText("아직 오답노트에 모인 문제가 없어요")).toBeInTheDocument();
    expect(screen.getByText("이 기능이 열린 뒤 '봐 주세요'로 진단받은 문제부터 여기에 모여요")).toHaveClass("text-label-primary");
    expect(screen.queryByText("이 개념으로 진단받은 문제가 없어요")).not.toBeInTheDocument();
    click("문제 풀러 가기");
    expect(screen.getByTestId("destination")).toHaveTextContent("/solve/pencilcanvas");
  });

  it("고른 개념에만 없으면 한 줄 안내가 나온다", async () => {
    await renderLoaded();
    click("오답노트");
    click("수열");
    expect(screen.getByText("이 개념으로 진단받은 문제가 없어요")).toHaveClass("text-label-primary");
    expect(screen.queryByText("아직 오답노트에 모인 문제가 없어요")).not.toBeInTheDocument();
  });
});

describe("상세의 저장된 진단(MYPAGE-8)", () => {
  it("진단만 있으면 풀이 줄과 진단을 보이고, 빈 풀이·답 카드와 '저장된 풀이가 없는' 안내는 없다", async () => {
    const dialog = await openDetail({ diagnosis: DIAGNOSIS });
    expect(within(dialog).getByText("내가 쓴 풀이")).toBeInTheDocument();
    expect(within(dialog).getByText("막힌 지점")).toBeInTheDocument();
    expect(within(dialog).getByText("1번째 줄까지 정확합니다. 2번째 줄에서 막혔어요.")).toBeInTheDocument();
    expect(within(dialog).getByText("부호 오류")).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "수정" })).not.toBeInTheDocument();
    for (const text of ["저장된 풀이가 없는 문제예요", "단계별 풀이", "관련 개념", "최종 답"]) {
      expect(dialog.textContent).not.toContain(text);
    }
  });

  it("순서는 문제 → 풀이 줄 → 진단 → AI 풀이 → 이어풀기 → 대화이고, 같은 풀이 줄은 한 번만 나온다", async () => {
    const dialog = await openDetail({
      diagnosis: DIAGNOSIS,
      solution: SOLUTION,
      resumeSolution: { ...RESUME, workContext: WORK },
      chatMessages: [{ role: "user", content: "대화 질문", createdAt: AT }],
    });
    const text = dialog.textContent ?? "";
    const order = ["문제A", "내가 쓴 풀이", "진단 결과", "저장된 AI 풀이", "이어풀기 결과", "대화 질문"].map((part) => text.indexOf(part));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(within(dialog).getAllByText("막힌 지점")).toHaveLength(1);
    expect(text).not.toContain("이어풀기 당시 풀이");
  });

  it("이어풀기 때 풀이가 진단과 다르면 머리말로 구분해 둘 다 보인다", async () => {
    const dialog = await openDetail({
      diagnosis: DIAGNOSIS,
      resumeSolution: { ...RESUME, workContext: { ...WORK, lastValidLine: 0, stallLine: 1 } },
    });
    expect(within(dialog).getByText("내가 쓴 풀이")).toBeInTheDocument();
    expect(within(dialog).getByText("이어풀기 당시 풀이")).toBeInTheDocument();
  });

  it("이어풀기에 저장된 줄이 없어도 진단의 풀이 줄이 있으면 '저장되지 않아' 안내를 띄우지 않는다", async () => {
    const dialog = await openDetail({ diagnosis: DIAGNOSIS, resumeSolution: RESUME });
    expect(dialog.textContent).not.toContain("저장되지 않아");
  });
});

describe("다시 풀기(MYPAGE-9)", () => {
  it.each([
    ["진단 있음", { diagnosis: DIAGNOSIS, solution: SOLUTION }, "/solve/pencilcanvas", { resumeToWorkProblemId: "a" }],
    ["진단 없음", { solution: SOLUTION }, "/solve/landscape", { resumeProblemId: "a" }],
  ])("%s", async (_name, overrides, pathname, state) => {
    const dialog = await openDetail(overrides, "diagnosis" in overrides ? ITEMS : [{ ...A, diagnosis: undefined }]);
    fireEvent.click(within(dialog).getByRole("button", { name: "다시 풀기" }));
    expect(JSON.parse(screen.getByTestId("destination").textContent ?? "")).toEqual({ pathname, state });
  });
});

describe("목록에는 진단이 있는데 상세에서 못 읽었을 때", () => {
  it.each([
    ["AI 풀이 있음", { solution: SOLUTION }],
    ["AI 풀이 없음", {}],
  ])("%s: 안내·다시 시도를 보이고, 다시 풀기는 AI 풀이가 아니라 내 풀이 입력으로 간다", async (_name, overrides) => {
    const dialog = await openDetail(overrides);
    expect(within(dialog).getByRole("alert")).toHaveTextContent("진단 기록을 불러오지 못했어요");
    expect(within(dialog).queryByText("저장된 풀이가 없는 문제예요")).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "다시 시도" }));
    await waitFor(() => expect(getProblemHistoryDetail).toHaveBeenCalledTimes(2));
    fireEvent.click(await within(dialog).findByRole("button", { name: "다시 풀기" }));
    expect(JSON.parse(screen.getByTestId("destination").textContent)).toEqual({
      pathname: "/solve/pencilcanvas",
      state: { resumeToWorkProblemId: "a" },
    });
  });
});

describe("삭제 확인 창", () => {
  it.each([
    [true, "오답노트에서 삭제하면\n풀이 내역에서도 함께 삭제돼요.\n삭제한 기록은 되돌릴 수 없어요."],
    [false, "선택한 풀이 기록을 삭제하면 되돌릴 수 없어요."],
  ])("오답노트=%s: 설명, 취소 초점, 배경 inert, 닫은 뒤 포커스 복귀", async (on, description) => {
    const { container } = await renderLoaded();
    if (on) click("오답노트");
    check("문제A");
    click("풀이 내역 지우기");

    const dialog = screen.getByRole("alertdialog", { name: "풀이 기록을 삭제할까요?" });
    expect(dialog).toHaveAccessibleDescription(description);
    expect(button("취소")).toHaveFocus();
    expect(container.querySelector("main")).toHaveAttribute("inert");
    expect(container.querySelector("header")).toHaveAttribute("inert");
    expect(dialog.closest("[inert]")).toBeNull();

    click("취소");
    expect(container.querySelector("main")).not.toHaveAttribute("inert");
    expect(button("풀이 내역 지우기")).toHaveFocus();
  });

  it("삭제 오류 창이 열린 동안에도 배경이 inert이고 오류 창은 그 밖에 있다", async () => {
    const { container } = await renderLoaded();
    check("문제A");
    click("풀이 내역 지우기");
    vi.mocked(bulkDeleteProblemHistory).mockRejectedValue(new Error("x"));
    click("삭제");
    const dialog = await screen.findByRole("alertdialog", { name: "풀이 기록을 삭제하지 못했습니다" });
    expect(container.querySelector("main")).toHaveAttribute("inert");
    expect(dialog.closest("[inert]")).toBeNull();
    click("확인");
    expect(container.querySelector("main")).not.toHaveAttribute("inert");
  });
});
