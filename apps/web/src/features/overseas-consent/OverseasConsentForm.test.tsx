import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../shared/api/consents", () => ({
  recordConsents: vi.fn(),
  fetchMyConsents: vi.fn(),
}));
vi.mock("../../shared/lib/supabase/client", () => ({
  supabase: { auth: { getSession: vi.fn(() => Promise.resolve({ data: { session: null }, error: null })) } },
}));

const { recordConsents, fetchMyConsents } = await import("../../shared/api/consents");
const { OverseasConsentForm } = await import("./OverseasConsentForm");

const MYPAGE_RETURN = { to: "/mypage", label: "마이페이지" };

/** 동의 상태를 읽고(Spinner가 사라지고) 고를 수 있을 때까지 기다린다. */
async function renderForm(returnTo = MYPAGE_RETURN) {
  const view = render(
    <MemoryRouter initialEntries={["/consent/overseas"]}>
      <Routes>
        <Route path="/consent/overseas" element={<OverseasConsentForm returnTo={returnTo} />} />
        <Route path="/mypage" element={<p>마이페이지 화면</p>} />
        <Route path="/settings/overseas-consent" element={<p>관리 화면</p>} />
      </Routes>
    </MemoryRouter>,
  );
  await waitFor(() => expect(screen.queryByRole("status", { name: "동의 상태를 확인하는 중" })).toBeNull());
  return view;
}

function overseasItem(bundle: "storage" | "ai_processing") {
  return {
    consentType: "overseas_transfer" as const,
    bundle,
    action: "agree" as const,
    documentVersion: "overseas-transfer-2026-12",
    occurredAt: "2026-12-22T00:00:00.000Z",
  };
}

const STORAGE = /계정·학습 기록 저장과 서버 운영/;
const AI = /AI 풀이 요청 처리/;

describe("OverseasConsentForm", () => {
  beforeEach(() => {
    vi.mocked(recordConsents).mockReset();
    vi.mocked(recordConsents).mockResolvedValue({ recorded: 1, duplicate: false });
    vi.mocked(fetchMyConsents).mockReset();
    vi.mocked(fetchMyConsents).mockResolvedValue({ items: [] });
  });

  it("국외 이전 표와 두 동의 행(미리 체크 없음, 거부 효과 설명)을 보여 준다", async () => {
    await renderForm();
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

  it("아무것도 고르지 않으면 저장 버튼이 비활성이고 기록하지 않는다", async () => {
    await renderForm();
    const submit = screen.getByRole("button", { name: "동의하고 저장" });
    expect(submit).toBeDisabled();
    fireEvent.click(submit);
    expect(recordConsents).not.toHaveBeenCalled();
  });

  it("고른 묶음만 agree로 저장하고 결과를 보여 준다", async () => {
    await renderForm();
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
    await renderForm();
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

  it("국외 이전 표의 가로 스크롤 영역은 키보드로 닿는 이름 있는 region", async () => {
    await renderForm();
    const region = screen.getByRole("region", { name: "개인정보 국외 이전 내용" });
    expect(region).toHaveAttribute("tabindex", "0");
    expect(region).toHaveClass("overflow-x-auto");
    expect(region).toContainElement(screen.getByRole("table", { name: "개인정보 국외 이전 내용" }));
  });

  it("실패하면 오류를 보여 주고, 같은 선택으로 다시 저장하면 같은 멱등 키를 쓴다", async () => {
    vi.mocked(recordConsents).mockRejectedValueOnce(new Error("network"));
    await renderForm();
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
    await renderForm();
    fireEvent.click(screen.getByRole("button", { name: "나중에" }));
    await waitFor(() => expect(screen.getByText("마이페이지 화면")).toBeInTheDocument());
    expect(recordConsents).not.toHaveBeenCalled();
  });

  it("이미 동의한 묶음은 체크 행 대신 '동의함'으로 보이고, 남은 묶음만 고른다", async () => {
    vi.mocked(fetchMyConsents).mockResolvedValue({ items: [overseasItem("storage")] });
    await renderForm();
    expect(screen.queryByRole("checkbox", { name: STORAGE })).toBeNull();
    expect(screen.getByRole("checkbox", { name: AI })).not.toBeChecked();
    const agreed = screen.getByRole("listitem");
    expect(agreed).toHaveTextContent(/계정·학습 기록 저장과 서버 운영/);
    expect(agreed).toHaveTextContent("동의함");
    expect(screen.getByText("이미 동의한 항목")).toBeInTheDocument();
  });

  it("두 묶음 모두 동의했으면 고를 것 없이 온 곳으로 돌아가는 버튼만 둔다", async () => {
    vi.mocked(fetchMyConsents).mockResolvedValue({ items: [overseasItem("storage"), overseasItem("ai_processing")] });
    await renderForm({ to: "/settings/overseas-consent", label: "해외 서버 이용 동의" });
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "동의하고 저장" })).toBeNull();
    expect(screen.getByText("모든 항목에 이미 동의했어요")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "해외 서버 이용 동의 화면으로" }));
    await waitFor(() => expect(screen.getByText("관리 화면")).toBeInTheDocument());
  });

  it("상태를 읽지 못하면 두 묶음 모두 고를 수 있다", async () => {
    vi.mocked(fetchMyConsents).mockRejectedValue(new Error("down"));
    await renderForm();
    expect(screen.getByRole("checkbox", { name: STORAGE })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: AI })).toBeInTheDocument();
  });

  it("저장 결과 버튼은 온 곳(returnTo)으로 돌아간다", async () => {
    await renderForm({ to: "/settings/overseas-consent", label: "해외 서버 이용 동의" });
    fireEvent.click(screen.getByRole("checkbox", { name: AI }));
    fireEvent.click(screen.getByRole("button", { name: "동의하고 저장" }));
    fireEvent.click(await screen.findByRole("button", { name: "해외 서버 이용 동의 화면으로" }));
    await waitFor(() => expect(screen.getByText("관리 화면")).toBeInTheDocument());
  });
});
