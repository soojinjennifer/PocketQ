import { useEffect, useId, useRef } from "react";
import { useNavigate } from "react-router";
import { Button } from "../../shared/ui/button/Button";
import { PanelCard } from "../../shared/ui/card/PanelCard";
import { ConsentChecklist, type ConsentChecklistRow } from "../../shared/ui/consent-checklist/ConsentChecklist";
import { InlineAlert } from "../../shared/ui/inline-alert/InlineAlert";
import { NoticeBox } from "../../shared/ui/notice-box/NoticeBox";
import { SUBHEADLINE } from "../../shared/ui/page-shell/layoutStyles";
import { ScreenTitle } from "../../shared/ui/screen-title/ScreenTitle";
import { SECONDARY_LINK_STYLE, STANDALONE_TEXT_LINK_STYLE } from "../../shared/ui/text-link/textLinkStyle";
import type { OverseasTransferBundle } from "validation";
import { OVERSEAS_CONSENT_ROWS } from "../../shared/lib/legal/overseasTransferCopy";
import { OverseasTransferTable } from "../../shared/ui/overseas-transfer-table/OverseasTransferTable";
import { OVERSEAS_CONSENT_COPY } from "./overseasConsentCopy";
import { useOverseasConsent } from "./useOverseasConsent";

const CHECKLIST_ROWS: readonly ConsentChecklistRow<OverseasTransferBundle>[] = OVERSEAS_CONSENT_ROWS.map((row) => ({
  key: row.key,
  label: row.label,
  requirement: "none",
  description: row.refusal,
}));

/**
 * 기존 회원 국외 이전 동의 카드(`/consent/overseas`). 결정 필요: Figma 프레임 없음 — 가입 동의 게이트(AUTH-G1)의 카드 구성을 따른다
 * (`PanelCard form` → 제목·설명 → 안내 상자 → 표 → 동의 행 → 오류 → 주 버튼 → 보조 링크). 미리 체크하지 않는다.
 * 저장하면 같은 카드 자리에 저장 결과(`OverseasConsentResult`)를 보여 주고 초점을 결과 제목으로 옮긴다.
 */
export function OverseasConsentForm() {
  const navigate = useNavigate();
  const { selection, setSelection, hasSelection, isSaving, errorMessage, saved, submit } = useOverseasConsent();
  const hintId = useId();
  const copy = OVERSEAS_CONSENT_COPY;

  if (saved) return <OverseasConsentResult saved={saved} onBack={() => void navigate("/mypage")} />;

  return (
    <PanelCard variant="form" as="section">
      <ScreenTitle as="h2" title={copy.cardTitle} description={copy.description} />
      <NoticeBox>
        {copy.notice.map((line) => (
          <p key={line}>{line}</p>
        ))}
      </NoticeBox>
      <OverseasTransferTable />
      <a href={copy.privacyHref} target="_blank" rel="noopener noreferrer" className={STANDALONE_TEXT_LINK_STYLE}>
        {copy.privacyLinkLabel}
        <span className="sr-only"> (새 탭)</span>
      </a>
      <ConsentChecklist
        rows={CHECKLIST_ROWS}
        value={selection}
        onChange={setSelection}
        legend={copy.legend}
        variant="plain"
        disabled={isSaving}
        hintId={hintId}
        hintText={copy.noneSelected}
      />
      <InlineAlert message={errorMessage} />
      <Button
        type="button"
        variant="primary"
        disabled={isSaving || !hasSelection}
        aria-busy={isSaving}
        aria-describedby={hasSelection ? undefined : hintId}
        onClick={() => void submit()}
      >
        {copy.submit}
      </Button>
      <div className="flex justify-center">
        <button type="button" className={SECONDARY_LINK_STYLE} disabled={isSaving} onClick={() => void navigate("/mypage")}>
          {copy.later}
        </button>
      </div>
    </PanelCard>
  );
}

/**
 * 저장 결과. 저장 버튼이 사라지며 초점이 body로 빠지지 않게, 마운트 시 결과 제목(`tabIndex=-1`)으로 초점을 옮긴다
 * (보호자 결과 `GuardianResultView focusOnMount`와 같은 방식). 새로 마운트되는 노드라 `aria-live`는 쓰지 않는다 — 초점 이동이 제목을 읽어 준다.
 */
function OverseasConsentResult({ saved, onBack }: { saved: readonly OverseasTransferBundle[]; onBack: () => void }) {
  const titleId = useId();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const copy = OVERSEAS_CONSENT_COPY;

  useEffect(() => {
    titleRef.current?.focus();
  }, []);

  return (
    <PanelCard variant="form" as="section" aria-labelledby={titleId}>
      <ScreenTitle as="h2" id={titleId} title={copy.savedTitle} description={copy.savedDescription} headingRef={titleRef} />
      <ul className={`text-label-primary ${SUBHEADLINE} flex list-disc flex-col gap-1 pl-5`}>
        {OVERSEAS_CONSENT_ROWS.filter((row) => saved.includes(row.key)).map((row) => (
          <li key={row.key}>{row.label}</li>
        ))}
      </ul>
      <Button type="button" variant="primary" onClick={onBack}>
        {copy.backToMyPage}
      </Button>
    </PanelCard>
  );
}
