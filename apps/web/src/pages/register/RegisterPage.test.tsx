import { AuthApiError } from "@supabase/supabase-js";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "../../features/auth/AuthProvider";
import { supabase } from "../../shared/lib/supabase/client";
import { expectBackgroundInert, expectNoInert } from "../../test/expectBackgroundInert";
import { createFakeSession } from "../../test/supabaseTestUtils";
import { RegisterPage } from "./RegisterPage";

vi.mock("../../shared/lib/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: vi.fn(),
      onAuthStateChange: vi.fn(),
      signInWithPassword: vi.fn(),
      signUp: vi.fn(),
      signInWithOAuth: vi.fn(),
      signOut: vi.fn(),
    },
  },
}));

/** 기본 판정 시각 — 12/22 배포 뒤·12/30 전환 전. 실제 시계에 기대지 않는다. */
const BEFORE_CUTOVER = new Date("2026-12-23T09:00:00+09:00");
const TERMS = "(필수) 이용약관에 동의합니다";
const PRIVACY = "(필수) 개인정보처리방침에 동의합니다";
const REVISED_COLLECTION = "(필수) 개인정보 수집·이용에 동의합니다";
const REVISED_STORAGE = /^\(필수\) 계정·학습 기록 저장과 서버 운영/;
const REVISED_AI = /^\(선택\) AI 풀이 요청 처리/;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(BEFORE_CUTOVER);
  vi.clearAllMocks();
  // RegisterPage는 useAuth()(holdPublicRedirect 제어)를 사용하므로 AuthProvider가 필요하다.
  // 이 파일은 PublicOnlyRoute 없이 RegisterPage만 격리 렌더링하므로 세션 상태는 항상 비로그인으로 둔다.
  vi.mocked(supabase.auth.getSession).mockResolvedValue({ data: { session: null }, error: null });
  vi.mocked(supabase.auth.onAuthStateChange).mockReturnValue({
    data: { subscription: { id: "test-subscription", callback: () => {}, unsubscribe: vi.fn() } },
  });
});

afterEach(() => {
  vi.useRealTimers();
});

function renderRegisterPage() {
  return render(
    <AuthProvider>
      <MemoryRouter initialEntries={["/register"]}>
        <Routes>
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/login" element={<div>LoginPage</div>} />
          <Route path="/solve/pencilcanvas" element={<div>SolvePage</div>} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>,
  );
}

describe("RegisterPage", () => {
  it("입력 필드는 닉네임/이메일/비밀번호 3개를 초과하지 않는다(가입 동의 체크박스·연령 라디오는 입력 필드가 아니다)", () => {
    renderRegisterPage();
    const inputs = document.querySelectorAll("input:not([type='checkbox']):not([type='radio'])");
    expect(inputs).toHaveLength(3);
    expect(
      screen.getByPlaceholderText("제가 부를 수 있는 닉네임을 입력해 주세요"),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("이메일")).toBeInTheDocument();
    expect(screen.getByLabelText("비밀번호")).toBeInTheDocument();
  });

  it("Kakao/Google 소셜 가입 버튼과 이메일 가입 제출 버튼을 제공한다", () => {
    renderRegisterPage();
    expect(screen.getByRole("button", { name: "이메일로 가입하기" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "카카오로 가입하기" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Google로 가입하기" })).toBeInTheDocument();
  });

  function tickAllConsents() {
    fireEvent.click(screen.getByRole("radio", { name: /^만 14세 이상이에요/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: TERMS }));
    fireEvent.click(screen.getByRole("checkbox", { name: PRIVACY }));
  }

  function fillAndSubmit() {
    fireEvent.change(screen.getByPlaceholderText("제가 부를 수 있는 닉네임을 입력해 주세요"), {
      target: { value: "새싹" },
    });
    fireEvent.change(screen.getByLabelText("이메일"), { target: { value: "student@example.com" } });
    fireEvent.change(screen.getByLabelText("비밀번호"), { target: { value: "password123" } });
    tickAllConsents();
    fireEvent.click(screen.getByRole("button", { name: "이메일로 가입하기" }));
  }

  it("하단 안내는 동의 기록까지 포함한 수집 항목을 알린다", () => {
    renderRegisterPage();
    expect(screen.getByText("가입하면 이메일·닉네임·학년과 동의 기록만 수집해요")).toBeInTheDocument();
  });

  it("가입 동의 블록이 소셜 버튼과 이메일 입력보다 앞에 있다(A안), 루트는 min-h-dvh", () => {
    const { container } = renderRegisterPage();
    const age = screen.getByRole("radio", { name: /^만 14세 이상이에요/ });
    const kakao = screen.getByRole("button", { name: "카카오로 가입하기" });
    const password = screen.getByLabelText("비밀번호");
    const submit = screen.getByRole("button", { name: "이메일로 가입하기" });

    expect(age.compareDocumentPosition(kakao) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(kakao.compareDocumentPosition(password) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(password.compareDocumentPosition(submit) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("group", { name: "가입 동의 (모두 필수)" })).toBeInTheDocument();
    expect(container.querySelector(".min-h-dvh")).not.toBeNull();
    expect(container.querySelector(".min-h-screen")).toBeNull();
  });

  it("구버전 기간에는 동의 전에도 소셜 버튼이 활성이고, 사전 동의를 저장하지 않는다(복귀 뒤 게이트)", async () => {
    vi.mocked(supabase.auth.signInWithOAuth).mockResolvedValue({
      data: { provider: "kakao", url: "https://kauth.kakao.com" },
      error: null,
    });
    renderRegisterPage();
    const kakao = screen.getByRole("button", { name: "카카오로 가입하기" });
    expect(kakao).toBeEnabled();
    fireEvent.click(kakao);
    await waitFor(() => expect(supabase.auth.signInWithOAuth).toHaveBeenCalledTimes(1));
    expect(window.sessionStorage.getItem("pocketq.pendingSignupConsent")).toBeNull();
  });

  it("만 14세 미만을 고르면 '준비 중' 안내가 뜨고(배경 inert), 확인하면 연령 선택이 비워지고 포커스가 돌아오며 가입 요청은 없다", async () => {
    renderRegisterPage();
    fireEvent.click(screen.getByRole("checkbox", { name: TERMS }));
    fireEvent.click(screen.getByRole("checkbox", { name: PRIVACY }));

    screen.getByRole("radio", { name: /^만 14세 미만이에요/ }).focus();
    fireEvent.click(screen.getByRole("radio", { name: /^만 14세 미만이에요/ }));

    // 팝업이 열린 동안 폼은 inert — Tab이 팝업 밖으로 나가지 않는다.
    expectBackgroundInert();
    expect(
      screen.getByRole("alertdialog", { name: "지금은 만 14세 이상만 가입할 수 있어요" }),
    ).toHaveAccessibleDescription(
      "2027년 1월 15일부터 보호자(법정대리인) 동의를 거쳐 가입할 수 있도록 준비하고 있어요.",
    );
    fireEvent.click(screen.getByRole("button", { name: "확인" }));

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /^만 14세 미만이에요/ })).not.toBeChecked();
    await waitFor(() => expect(screen.getByRole("radio", { name: /^만 14세 미만이에요/ })).toHaveFocus());
    expectNoInert();
    expect(screen.getByRole("button", { name: "이메일로 가입하기" })).toBeDisabled();
    expect(supabase.auth.signUp).not.toHaveBeenCalled();
  });

  it("연령을 고르고 두 항목을 모두 선택하기 전에는 제출 버튼이 비활성이고, 사유를 sr-only 안내로 연결한다", () => {
    renderRegisterPage();
    const submit = screen.getByRole("button", { name: "이메일로 가입하기" });

    expect(submit).toBeDisabled();
    expect(submit).toHaveAccessibleDescription("나이를 고르고 두 항목에 모두 동의하면 시작할 수 있어요");

    fireEvent.click(screen.getByRole("radio", { name: /^만 14세 이상이에요/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: TERMS }));
    expect(submit).toBeDisabled();

    fireEvent.click(screen.getByRole("checkbox", { name: PRIVACY }));
    expect(submit).toBeEnabled();
    expect(submit).not.toHaveAttribute("aria-describedby");
  });

  it("제출하면 signUp options.data에 닉네임과 동의 기록·연령 구분·이력(source register)을 함께 넘긴다", async () => {
    vi.mocked(supabase.auth.signUp).mockResolvedValue({
      data: { user: createFakeSession().user, session: null },
      error: null,
    });

    renderRegisterPage();
    fillAndSubmit();

    await screen.findByText("이메일 인증 대기중");
    expect(supabase.auth.signUp).toHaveBeenCalledTimes(1);
    const [credentials] = vi.mocked(supabase.auth.signUp).mock.calls[0] ?? [];
    const data = (credentials as { options?: { data?: Record<string, unknown> } }).options?.data ?? {};
    expect(data["nickname"]).toBe("새싹");
    expect(data["consent_policy_version"]).toBe("2026-10-29");
    expect(data["age_band"]).toBe("14_plus");
    expect(typeof data["age14_confirmed_at"]).toBe("string");
    expect(data["consent_history"]).toEqual([
      { version: "2026-10-29", agreed_at: data["age14_confirmed_at"], age_band: "14_plus", source: "register" },
    ]);
    expect(data["terms_agreed_at"]).toBe(data["age14_confirmed_at"]);
    expect(data["privacy_agreed_at"]).toBe(data["age14_confirmed_at"]);
  });

  describe("가입 시각 경계(2026-12-30 00:00 KST)", () => {
    function submittedData(): Record<string, unknown> {
      const [credentials] = vi.mocked(supabase.auth.signUp).mock.calls[0] ?? [];
      return (credentials as { options?: { data?: Record<string, unknown> } }).options?.data ?? {};
    }

    beforeEach(() => {
      vi.mocked(supabase.auth.signUp).mockResolvedValue({
        data: { user: createFakeSession().user, session: null },
        error: null,
      });
    });

    it("12/29 23:59:59 KST 가입은 현행 약관(/terms.html, 버전 표기 없음)을 보여주고 2026-10-29를 기록한다", async () => {
      vi.setSystemTime(new Date("2026-12-29T23:59:59+09:00"));
      renderRegisterPage();

      expect(screen.getByRole("link", { name: "이용약관 보기 (새 탭)" })).toHaveAttribute("href", "/terms.html");
      expect(screen.getByRole("link", { name: "개인정보처리방침 보기 (새 탭)" })).toHaveAttribute("href", "/privacy.html");
      fillAndSubmit();

      await screen.findByText("이메일 인증 대기중");
      expect(submittedData()["consent_policy_version"]).toBe("2026-10-29");
    });

    it("12/30 00:00:00 KST 가입은 개정 약관(/terms-v1.2.html, v1.2)을 보여주고 2026-12-30을 기록한다", async () => {
      vi.setSystemTime(new Date("2026-12-30T00:00:00+09:00"));
      renderRegisterPage();

      expect(screen.getByRole("link", { name: "이용약관 보기 (새 탭)" })).toHaveAttribute("href", "/terms-v1.2.html");
      expect(screen.getByRole("link", { name: "개인정보처리방침 보기 (새 탭)" })).toHaveAttribute(
        "href",
        "/privacy-v1.1.html",
      );
      fireEvent.change(screen.getByPlaceholderText("제가 부를 수 있는 닉네임을 입력해 주세요"), {
        target: { value: "새싹" },
      });
      fireEvent.change(screen.getByLabelText("이메일"), { target: { value: "student@example.com" } });
      fireEvent.change(screen.getByLabelText("비밀번호"), { target: { value: "password123" } });
      fireEvent.click(screen.getByRole("radio", { name: /^만 14세 이상이에요/ }));
      fireEvent.click(screen.getByRole("checkbox", { name: `${TERMS} (v1.2)` }));
      fireEvent.click(screen.getByRole("checkbox", { name: REVISED_COLLECTION }));
      // 해외 서버 저장(필수) 전에는 이메일·소셜 가입 모두 비활성이다.
      expect(screen.getByRole("button", { name: "이메일로 가입하기" })).toBeDisabled();
      expect(screen.getByRole("button", { name: "카카오로 가입하기" })).toBeDisabled();
      fireEvent.click(screen.getByRole("checkbox", { name: REVISED_STORAGE }));
      fireEvent.click(screen.getByRole("checkbox", { name: REVISED_AI }));
      fireEvent.click(screen.getByRole("button", { name: "이메일로 가입하기" }));

      await screen.findByText("이메일 인증 대기중");
      const data = submittedData();
      expect(data["consent_policy_version"]).toBe("2026-12-30");
      expect(data["consent_history"]).toEqual([
        { version: "2026-12-30", agreed_at: "2026-12-29T15:00:00.000Z", age_band: "14_plus", source: "register" },
      ]);
      // S02 메타데이터(서버 signup-sync가 consent_events로 옮긴다).
      expect(data["overseas_storage_agreed_at"]).toBe("2026-12-29T15:00:00.000Z");
      expect(data["overseas_ai_processing"]).toBe("agree");
      expect(data["overseas_document_version"]).toBe("overseas-transfer-2026-12");
      // 개정본에는 사실과 다른 하단 수집 안내 문장이 없다.
      expect(screen.queryByText("가입하면 이메일·닉네임·학년과 동의 기록만 수집해요")).toBeNull();
    });

    it("12/30 00:00:00 KST 소셜 가입: 동의 전에는 비활성(안내 연결), 동의하면 사전 동의를 이 탭에 두고 OAuth를 시작한다", async () => {
      vi.setSystemTime(new Date("2026-12-30T00:00:00+09:00"));
      vi.mocked(supabase.auth.signInWithOAuth).mockResolvedValue({
        data: { provider: "google", url: "https://accounts.google.com" },
        error: null,
      });
      renderRegisterPage();
      const google = screen.getByRole("button", { name: "Google로 가입하기" });
      expect(google).toBeDisabled();
      expect(google).toHaveAccessibleDescription("나이를 고르고 필수 항목 세 개에 모두 동의하면 시작할 수 있어요");

      fireEvent.click(screen.getByRole("radio", { name: /^만 14세 이상이에요/ }));
      fireEvent.click(screen.getByRole("checkbox", { name: `${TERMS} (v1.2)` }));
      fireEvent.click(screen.getByRole("checkbox", { name: REVISED_COLLECTION }));
      fireEvent.click(screen.getByRole("checkbox", { name: REVISED_STORAGE }));
      expect(google).toBeEnabled();
      fireEvent.click(google);

      await waitFor(() => expect(supabase.auth.signInWithOAuth).toHaveBeenCalledTimes(1));
      const stored: unknown = JSON.parse(window.sessionStorage.getItem("pocketq.pendingSignupConsent") ?? "null");
      expect(stored).toEqual({ policyVersion: "2026-12-30", agreedAt: "2026-12-29T15:00:00.000Z", overseasAi: "decline" });
      window.sessionStorage.clear();
    });
  });

  it("가입 성공(세션 즉시 발급) 시 완료 팝업을 표시하고, 팝업 버튼 클릭 후에만 /login으로 이동한다", async () => {
    vi.mocked(supabase.auth.signUp).mockResolvedValue({
      data: { user: createFakeSession().user, session: createFakeSession() },
      error: null,
    });
    vi.mocked(supabase.auth.signOut).mockResolvedValue({ error: null });

    renderRegisterPage();
    fillAndSubmit();

    expect(await screen.findByText("회원가입이 완료 되었습니다")).toBeInTheDocument();
    expect(supabase.auth.signOut).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("LoginPage")).not.toBeInTheDocument();
    expect(screen.queryByText("SolvePage")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "로그인하기" }));

    await waitFor(() => expect(screen.getByText("LoginPage")).toBeInTheDocument());
  });

  it("가입 성공(이메일 확인 대기) 시 이메일 인증 팝업을 표시하고, 팝업 버튼 클릭 시 이동 없이 팝업만 닫힌다", async () => {
    vi.mocked(supabase.auth.signUp).mockResolvedValue({
      data: { user: createFakeSession().user, session: null },
      error: null,
    });

    renderRegisterPage();
    fillAndSubmit();

    expect(await screen.findByText("이메일 인증 대기중")).toBeInTheDocument();
    expect(screen.getByText("이메일을 확인해 주세요")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "계속하기" }));

    await waitFor(() => expect(screen.queryByText("이메일 인증 대기중")).not.toBeInTheDocument());
    expect(screen.queryByText("LoginPage")).not.toBeInTheDocument();
  });

  it("가입 시 이미 가입된 이메일이면(오류 코드 email_exists) 안내 팝업을 표시하고, 팝업 버튼 클릭 시 /login으로 이동한다", async () => {
    vi.mocked(supabase.auth.signUp).mockResolvedValue({
      data: { user: null, session: null },
      error: new AuthApiError("이미 가입된 이메일입니다.", 400, "email_exists"),
    });

    renderRegisterPage();
    fillAndSubmit();

    expect(await screen.findByText("이미 가입되어 있습니다")).toBeInTheDocument();
    expect(screen.getByText("로그인을 해주세요")).toBeInTheDocument();
    expect(screen.queryByText("이미 가입된 이메일입니다.")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "로그인하러 가기" }));

    await waitFor(() => expect(screen.getByText("LoginPage")).toBeInTheDocument());
  });

  it("가입 시 이미 가입된 이메일이면(오류 코드 user_already_exists) 안내 팝업을 표시한다", async () => {
    vi.mocked(supabase.auth.signUp).mockResolvedValue({
      data: { user: null, session: null },
      error: new AuthApiError("User already registered", 400, "user_already_exists"),
    });

    renderRegisterPage();
    fillAndSubmit();

    expect(await screen.findByText("이미 가입되어 있습니다")).toBeInTheDocument();
  });

  it("가입 실패 시(다른 종류의 오류, 예: 약한 비밀번호) 인라인 오류 메시지를 표시한다", async () => {
    vi.mocked(supabase.auth.signUp).mockResolvedValue({
      data: { user: null, session: null },
      error: new AuthApiError("비밀번호가 너무 약합니다.", 400, "weak_password"),
    });

    renderRegisterPage();
    fillAndSubmit();

    expect(await screen.findByText("비밀번호가 너무 약합니다.")).toBeInTheDocument();
    expect(screen.queryByText("이미 가입되어 있습니다")).not.toBeInTheDocument();
  });

  it("제출 중에는 로딩 인디케이터를 표시한다", async () => {
    let resolveSignUp: (value: {
      data: { user: ReturnType<typeof createFakeSession>["user"]; session: ReturnType<typeof createFakeSession> };
      error: null;
    }) => void = () => {};
    vi.mocked(supabase.auth.signUp).mockReturnValue(
      new Promise((resolve) => {
        resolveSignUp = resolve;
      }),
    );

    renderRegisterPage();
    fillAndSubmit();

    expect(await screen.findByText("처리 중")).toBeInTheDocument();

    const session = createFakeSession();
    resolveSignUp({ data: { user: session.user, session }, error: null });
    await waitFor(() => expect(screen.queryByText("처리 중")).not.toBeInTheDocument());
  });

  it("NavTabBar의 '로그인' 탭 클릭 시 /login으로 이동한다", () => {
    renderRegisterPage();
    fireEvent.click(screen.getByRole("button", { name: "로그인" }));
    expect(screen.getByText("LoginPage")).toBeInTheDocument();
  });
});
