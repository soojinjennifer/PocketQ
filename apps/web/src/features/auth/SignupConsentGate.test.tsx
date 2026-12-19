import { AuthApiError } from "@supabase/supabase-js";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, MemoryRouter, Route, RouterProvider, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deleteUnconsentedAccount } from "../../shared/api/deleteUnconsentedAccount";
import { supabase } from "../../shared/lib/supabase/client";
import { expectBackgroundInert, expectNoInert } from "../../test/expectBackgroundInert";
import { createFakeSession, createUnconsentedSession } from "../../test/supabaseTestUtils";
import { SignupConsentGate } from "./SignupConsentGate";

vi.mock("../../shared/lib/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: vi.fn(),
      onAuthStateChange: vi.fn(),
      updateUser: vi.fn(),
      signOut: vi.fn(),
    },
  },
}));

vi.mock("../../shared/api/deleteUnconsentedAccount", () => ({
  deleteUnconsentedAccount: vi.fn(),
}));

const AGE_14_PLUS = /^만 14세 이상이에요/;
const AGE_UNDER_14 = /^만 14세 미만이에요/;
/** 기본 판정 시각 — 12/22 배포 뒤·12/30 전환 전(현행본 표기·기록). 실제 시계에 기대지 않는다. */
const BEFORE_CUTOVER = new Date("2026-12-23T09:00:00+09:00");
const CUTOVER = new Date("2026-12-30T00:00:00+09:00");
const TERMS = "(필수) 이용약관에 동의합니다";
const PRIVACY = "(필수) 개인정보처리방침에 동의합니다";
const INITIAL_SUBMIT = "동의하고 시작하기";
const INITIAL_DECLINE = "동의하지 않고 나가기";
const UNDER_AGE_TITLE = "지금은 만 14세 이상만 가입할 수 있어요";
const UNDER_AGE_DESCRIPTION =
  "2027년 1월 15일부터 보호자(법정대리인) 동의를 거쳐 가입할 수 있도록 준비하고 있어요.\n지금 만든 계정과 기록은 삭제할 수 있어요.";

type UpdateUserResult = Awaited<ReturnType<typeof supabase.auth.updateUser>>;

function consentedUserResult(): UpdateUserResult {
  return { data: { user: createFakeSession().user }, error: null };
}

function renderGate({
  onConsented = vi.fn(),
  currentMetadata,
}: { onConsented?: (userId: string) => void; currentMetadata?: unknown } = {}) {
  render(
    <MemoryRouter initialEntries={["/mypage"]}>
      <Routes>
        <Route
          path="/mypage"
          element={<SignupConsentGate currentMetadata={currentMetadata} onConsented={onConsented} />}
        />
        <Route path="/login" element={<div>LoginPage</div>} />
      </Routes>
    </MemoryRouter>,
  );
  return onConsented;
}

/** 이동 방식(push/replace)까지 확인할 때 쓴다. 게이트만 렌더하므로 이동은 훅 하나만 일으킨다. */
function renderGateWithRouter() {
  const router = createMemoryRouter(
    [
      { path: "/mypage", element: <SignupConsentGate onConsented={vi.fn()} /> },
      { path: "/login", element: <div>LoginPage</div> },
    ],
    { initialEntries: ["/mypage"] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

function fillAll() {
  fireEvent.click(screen.getByRole("radio", { name: AGE_14_PLUS }));
  fireEvent.click(screen.getByRole("checkbox", { name: TERMS }));
  fireEvent.click(screen.getByRole("checkbox", { name: PRIVACY }));
}

function updateUserData(): Record<string, unknown> {
  const [attributes] = vi.mocked(supabase.auth.updateUser).mock.calls[0] ?? [];
  return (attributes?.data ?? {}) as Record<string, unknown>;
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (reason: unknown) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(supabase.auth.signOut).mockResolvedValue({ error: null });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(BEFORE_CUTOVER);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("SignupConsentGate — 최초 동의(initial, AUTH-G1)", () => {
  it("마운트되면 제목으로 포커스를 옮기고, 제목·부제·연령 2택·체크리스트를 보여준다(A-1)", () => {
    renderGate();

    const heading = screen.getByRole("heading", { level: 1, name: "시작하기 전에 확인해 주세요" });
    expect(heading).toHaveFocus();
    expect(heading).toHaveAttribute("tabindex", "-1");
    // 제목·설명은 카드 첫 자식(ScreenTitle title2 22/28 + Subheadline 15/20).
    expect(heading).toHaveClass("text-[22px]", "leading-[28px]");
    const description = screen.getByText("수풀잉을 이용하려면 나이를 고르고 아래 내용에 동의해 주세요.");
    expect(description).toHaveClass("text-[15px]", "leading-[20px]");
    // 연령 그룹 제목은 보이는 Subheadline Semibold이고, 라디오 그룹 이름이 된다.
    const ageTitle = screen.getByText("나이를 골라 주세요");
    expect(ageTitle).not.toHaveClass("sr-only");
    expect(ageTitle).toHaveClass("text-[15px]", "leading-[20px]", "font-[590]");
    expect(screen.getByRole("radiogroup", { name: "나이를 골라 주세요" })).toHaveAttribute(
      "aria-labelledby",
      ageTitle.id,
    );
    expect(screen.getByRole("group", { name: "가입 동의 (모두 필수)" })).toBeInTheDocument();
    expect(screen.getByRole("main")).toHaveClass("min-h-dvh");
    // 재동의 게이트(개정 요약·비교 링크)는 없다(일괄 재동의 폐지).
    expect(screen.queryByRole("link", { name: /바뀐 내용/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "이용약관과 개인정보처리방침이 바뀌었어요" })).not.toBeInTheDocument();
  });

  it("오류 영역은 role=alert만 쓰고(aria-live 없음), 체크리스트는 카드 안 plain 변형이다", () => {
    renderGate();

    const alert = screen.getByRole("alert");
    expect(alert).not.toHaveAttribute("aria-live");
    expect(alert).toHaveClass("text-[15px]", "leading-[20px]");
    // plain: 배경 없는 fieldset(boxed의 흰 카드 클래스 없음).
    expect(screen.getByRole("group", { name: "가입 동의 (모두 필수)" })).not.toHaveClass("bg-bg-elevated");
  });

  it("연령을 고르고 두 항목을 모두 선택하기 전에는 시작 버튼이 비활성이고 sr-only 안내가 연결된다(A-5)", () => {
    renderGate();
    const submit = screen.getByRole("button", { name: INITIAL_SUBMIT });

    expect(submit).toBeDisabled();
    expect(submit).toHaveAccessibleDescription("나이를 고르고 두 항목에 모두 동의하면 시작할 수 있어요");

    fireEvent.click(screen.getByRole("checkbox", { name: TERMS }));
    fireEvent.click(screen.getByRole("checkbox", { name: PRIVACY }));
    expect(submit).toBeDisabled();

    fireEvent.click(screen.getByRole("radio", { name: AGE_14_PLUS }));
    expect(submit).toBeEnabled();
    expect(submit).not.toHaveAttribute("aria-describedby");
  });

  it("제출하면 updateUser를 동의 기록·연령 구분·이력(source gate)으로 호출하고, 응답 user로 확인되면 onConsented를 부른다", async () => {
    vi.mocked(supabase.auth.updateUser).mockResolvedValue(consentedUserResult());
    const onConsented = renderGate();

    fillAll();
    fireEvent.click(screen.getByRole("button", { name: INITIAL_SUBMIT }));

    await waitFor(() => expect(onConsented).toHaveBeenCalledWith("test-user-id"));
    expect(supabase.auth.updateUser).toHaveBeenCalledTimes(1);
    const data = updateUserData();
    expect(Object.keys(data).sort()).toEqual(
      [
        "age14_confirmed_at",
        "age_band",
        "consent_history",
        "consent_policy_version",
        "privacy_agreed_at",
        "terms_agreed_at",
      ].sort(),
    );
    expect(data["consent_policy_version"]).toBe("2026-10-29");
    expect(data["age_band"]).toBe("14_plus");
    expect(data["terms_agreed_at"]).toBe(data["age14_confirmed_at"]);
    expect(data["privacy_agreed_at"]).toBe(data["age14_confirmed_at"]);
    expect(data["consent_history"]).toEqual([
      { version: "2026-10-29", agreed_at: data["age14_confirmed_at"], age_band: "14_plus", source: "gate" },
    ]);
  });

  it("12/30 00:00 KST부터 연 게이트는 개정본(약관 v1.2·수집이용·국외 이전) 행을 보여주고 2026-12-30과 S02를 기록한다", async () => {
    vi.setSystemTime(CUTOVER);
    vi.mocked(supabase.auth.updateUser).mockResolvedValue(consentedUserResult());
    const onConsented = renderGate();

    expect(screen.getByRole("link", { name: "이용약관 보기 (새 탭)" })).toHaveAttribute("href", "/terms-v1.2.html");
    expect(screen.getByRole("link", { name: "개인정보처리방침 보기 (새 탭)" })).toHaveAttribute(
      "href",
      "/privacy-v1.1.html",
    );
    // 처리방침 전체 동의 행은 없다(방침 v1.1).
    expect(screen.queryByRole("checkbox", { name: /개인정보처리방침에 동의합니다/ })).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: AGE_14_PLUS }));
    fireEvent.click(screen.getByRole("checkbox", { name: `${TERMS} (v1.2)` }));
    fireEvent.click(screen.getByRole("checkbox", { name: "(필수) 개인정보 수집·이용에 동의합니다" }));
    const submit = screen.getByRole("button", { name: INITIAL_SUBMIT });
    // 해외 서버 저장(필수)이 남아 있어 아직 비활성 — 안내도 개정본 문구다.
    expect(submit).toBeDisabled();
    expect(submit).toHaveAccessibleDescription("나이를 고르고 필수 항목 세 개에 모두 동의하면 시작할 수 있어요");
    fireEvent.click(screen.getByRole("checkbox", { name: /^\(필수\) 계정·학습 기록 저장과 서버 운영/ }));
    // AI 처리(선택)는 고르지 않아도 시작할 수 있다.
    expect(submit).toBeEnabled();
    fireEvent.click(submit);

    await waitFor(() => expect(onConsented).toHaveBeenCalled());
    expect(updateUserData()["consent_policy_version"]).toBe("2026-12-30");
    expect(updateUserData()["overseas_ai_processing"]).toBe("decline");
    expect(updateUserData()["overseas_storage_agreed_at"]).toBe(CUTOVER.toISOString());
    expect(updateUserData()["overseas_document_version"]).toBe("overseas-transfer-2026-12");
  });

  it("구버전 게이트 제출에는 S02 키가 없다", async () => {
    vi.mocked(supabase.auth.updateUser).mockResolvedValue(consentedUserResult());
    const onConsented = renderGate();
    fillAll();
    fireEvent.click(screen.getByRole("button", { name: INITIAL_SUBMIT }));
    await waitFor(() => expect(onConsented).toHaveBeenCalled());
    expect(updateUserData()).not.toHaveProperty("overseas_ai_processing");
    expect(updateUserData()).not.toHaveProperty("overseas_storage_agreed_at");
  });

  it("개정본 '동의하지 않고 나가기' → 확인 팝업(처음 초점 돌아가기) → 돌아가기는 닫기만, 삭제하고 나가기는 계정 삭제 뒤 /login", async () => {
    vi.setSystemTime(CUTOVER);
    vi.mocked(deleteUnconsentedAccount).mockResolvedValue("deleted");
    const router = renderGateWithRouter();

    fireEvent.click(screen.getByRole("button", { name: INITIAL_DECLINE }));
    const dialog = screen.getByRole("alertdialog", { name: "동의하지 않고 나갈까요?" });
    expect(screen.getByRole("button", { name: "돌아가기" })).toHaveFocus();
    expect(dialog).toHaveTextContent("지금 만들어진 계정은 삭제돼요.");
    fireEvent.click(screen.getByRole("button", { name: "돌아가기" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(deleteUnconsentedAccount).not.toHaveBeenCalled();
    expect(supabase.auth.signOut).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: INITIAL_DECLINE }));
    fireEvent.click(screen.getByRole("button", { name: "삭제하고 나가기" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
    expect(deleteUnconsentedAccount).toHaveBeenCalledTimes(1);
    expect(supabase.auth.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(router.state.historyAction).toBe("REPLACE");
  });

  it("개정본 나가기 삭제가 실패하면 팝업 없이 오류를 보이고 게이트에 남는다 — 삭제 중·실패 뒤 초점을 잃지 않는다(P3-1)", async () => {
    vi.setSystemTime(CUTOVER);
    const pending = deferred<"deleted">();
    vi.mocked(deleteUnconsentedAccount).mockReturnValue(pending.promise);
    renderGate();

    fireEvent.click(screen.getByRole("button", { name: INITIAL_DECLINE }));
    fireEvent.click(screen.getByRole("button", { name: "삭제하고 나가기" }));
    // 삭제 중: 버튼이 모두 비활성 — 초점은 진행 표시에 있다.
    const progress = (await screen.findByText("계정을 삭제하는 중")).closest('[tabindex="-1"]');
    expect(progress).not.toBeNull();
    await waitFor(() => expect(progress).toHaveFocus());

    await act(async () => {
      pending.reject(new Error("boom"));
      await pending.promise.catch(() => undefined);
    });
    expect(await screen.findByText("계정 정보를 삭제하지 못했어요. 잠시 후 다시 시도해 주세요")).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(supabase.auth.signOut).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole("button", { name: INITIAL_DECLINE })).toHaveFocus());
  });

  it("구버전 게이트의 '동의하지 않고 나가기'는 확인 없이 로그아웃한다(X-8)", () => {
    renderGate();
    fireEvent.click(screen.getByRole("button", { name: INITIAL_DECLINE }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(supabase.auth.signOut).toHaveBeenCalledTimes(1);
    expect(deleteUnconsentedAccount).not.toHaveBeenCalled();
  });

  it("전환 전에 연 게이트는 화면을 연 채 12/30 00:00이 지나도 보여 준 현행본 버전(2026-10-29)을 기록한다", async () => {
    vi.setSystemTime(new Date("2026-12-29T23:59:50+09:00"));
    vi.mocked(supabase.auth.updateUser).mockResolvedValue(consentedUserResult());
    const onConsented = renderGate();

    vi.setSystemTime(CUTOVER);
    fillAll();
    fireEvent.click(screen.getByRole("button", { name: INITIAL_SUBMIT }));

    await waitFor(() => expect(onConsented).toHaveBeenCalled());
    expect(updateUserData()["consent_policy_version"]).toBe("2026-10-29");
    expect(screen.getByRole("link", { name: "이용약관 보기 (새 탭)" })).toHaveAttribute("href", "/terms.html");
  });

  it("제출 중에는 모든 컨트롤이 비활성이고 스피너와 aria-busy를 표시한다", async () => {
    const pending = deferred<UpdateUserResult>();
    vi.mocked(supabase.auth.updateUser).mockReturnValue(pending.promise);
    renderGate();

    fillAll();
    fireEvent.click(screen.getByRole("button", { name: INITIAL_SUBMIT }));

    // 저장 중 표시는 주 버튼 안(비활성 + aria-busy)이다. 카드 아래 스피너 행은 없다.
    await waitFor(() => expect(screen.getByRole("button", { name: INITIAL_SUBMIT })).toBeDisabled());
    expect(screen.queryByText("처리 중")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: INITIAL_SUBMIT })).toHaveAttribute("aria-busy", "true");
    for (const name of [TERMS, PRIVACY]) {
      expect(screen.getByRole("checkbox", { name })).toBeDisabled();
    }
    expect(screen.getByRole("radio", { name: AGE_UNDER_14 })).toBeDisabled();
    expect(screen.getByRole("button", { name: INITIAL_DECLINE })).toBeDisabled();

    await act(async () => {
      pending.resolve(consentedUserResult());
      await pending.promise;
    });
  });

  it("저장에 실패하면 role=alert에 오류를 보여주고, 선택은 유지한 채 버튼을 다시 활성화한다", async () => {
    vi.mocked(supabase.auth.updateUser).mockResolvedValue({
      data: { user: null },
      error: new AuthApiError("network down", 500, "unexpected_failure"),
    });
    const onConsented = renderGate();

    fillAll();
    fireEvent.click(screen.getByRole("button", { name: INITIAL_SUBMIT }));

    expect(await screen.findByText("동의 내용을 저장하지 못했어요. 다시 시도해 주세요")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("동의 내용을 저장하지 못했어요");
    expect(screen.queryByText("network down")).not.toBeInTheDocument();
    expect(onConsented).not.toHaveBeenCalled();
    expect(screen.getByRole("radio", { name: AGE_14_PLUS })).toBeChecked();
    expect(screen.getByRole("button", { name: INITIAL_SUBMIT })).toBeEnabled();
  });

  it("저장 응답의 user에 유효한 동의가 없으면 onConsented를 부르지 않고 오류를 보여준다(R5)", async () => {
    vi.mocked(supabase.auth.updateUser).mockResolvedValue({
      data: { user: createUnconsentedSession().user },
      error: null,
    });
    const onConsented = renderGate();

    fillAll();
    fireEvent.click(screen.getByRole("button", { name: INITIAL_SUBMIT }));

    expect(await screen.findByText("동의 내용을 저장하지 못했어요. 다시 시도해 주세요")).toBeInTheDocument();
    expect(onConsented).not.toHaveBeenCalled();
  });

  it("'동의하지 않고 나가기'는 기존 게이트처럼 로그아웃 후 /login으로 이동하고 계정을 지우지 않는다", async () => {
    renderGate();

    fireEvent.click(screen.getByRole("button", { name: INITIAL_DECLINE }));

    expect(await screen.findByText("LoginPage")).toBeInTheDocument();
    expect(supabase.auth.signOut).toHaveBeenCalledTimes(1);
    expect(deleteUnconsentedAccount).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });
});

describe("SignupConsentGate — 만 14세 미만 '준비 중'(G2b)", () => {
  it("만 14세 미만을 고르면 2버튼 alertdialog가 뜨고 초기 포커스는 취소다(P1) — 개시 확정 표현 없음", () => {
    renderGate();

    fireEvent.click(screen.getByRole("radio", { name: AGE_UNDER_14 }));

    const dialog = screen.getByRole("alertdialog", { name: UNDER_AGE_TITLE });
    expect(dialog).toHaveAccessibleDescription(UNDER_AGE_DESCRIPTION);
    expect(dialog).not.toHaveTextContent(/오픈/);
    expect(screen.getByRole("button", { name: "삭제하고 나가기" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "취소" })).toHaveFocus();
    expect(supabase.auth.updateUser).not.toHaveBeenCalled();
  });

  it("만 14세 미만을 골라도 두 항목을 모두 선택한 상태로 제출할 수 없다(저장 0)", () => {
    renderGate();

    fireEvent.click(screen.getByRole("checkbox", { name: TERMS }));
    fireEvent.click(screen.getByRole("checkbox", { name: PRIVACY }));
    fireEvent.click(screen.getByRole("radio", { name: AGE_UNDER_14 }));

    expect(screen.getByRole("button", { name: INITIAL_SUBMIT })).toBeDisabled();
    expect(supabase.auth.updateUser).not.toHaveBeenCalled();
  });

  it("팝업이 열린 동안 배경(로고·카드)은 inert라 Tab이 팝업 밖으로 나가지 않는다", () => {
    renderGate();

    fireEvent.click(screen.getByRole("radio", { name: AGE_UNDER_14 }));

    expectBackgroundInert();
    expect(screen.getByRole("main").closest("[inert]")).not.toBeNull();
  });

  it("취소하면 팝업이 닫히고 연령 선택이 비워지며 inert가 풀리고 포커스가 '만 14세 미만' 선택지로 돌아온다", async () => {
    renderGate();

    // 실제 브라우저처럼 선택지를 누르면 그 라디오에 포커스가 있다.
    screen.getByRole("radio", { name: AGE_UNDER_14 }).focus();
    fireEvent.click(screen.getByRole("radio", { name: AGE_UNDER_14 }));
    fireEvent.click(screen.getByRole("button", { name: "취소" }));

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(screen.getByRole("radio", { name: AGE_UNDER_14 })).not.toBeChecked();
    expect(screen.getByRole("radio", { name: AGE_14_PLUS })).not.toBeChecked();
    await waitFor(() => expect(screen.getByRole("radio", { name: AGE_UNDER_14 })).toHaveFocus());
    expectNoInert();
    expect(deleteUnconsentedAccount).not.toHaveBeenCalled();
  });

  it("삭제하면 API → 로컬 signOut → /login(replace) 순서로 진행한다", async () => {
    const order: string[] = [];
    vi.mocked(deleteUnconsentedAccount).mockImplementation(() => {
      order.push("delete");
      return Promise.resolve("deleted");
    });
    vi.mocked(supabase.auth.signOut).mockImplementation(() => {
      order.push("signOut");
      return Promise.resolve({ error: null });
    });
    const router = renderGateWithRouter();

    fireEvent.click(screen.getByRole("radio", { name: AGE_UNDER_14 }));
    fireEvent.click(screen.getByRole("button", { name: "삭제하고 나가기" }));

    expect(await screen.findByText("LoginPage")).toBeInTheDocument();
    // 뒤로가기로 삭제된 계정의 게이트에 돌아가지 않도록 replace 이동이다(D5).
    expect(router.state.historyAction).toBe("REPLACE");
    expect(order).toEqual(["delete", "signOut"]);
    expect(supabase.auth.signOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("삭제 진행 중 재클릭은 무시하고(API 1회), 취소로 팝업을 닫을 수 없다(F3)", async () => {
    const pending = deferred<"deleted">();
    vi.mocked(deleteUnconsentedAccount).mockReturnValue(pending.promise);
    renderGate();

    fireEvent.click(screen.getByRole("radio", { name: AGE_UNDER_14 }));
    const deleteButton = screen.getByRole("button", { name: "삭제하고 나가기" });
    fireEvent.click(deleteButton);
    fireEvent.click(deleteButton);
    fireEvent.click(deleteButton);

    expect(deleteUnconsentedAccount).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "취소" }));
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();

    await act(async () => {
      pending.resolve("deleted");
      await pending.promise;
    });
    expect(await screen.findByText("LoginPage")).toBeInTheDocument();
  });

  it("삭제가 실패하면 팝업을 닫고 오류를 보여주며, 로그아웃하지 않고 포커스를 선택지로 돌려준다(P2)", async () => {
    vi.mocked(deleteUnconsentedAccount).mockRejectedValue(new Error("boom"));
    renderGate();

    screen.getByRole("radio", { name: AGE_UNDER_14 }).focus();
    fireEvent.click(screen.getByRole("radio", { name: AGE_UNDER_14 }));
    fireEvent.click(screen.getByRole("button", { name: "삭제하고 나가기" }));

    expect(
      await screen.findByText("계정 정보를 삭제하지 못했어요. 잠시 후 다시 시도해 주세요"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(supabase.auth.signOut).not.toHaveBeenCalled();
    expect(screen.queryByText("LoginPage")).not.toBeInTheDocument();
    expect(screen.getByRole("radio", { name: AGE_UNDER_14 })).not.toBeChecked();
    await waitFor(() => expect(screen.getByRole("radio", { name: AGE_UNDER_14 })).toHaveFocus());
  });

  it("서버가 409(이미 동의함)를 주면 팝업을 닫고 안내를 보여주며 로그아웃하지 않는다(C-6)", async () => {
    vi.mocked(deleteUnconsentedAccount).mockResolvedValue("already-consented");
    renderGate();

    fireEvent.click(screen.getByRole("radio", { name: AGE_UNDER_14 }));
    fireEvent.click(screen.getByRole("button", { name: "삭제하고 나가기" }));

    expect(await screen.findByText("이미 동의가 완료된 계정이에요")).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(supabase.auth.signOut).not.toHaveBeenCalled();
  });
});
