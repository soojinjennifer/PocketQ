import { render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { AuthContext, type AuthContextValue } from "../features/auth/AuthContext";
import { createFakeSession } from "../test/supabaseTestUtils";
import { IndexRedirect } from "./IndexRedirect";

function authValue(overrides: Partial<AuthContextValue>): AuthContextValue {
  return {
    status: "unauthenticated",
    user: null,
    holdPublicRedirect: false,
    setHoldPublicRedirect: () => undefined,
    isPasswordRecovery: false,
    setIsPasswordRecovery: () => undefined,
    ...overrides,
  };
}

function renderIndex(
  auth: Partial<AuthContextValue>,
  { standalone = false, authCallback = false } = {},
) {
  const redirectToLanding = vi.fn<(path: string) => void>();
  const router = createMemoryRouter(
    [
      {
        path: "/",
        element: (
          <IndexRedirect
            redirectToLanding={redirectToLanding}
            isStandalone={() => standalone}
            isAuthCallback={authCallback}
          />
        ),
      },
      { path: "/login", element: <div>LoginPage</div> },
      { path: "/grade-setup", element: <div>GradeSetupPage</div> },
      { path: "/solve/pencilcanvas", element: <div>SolvePage</div> },
    ],
    { initialEntries: ["/"] },
  );
  render(
    <AuthContext.Provider value={authValue(auth)}>
      <RouterProvider router={router} />
    </AuthContext.Provider>,
  );
  return { redirectToLanding, router };
}

describe("IndexRedirect", () => {
  it("세션 확인 중(loading)에는 어디로도 이동하지 않는다", () => {
    const { redirectToLanding, router } = renderIndex({ status: "loading" });

    expect(screen.getByText("세션 확인 중")).toBeInTheDocument();
    expect(redirectToLanding).not.toHaveBeenCalled();
    expect(router.state.location.pathname).toBe("/");
  });

  it("비로그인 방문자는 랜딩(/home.html)으로 보낸다", () => {
    const { redirectToLanding, router } = renderIndex({ status: "unauthenticated" });

    expect(redirectToLanding).toHaveBeenCalledTimes(1);
    expect(redirectToLanding).toHaveBeenCalledWith("/home.html");
    expect(router.state.location.pathname).toBe("/");
  });

  it("설치 PWA(standalone)의 비로그인 방문자는 랜딩 대신 /login으로 보낸다", async () => {
    const { redirectToLanding, router } = renderIndex(
      { status: "unauthenticated" },
      { standalone: true },
    );

    expect(await screen.findByText("LoginPage")).toBeInTheDocument();
    expect(redirectToLanding).not.toHaveBeenCalled();
    expect(router.state.historyAction).toBe("REPLACE");
  });

  it("인증 콜백 주소(만료된 재설정 링크·실패한 OAuth)로 돌아온 비로그인은 랜딩 대신 /login으로 보낸다", async () => {
    const { redirectToLanding } = renderIndex(
      { status: "unauthenticated" },
      { authCallback: true },
    );

    expect(await screen.findByText("LoginPage")).toBeInTheDocument();
    expect(redirectToLanding).not.toHaveBeenCalled();
  });

  it("로그인 사용자(학년 설정됨)는 /solve/pencilcanvas로 보낸다", async () => {
    const session = createFakeSession({ user_metadata: { grade: "M1" } });
    const { redirectToLanding } = renderIndex({ status: "authenticated", user: session.user });

    expect(await screen.findByText("SolvePage")).toBeInTheDocument();
    expect(redirectToLanding).not.toHaveBeenCalled();
  });

  it("로그인 사용자(학년 미설정)는 /grade-setup으로 보낸다", async () => {
    const session = createFakeSession();
    renderIndex({ status: "authenticated", user: session.user });

    expect(await screen.findByText("GradeSetupPage")).toBeInTheDocument();
  });

  it("비밀번호 재설정(recovery) 세션은 /login으로 보낸다", async () => {
    const session = createFakeSession({ user_metadata: { grade: "M1" } });
    const { redirectToLanding } = renderIndex({
      status: "authenticated",
      user: session.user,
      isPasswordRecovery: true,
    });

    expect(await screen.findByText("LoginPage")).toBeInTheDocument();
    expect(redirectToLanding).not.toHaveBeenCalled();
  });
});
