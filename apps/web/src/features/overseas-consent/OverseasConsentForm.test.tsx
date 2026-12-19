import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../shared/api/consents", () => ({
  recordConsents: vi.fn(),
}));

const { recordConsents } = await import("../../shared/api/consents");
const { OverseasConsentForm } = await import("./OverseasConsentForm");

function renderForm() {
  return render(
    <MemoryRouter initialEntries={["/consent/overseas"]}>
      <Routes>
        <Route path="/consent/overseas" element={<OverseasConsentForm />} />
        <Route path="/mypage" element={<p>마이페이지 화면</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

const STORAGE = /계정·학습 기록 저장과 서버 운영/;
const AI = /AI 풀이 요청 처리/;

describe("OverseasConsentForm", () => {
  beforeEach(() => {
    vi.mocked(recordConsents).mockReset();
    vi.mocked(recordConsents).mockResolvedValue({ recorded: 1, duplicate: false });
  });

  it("국외 이전 표와 두 동의 행(미리 체크 없음, 거부 효과 설명)을 보여 준다", () => {
    renderForm();
    const table = screen.getByRole("table", { name: "개인정보 국외 이전 내용" });
    expect(table).toHaveTextContent("Supabase, Inc.");
    expect(table).toHaveTextContent("Render Services, Inc.");
    expect(table).toHaveTextContent("OpenAI, L.L.C.");
    const storage = screen.getByRole("checkbox", { name: STORAGE });
    const ai = screen.getByRole("checkbox", { name: AI });
    expect(storage).not.toBeChecked();
    expect(ai).not.toBeChecked();
    expect(storage).toHaveAccessibleDescription(/동의하지 않으면 계정을 만들거나 학습 기능을 이용할 수 없어요/);
    expect(ai).toHaveAccessibleDescription(/동의하지 않으면 문제 인식과 AI 풀이·진단·질문 기능을 이용할 수 없어요/);
    expect(screen.queryByText("(필수)")).toBeNull();
    expect(screen.getByText(/안내 메일을 열거나 링크를 누른 것만으로는 동의가 아니에요/)).toBeInTheDocument();
  });

  it("아무것도 고르지 않으면 저장 버튼이 비활성이고 기록하지 않는다", () => {
    renderForm();
    const submit = screen.getByRole("button", { name: "동의하고 저장" });
    expect(submit).toBeDisabled();
    fireEvent.click(submit);
    expect(recordConsents).not.toHaveBeenCalled();
  });

  it("고른 묶음만 agree로 저장하고 결과를 보여 준다", async () => {
    renderForm();
    fireEvent.click(screen.getByRole("checkbox", { name: AI }));
    fireEvent.click(screen.getByRole("button", { name: "동의하고 저장" }));
    await screen.findByRole("heading", { name: "동의 내용을 저장했어요" });
    expect(recordConsents).toHaveBeenCalledTimes(1);
    const [key, events] = vi.mocked(recordConsents).mock.calls[0] ?? [];
    expect(key).toMatch(/^overseas-/);
    expect(events).toEqual([
      { consentType: "overseas_transfer", documentVersion: "overseas-transfer-2026-12", action: "agree", scope: { bundle: "ai_processing" } },
    ]);
  });

  it("저장 뒤 초점은 결과 제목(h2, tabIndex=-1)으로 옮기고, 결과 카드에는 aria-live를 두지 않는다", async () => {
    renderForm();
    fireEvent.click(screen.getByRole("checkbox", { name: STORAGE }));
    const submit = screen.getByRole("button", { name: "동의하고 저장" });
    submit.focus();
    fireEvent.click(submit);
    const heading = await screen.findByRole("heading", { level: 2, name: "동의 내용을 저장했어요" });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(heading).toHaveAttribute("tabindex", "-1");
    const card = heading.closest("section");
    expect(card).not.toBeNull();
    expect(card).not.toHaveAttribute("aria-live");
    expect(card).toHaveAccessibleName("동의 내용을 저장했어요");
  });

  it("국외 이전 표의 가로 스크롤 영역은 키보드로 닿는 이름 있는 region", () => {
    renderForm();
    const region = screen.getByRole("region", { name: "개인정보 국외 이전 내용" });
    expect(region).toHaveAttribute("tabindex", "0");
    expect(region).toHaveClass("overflow-x-auto");
    expect(region).toContainElement(screen.getByRole("table", { name: "개인정보 국외 이전 내용" }));
  });

  it("실패하면 오류를 보여 주고, 같은 선택으로 다시 저장하면 같은 멱등 키를 쓴다", async () => {
    vi.mocked(recordConsents).mockRejectedValueOnce(new Error("network"));
    renderForm();
    fireEvent.click(screen.getByRole("checkbox", { name: STORAGE }));
    fireEvent.click(screen.getByRole("checkbox", { name: AI }));
    fireEvent.click(screen.getByRole("button", { name: "동의하고 저장" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("동의 내용을 저장하지 못했어요");
    fireEvent.click(screen.getByRole("button", { name: "동의하고 저장" }));
    await screen.findByRole("heading", { name: "동의 내용을 저장했어요" });
    const calls = vi.mocked(recordConsents).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0]?.[0]).toBe(calls[1]?.[0]);
    expect(calls[1]?.[1].map((event) => event.scope?.bundle)).toEqual(["storage", "ai_processing"]);
  });

  it("'나중에'는 기록 없이 마이페이지로 간다", async () => {
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "나중에" }));
    await waitFor(() => expect(screen.getByText("마이페이지 화면")).toBeInTheDocument());
    expect(recordConsents).not.toHaveBeenCalled();
  });
});
