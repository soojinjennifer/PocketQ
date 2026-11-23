import { RouterProvider } from "react-router/dom";
import { AuthProvider } from "../features/auth/AuthProvider";
import { router } from "./router";

/** ViewportGuard는 라우트 트리의 레이아웃 라우트로 옮겼다(`routes.tsx`, 결제 Phase 2 F1 — 보호자 화면만 제외). */
export function App() {
  return (
    <AuthProvider>
      <RouterProvider router={router} />
    </AuthProvider>
  );
}
