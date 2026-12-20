// 로컬 캡처용 임시 미리보기(커밋하지 않음). 실제 /billing/subscribe의 checkout 단계와 같은 컴포넌트에 결제가 열린 상태의 예시 응답을 넣는다.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import type { CheckoutPreviewOpen } from "shared-types";
import { CheckoutStep } from "./src/features/billing/CheckoutStep";
import { SubscribePlanCard } from "./src/features/billing/SubscribePlanCard";
import { AppPageShell } from "./src/shared/ui/page-shell/AppPageShell";
import { PLAN_CHECKOUT_COLUMNS } from "./src/shared/ui/page-shell/layoutStyles";
import { TitledPage } from "./src/shared/ui/page-shell/TitledPage";
import "./src/shared/styles/tokens.css";
import "./src/shared/styles/theme.css";
import "./src/shared/styles/global.css";
import "./src/shared/styles/safe-area.css";
import "./src/shared/styles/textures.css";


// 이용 상태(/api/billing/status)만 예시 응답으로 돌려준다 — 체험이 끝난 회원이 구독 신청 화면에 온 상태.
const realFetch = window.fetch.bind(window);
window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.includes("/api/billing/status")) {
    return Promise.resolve(
      new Response(JSON.stringify({ entitlement: "expired", canUseAi: false, notice: null }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
  }
  return realFetch(input, init);
};

const preview: CheckoutPreviewOpen = {
  available: true,
  blocker: null,
  ageDeclaration: "adult_19_plus",
  plan: { id: "basic_monthly", name: "Basic", amount: 27000, interval: "month" },
  todayAmount: 27000,
  nextBillingDate: "2027-01-30",
  anchorDay: 30,
  termsVersion: "v1.2",
  refundPolicyVersion: "v1.2",
  refundNotice:
    "결제일부터 7일 이내에 그 회차의 Basic으로 AI 결과를 한 번도 받지 않았다면 전액 환불돼요. 그 밖에는 남은 기간만큼 환불돼요.",
  refundPolicyUrl: "/terms-v1.2.html",
  freeAccessNotice: { willForfeit: false, freeAccessEndAt: null, message: null },
  retry: null,
  otherProvider: null,
};

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <MemoryRouter initialEntries={["/billing/subscribe"]}>
      <AppPageShell header="back" back={{ to: "/settings", label: "설정" }} align="top">
        <TitledPage title="구독 결제" sectionTitle="구독 관리" width="checkout">
          <div className={PLAN_CHECKOUT_COLUMNS}>
            <SubscribePlanCard preview={preview} />
            <CheckoutStep preview={preview} onStepChanged={() => undefined} />
          </div>
        </TitledPage>
      </AppPageShell>
    </MemoryRouter>
  </StrictMode>,
);
