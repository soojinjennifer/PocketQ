import { Outlet, type RouteObject } from "react-router";
import { ProtectedRoute } from "../features/auth/ProtectedRoute";
import { PublicOnlyRoute } from "../features/auth/PublicOnlyRoute";
import { CameraPreviewGuard } from "../features/problem-input/CameraPreviewGuard";
import { RequireProblemInputGuard } from "../features/problem-input/RequireProblemInputGuard";
import { CameraCapturePage } from "../pages/camera/CameraCapturePage";
import { CameraPreviewPage } from "../pages/camera/preview/CameraPreviewPage";
import { GradeSetupPage } from "../pages/grade-setup/GradeSetupPage";
import { LoginPage } from "../pages/login/LoginPage";
import { MyPage } from "../pages/mypage/MyPage";
import { NotFoundPage } from "../pages/not-found/NotFoundPage";
import { RegisterPage } from "../pages/register/RegisterPage";
import { SolveLandscapePage } from "../pages/solve/landscape/SolveLandscapePage";
import { SolvePencilcanvasPage } from "../pages/solve/pencilcanvas/SolvePencilcanvasPage";
import { CardChangeReturnPage } from "../pages/billing/CardChangeReturnPage";
import { CheckoutReturnPage } from "../pages/billing/CheckoutReturnPage";
import { CreditChargePage } from "../pages/billing/CreditChargePage";
import { CreditHistoryPage } from "../pages/billing/CreditHistoryPage";
import { CreditCheckoutReturnPage } from "../pages/billing/CreditCheckoutReturnPage";
import { CreditsOpenGate } from "../features/billing/credits/CreditsOpenGate";
import { ManageSubscriptionPage } from "../pages/billing/ManageSubscriptionPage";
import { PaymentHistoryPage } from "../pages/billing/PaymentHistoryPage";
import { SubscribePage } from "../pages/billing/SubscribePage";
import { GuardianConsentPage } from "../pages/guardian-consent/GuardianConsentPage";
import { GuardianRevokePage } from "../pages/guardian-consent/GuardianRevokePage";
import { GuardianVerifyReturnPage } from "../pages/guardian-consent/GuardianVerifyReturnPage";
import { SettingsPage } from "../pages/settings/SettingsPage";
import { OverseasConsentPage } from "../pages/consent/OverseasConsentPage";
import { OverseasConsentManagePage } from "../pages/consent/OverseasConsentManagePage";
import { ViewportGuard } from "../shared/ui/viewport-guard/ViewportGuard";
import { IndexRedirect } from "./IndexRedirect";
import { ProblemInputRoute } from "./ProblemInputRoute";

/**
 * 앱 화면(iPad 가로 전용 안내 대상). 경로 없는 레이아웃 라우트 `<ViewportGuard><Outlet/></ViewportGuard>`가 감싼다(결제 Phase 2 F1·Q-O2).
 */
const appRoutes: RouteObject[] = [
  {
    path: "/",
    element: <IndexRedirect />,
  },
  {
    path: "/login",
    element: (
      <PublicOnlyRoute>
        <LoginPage />
      </PublicOnlyRoute>
    ),
  },
  {
    path: "/register",
    element: (
      <PublicOnlyRoute>
        <RegisterPage />
      </PublicOnlyRoute>
    ),
  },
  {
    path: "/grade-setup",
    element: (
      <ProtectedRoute>
        <GradeSetupPage />
      </ProtectedRoute>
    ),
  },
  {
    path: "/mypage",
    element: (
      <ProtectedRoute>
        <MyPage />
      </ProtectedRoute>
    ),
  },
  // 기존 회원 국외 이전 동의(12/22 안내 메일 링크, POLICY §9). 로그인 필요 — 비로그인이면 로그인 화면으로 간다.
  {
    path: "/consent/overseas",
    element: (
      <ProtectedRoute>
        <OverseasConsentPage />
      </ProtectedRoute>
    ),
  },
  // 결제 Phase 2 — 설정·구독 신청·카드 등록 복귀(L1 §4.2·§4.3). 복귀 화면은 비로그인이면 로그인 후 같은 URL로 돌아온다(F7).
  {
    path: "/settings",
    element: (
      <ProtectedRoute>
        <SettingsPage />
      </ProtectedRoute>
    ),
  },
  // 해외 서버 이용 동의 관리·철회(정책 2026-12 P1b). AI 처리 철회 / 서버 저장 철회(= 계정 삭제, 막힘은 결제 기간·App Store 구독·첫 결제 처리 중만).
  {
    path: "/settings/overseas-consent",
    element: (
      <ProtectedRoute>
        <OverseasConsentManagePage />
      </ProtectedRoute>
    ),
  },
  {
    path: "/billing/subscribe",
    element: (
      <ProtectedRoute>
        <SubscribePage />
      </ProtectedRoute>
    ),
  },
  {
    path: "/billing/checkout/success",
    element: (
      <ProtectedRoute>
        <CheckoutReturnPage mode="success" />
      </ProtectedRoute>
    ),
  },
  {
    path: "/billing/checkout/fail",
    element: (
      <ProtectedRoute>
        <CheckoutReturnPage mode="fail" />
      </ProtectedRoute>
    ),
  },
  // 결제 Phase 3-1 — 구독 관리(8A~8F)·결제 내역(BILL-11)·카드 변경 복귀. 복귀 화면은 `/billing/` 접두사라 비로그인이면 로그인 후 같은 URL(F7).
  {
    path: "/billing/manage",
    element: (
      <ProtectedRoute>
        <ManageSubscriptionPage />
      </ProtectedRoute>
    ),
  },
  {
    path: "/billing/payments",
    element: (
      <ProtectedRoute>
        <PaymentHistoryPage />
      </ProtectedRoute>
    ),
  },
  {
    path: "/billing/card/success",
    element: (
      <ProtectedRoute>
        <CardChangeReturnPage mode="success" />
      </ProtectedRoute>
    ),
  },
  {
    path: "/billing/card/fail",
    element: (
      <ProtectedRoute>
        <CardChangeReturnPage mode="fail" />
      </ProtectedRoute>
    ),
  },
  // 선불 크레딧 충전 C4 — 12B 충전(게이트: 닫혀 있으면 없는 페이지와 같은 화면, D-W1) / 12C 결제창 복귀(게이트 없음 — 결제 도중
  // 스위치가 닫히면 서버 403 → 실패 팝업). 복귀 화면은 `/billing/` 접두사라 비로그인이면 로그인 후 같은 URL(F7).
  {
    path: "/billing/credits",
    element: (
      <ProtectedRoute>
        <CreditsOpenGate fallback={<NotFoundPage />}>
          <CreditChargePage />
        </CreditsOpenGate>
      </ProtectedRoute>
    ),
  },
  // 크레딧 사용 내역(11B). 게이트 없음 — 판매가 닫혀 있어도 이미 받은 크레딧의 내역은 본다(서버도 게이트 없음).
  {
    path: "/billing/credits/history",
    element: (
      <ProtectedRoute>
        <CreditHistoryPage />
      </ProtectedRoute>
    ),
  },
  {
    path: "/billing/credits/success",
    element: (
      <ProtectedRoute>
        <CreditCheckoutReturnPage mode="success" />
      </ProtectedRoute>
    ),
  },
  {
    path: "/billing/credits/fail",
    element: (
      <ProtectedRoute>
        <CreditCheckoutReturnPage mode="fail" />
      </ProtectedRoute>
    ),
  },
  {
    // `/solve/pencilcanvas`, `/solve/landscape`, `/camera`, `/camera/preview` 4개 라우트가
    // `ProblemInputProvider`(사진 Blob/필기 획/제출 상태)를 공유하는 하나의 레이아웃 라우트.
    element: (
      <ProtectedRoute>
        <ProblemInputRoute />
      </ProtectedRoute>
    ),
    children: [
      {
        path: "/solve/pencilcanvas",
        element: <SolvePencilcanvasPage />,
      },
      {
        path: "/solve/landscape",
        element: (
          <RequireProblemInputGuard>
            <SolveLandscapePage />
          </RequireProblemInputGuard>
        ),
      },
      {
        path: "/camera",
        element: <CameraCapturePage />,
      },
      {
        path: "/camera/preview",
        element: (
          <CameraPreviewGuard>
            <CameraPreviewPage />
          </CameraPreviewGuard>
        ),
      },
    ],
  },
  // 개발 전용 도형 미리보기(`docs/FIGURE_DESIGN.md` §13). 운영 빌드에서는 조건이 false로 치환돼
  // 동적 import까지 통째로 제거된다(fixture가 운영 번들에 들어가지 않음). `*`보다 앞에 둔다.
  ...(import.meta.env.DEV
    ? [
        {
          path: "/dev/figures",
          lazy: async () => {
            const { FigurePreviewPage } = await import("../pages/dev/figures/FigurePreviewPage");
            return { Component: FigurePreviewPage };
          },
        } satisfies RouteObject,
      ]
    : []),
  {
    path: "*",
    element: <NotFoundPage />,
  },
];

/**
 * 확정 라우트 트리(단일 소스). `router.tsx`(브라우저 실행)와 테스트(메모리 라우터)가
 * 동일한 이 배열을 공유해 라우트 정의가 중복되지 않게 한다.
 *
 * 보호자 동의·철회 화면만 ViewportGuard 바깥 형제다 — 보호자는 휴대폰으로 메일 링크를 연다(Q-O2). 로그인 없이 토큰으로 연다.
 */
export const routeConfig: RouteObject[] = [
  {
    element: (
      <ViewportGuard>
        <Outlet />
      </ViewportGuard>
    ),
    children: appRoutes,
  },
  // 고정 주소가 `:token`보다 먼저 맞는다(React Router 순위). 동의 토큰은 43자라 이 이름과 겹치지 않는다.
  { path: "/guardian-consent/verify-return", element: <GuardianVerifyReturnPage /> },
  { path: "/guardian-consent/:token", element: <GuardianConsentPage /> },
  { path: "/guardian-consent/revoke/:token", element: <GuardianRevokePage /> },
];
