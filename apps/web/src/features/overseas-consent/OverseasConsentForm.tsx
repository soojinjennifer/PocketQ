import { useEffect, useId, useRef } from "react";
import { useNavigate } from "react-router";
import type { OverseasTransferBundle } from "validation";
import { OVERSEAS_CONSENT_ROWS } from "../../shared/lib/legal/overseasTransferCopy";
import { Badge } from "../../shared/ui/badge/Badge";
import { Button } from "../../shared/ui/button/Button";
import { PanelCard } from "../../shared/ui/card/PanelCard";
import {
  ConsentChecklist,
  type ConsentChecklistRow,
} from "../../shared/ui/consent-checklist/ConsentChecklist";
import { InlineAlert } from "../../shared/ui/inline-alert/InlineAlert";
import { NoticeBox } from "../../shared/ui/notice-box/NoticeBox";
import { OverseasTransferTable } from "../../shared/ui/overseas-transfer-table/OverseasTransferTable";
import { SUBHEADLINE, SUBHEADLINE_SEMIBOLD } from "../../shared/ui/page-shell/layoutStyles";
import { ScreenTitle } from "../../shared/ui/screen-title/ScreenTitle";
import { Spinner } from "../../shared/ui/spinner/Spinner";
import {
  SECONDARY_LINK_STYLE,
  STANDALONE_TEXT_LINK_STYLE,
} from "../../shared/ui/text-link/textLinkStyle";
import { OVERSEAS_CONSENT_COPY } from "./overseasConsentCopy";
import type { OverseasConsentReturn } from "./overseasConsentReturn";
import { useOverseasConsent } from "./useOverseasConsent";
import { useOverseasConsentStatus } from "./useOverseasConsentStatus";

function checklistRow(
  row: (typeof OVERSEAS_CONSENT_ROWS)[number],
): ConsentChecklistRow<OverseasTransferBundle> {
  return { key: row.key, label: row.label, requirement: "none", description: row.refusal };
}

/**
 * 기존 회원 국외 이전 동의 카드(`/consent/overseas`). 결정 필요: Figma 프레임 없음 — 가입 동의 게이트(AUTH-G1)의 카드 구성을 따른다
 * (`PanelCard form` → 제목·설명 → 안내 상자 → 표 → 동의 행 → 오류 → 주 버튼 → 보조 링크). 미리 체크하지 않는다.
 * - 이미 동의한 묶음(P3-4)은 체크 행 대신 "이미 동의한 항목" + `Badge` "동의함"으로 보인다(다시 고르지 않는다). 상태를 읽는 동안은 Spinner,
 *   읽지 못하면 두 묶음 모두 고를 수 있다(같은 동의를 다시 남겨도 해가 없다). 둘 다 동의했으면 고를 것 없이 돌아가기만 둔다.
 * - 저장하면 같은 카드 자리에 저장 결과(`OverseasConsentResult`)를 보여 주고 초점을 결과 제목으로 옮긴다.
 * - 결과 버튼·"나중에"는 온 곳(`returnTo` — 관리 화면·풀이 화면, 없으면 마이페이지)으로 돌아간다.
 */
export function OverseasConsentForm({ returnTo }: { returnTo: OverseasConsentReturn }) {
  const navigate = useNavigate();
  const { selection, setSelection, hasSelection, isSaving, errorMessage, saved, submit } =
    useOverseasConsent();
  const { state: statusState } = useOverseasConsentStatus();
  const hintId = useId();
  const copy = OVERSEAS_CONSENT_COPY;
  const goBack = () => void navigate(returnTo.to);
  const backLabel = copy.backTo(returnTo.label);

  if (saved) return <OverseasConsentResult saved={saved} backLabel={backLabel} onBack={goBack} />;

  const agreed = statusState.kind === "ready" ? statusState.status : null;
  const agreedRows = OVERSEAS_CONSENT_ROWS.filter((row) => agreed?.[row.key] === "agreed");
  const openRows = OVERSEAS_CONSENT_ROWS.filter((row) => agreed?.[row.key] !== "agreed").map(
    checklistRow,
  );
  const allAgreed = openRows.length === 0;

  return (
    <PanelCard variant="form" as="section" aria-busy={statusState.kind === "loading"}>
      <ScreenTitle as="h2" title={copy.cardTitle} description={copy.description} />
      <NoticeBox>
        {copy.notice.map((line) => (
          <p key={line}>{line}</p>
        ))}
      </NoticeBox>
      <OverseasTransferTable />
      <a
        href={copy.privacyHref}
        target="_blank"
        rel="noopener noreferrer"
        className={STANDALONE_TEXT_LINK_STYLE}
      >
        {copy.privacyLinkLabel}
        <span className="sr-only"> (새 탭)</span>
      </a>
      {statusState.kind === "loading" ? (
        <div className="flex justify-center">
          <Spinner label={copy.loading} />
        </div>
      ) : (
        <>
          {agreedRows.length > 0 ? (
            <div className="flex flex-col gap-2">
              <p className={SUBHEADLINE_SEMIBOLD}>
                {allAgreed ? copy.allAgreedTitle : copy.alreadyAgreedHeading}
              </p>
              <ul className="flex flex-col gap-2">
                {agreedRows.map((row) => (
                  <li
                    key={row.key}
                    className={`text-label-primary ${SUBHEADLINE} flex flex-wrap items-center gap-2 break-keep`}
                  >
                    <span>{row.label}</span>
                    <Badge variant="tint-green" size="pill">
                      {copy.alreadyAgreedBadge}
                    </Badge>
                  </li>
                ))}
              </ul>
              {allAgreed ? (
                <p className={`text-label-secondary ${SUBHEADLINE}`}>{copy.allAgreedDescription}</p>
              ) : null}
            </div>
          ) : null}
          {allAgreed ? (
            <Button type="button" variant="primary" onClick={goBack}>
              {backLabel}
            </Button>
          ) : (
            <>
              <ConsentChecklist
                rows={openRows}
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
            </>
          )}
        </>
      )}
      {allAgreed && statusState.kind !== "loading" ? null : (
        <div className="flex justify-center">
          <button
            type="button"
            className={SECONDARY_LINK_STYLE}
            disabled={isSaving}
            onClick={goBack}
          >
            {copy.later}
          </button>
        </div>
      )}
    </PanelCard>
  );
}

/**
 * 저장 결과. 저장 버튼이 사라지며 초점이 body로 빠지지 않게, 마운트 시 결과 제목(`tabIndex=-1`)으로 초점을 옮긴다
 * (보호자 결과 `GuardianResultView focusOnMount`와 같은 방식). 새로 마운트되는 노드라 `aria-live`는 쓰지 않는다 — 초점 이동이 제목을 읽어 준다.
 */
function OverseasConsentResult({
  saved,
  backLabel,
  onBack,
}: {
  saved: readonly OverseasTransferBundle[];
  backLabel: string;
  onBack: () => void;
}) {
  const titleId = useId();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const copy = OVERSEAS_CONSENT_COPY;

  useEffect(() => {
    titleRef.current?.focus();
  }, []);

  return (
    <PanelCard variant="form" as="section" aria-labelledby={titleId}>
      <ScreenTitle
        as="h2"
        id={titleId}
        title={copy.savedTitle}
        description={copy.savedDescription}
        headingRef={titleRef}
      />
      <ul className={`text-label-primary ${SUBHEADLINE} flex list-disc flex-col gap-1 pl-5`}>
        {OVERSEAS_CONSENT_ROWS.filter((row) => saved.includes(row.key)).map((row) => (
          <li key={row.key}>{row.label}</li>
        ))}
      </ul>
      <Button type="button" variant="primary" onClick={onBack}>
        {backLabel}
      </Button>
    </PanelCard>
  );
}
