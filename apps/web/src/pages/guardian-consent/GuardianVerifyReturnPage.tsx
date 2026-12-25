import { useId } from "react";
import { useIdentityReturn, type IdentityReturnState } from "../../features/guardian-consent/useIdentityReturn";
import { PanelCard } from "../../shared/ui/card/PanelCard";
import { LoadingMark } from "../../shared/ui/loading-mark/LoadingMark";
import { FLOW_CARD } from "../../shared/ui/page-shell/layoutStyles";
import { PublicPageShell } from "../../shared/ui/page-shell/PublicPageShell";
import { ScreenTitle } from "../../shared/ui/screen-title/ScreenTitle";

const COPY: Record<Exclude<IdentityReturnState, "checking">, { title: string; description: string }> = {
  verified: { title: "본인확인을 마쳤어요", description: "메일의 링크를 다시 열어 동의를 이어가 주세요." },
  failed: { title: "본인확인을 확인하지 못했어요", description: "메일의 링크를 다시 열어 다시 시도해 주세요." },
  notAdult: { title: "본인확인을 확인하지 못했어요", description: "만 19세 이상 보호자만 동의할 수 있어요." },
};

/**
 * `/guardian-consent/verify-return`(로그인 없음, ViewportGuard 밖) — 휴대폰 본인인증이 돌아오는 화면(Figma 6R-1 `628:1977`,
 * 6R-2 `628:1989`, 6R-3 `628:1999`). 주소에 동의 토큰이 없어(D3) 메일 링크를 다시 열도록 안내한다.
 */
export function GuardianVerifyReturnPage() {
  const state = useIdentityReturn();
  const titleId = useId();
  return (
    <PublicPageShell align="center">
      {state === "checking" ? (
        <LoadingMark label="본인확인 결과를 확인하고 있어요" />
      ) : (
        <PanelCard variant="form" as="section" aria-labelledby={titleId} className={FLOW_CARD}>
          <div role="status">
            <ScreenTitle id={titleId} title={COPY[state].title} description={COPY[state].description} />
          </div>
        </PanelCard>
      )}
    </PublicPageShell>
  );
}
