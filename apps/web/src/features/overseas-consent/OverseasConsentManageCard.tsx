import { Link } from "react-router";
import { OVERSEAS_PRIVACY_HREF } from "../../shared/lib/legal/overseasTransferCopy";
import { Badge } from "../../shared/ui/badge/Badge";
import { Button } from "../../shared/ui/button/Button";
import { PanelCard } from "../../shared/ui/card/PanelCard";
import { ChoiceSection } from "../../shared/ui/choice-section/ChoiceSection";
import { InlineAlert } from "../../shared/ui/inline-alert/InlineAlert";
import { NoticeBox } from "../../shared/ui/notice-box/NoticeBox";
import { OverseasTransferTable } from "../../shared/ui/overseas-transfer-table/OverseasTransferTable";
import { FOOTNOTE, PILL_TOUCH, SUBHEADLINE } from "../../shared/ui/page-shell/layoutStyles";
import { ScreenTitle } from "../../shared/ui/screen-title/ScreenTitle";
import { Spinner } from "../../shared/ui/spinner/Spinner";
import { STANDALONE_TEXT_LINK_STYLE } from "../../shared/ui/text-link/textLinkStyle";
import { OVERSEAS_MANAGE_COPY } from "./overseasConsentManageCopy";
import type { OverseasBundleState } from "./overseasConsentStatus";
import { OVERSEAS_CONSENT_MANAGE_RETURN, overseasConsentHref } from "./overseasConsentReturn";
import type { OverseasConsentManage } from "./useOverseasConsentManage";

/** 묶음 상태 표시 — 동의함은 `Badge tint-green`, 그 밖은 Badge 없이 Footnote(오류 톤 `tint-red`를 쓰지 않는다). */
function BundleStatus({ state }: { state: OverseasBundleState }) {
  const copy = OVERSEAS_MANAGE_COPY;
  if (state === "agreed") {
    return (
      <Badge variant="tint-green" size="pill">
        {copy.statusAgreed}
      </Badge>
    );
  }
  return (
    <span className={FOOTNOTE}>
      {state === "not_agreed" ? copy.statusNotAgreed : copy.statusNone}
    </span>
  );
}

function GoAgreeLink() {
  return (
    <Link
      to={overseasConsentHref(OVERSEAS_CONSENT_MANAGE_RETURN)}
      className={STANDALONE_TEXT_LINK_STYLE}
    >
      {OVERSEAS_MANAGE_COPY.goAgree}
    </Link>
  );
}

/**
 * 해외 서버 이용 동의 관리 카드(정책 2026-12 P1b). `/consent/overseas`와 같은 틀(`PanelCard form` → 제목·설명 → 표 → 방침 링크)에
 * 묶음 섹션 두 개(`ChoiceSection`)를 둔다. 순서는 덜 파괴적인 AI 처리가 먼저, 계정 삭제로 이어지는 서버 저장이 나중(X-3 권장안).
 * - 불러오는 중: 표·설명은 바로 보이고 묶음 자리에 Spinner, 카드 `aria-busy`.
 * - 실패: 묶음 대신 오류 + "다시 시도"(상태를 모르면 철회 버튼을 보이지 않는다).
 * - AI 철회 중: AI 버튼 `aria-busy`, 서버 저장 버튼도 비활성. 성공 문구는 `role="status"` 한 곳, 실패는 `InlineAlert`.
 * - 서버 저장 묶음: 상태와 관계없이 삭제 버튼을 둔다(기록 없는 기존 회원도 저장을 거부할 수 있다 — 그때 라벨은 "동의하지 않고 계정 삭제", P3-3).
 * - AI 처리 묶음: 동의함이면 "철회하기", 동의하지 않음·기록 없음이면 "동의하러 가기"(`/consent/overseas`, 저장 뒤 이 화면으로 돌아온다).
 * 결정 필요: Figma 프레임 없음(X-1). 문구 초안 — 오너·법률 검토 대기.
 */
export function OverseasConsentManageCard({ manage }: { manage: OverseasConsentManage }) {
  const { status, ai, storage } = manage;
  const copy = OVERSEAS_MANAGE_COPY;
  const loading = status.state.kind === "loading";

  return (
    <PanelCard variant="form" as="section" aria-busy={loading}>
      <ScreenTitle as="h2" title={copy.cardTitle} description={copy.description} />
      <OverseasTransferTable />
      <a
        href={OVERSEAS_PRIVACY_HREF}
        target="_blank"
        rel="noopener noreferrer"
        className={STANDALONE_TEXT_LINK_STYLE}
      >
        {copy.privacyLinkLabel} <span className="sr-only">(새 탭)</span>
      </a>
      <NoticeBox>
        <p>{copy.effectNotice}</p>
      </NoticeBox>

      {status.state.kind === "loading" ? (
        <div className="flex justify-center">
          <Spinner label={copy.loading} />
        </div>
      ) : status.state.kind === "error" ? (
        <>
          <InlineAlert message={copy.loadFailed} />
          <Button
            variant="pill-glass"
            className={`${PILL_TOUCH} self-start`}
            onClick={status.reload}
          >
            {copy.retry}
          </Button>
        </>
      ) : (
        <div className="flex flex-col">
          <ChoiceSection
            title={copy.aiTitle}
            lines={[copy.aiEffect]}
            status={<BundleStatus state={status.state.status.ai_processing} />}
            headingRef={ai.headingRef}
            actionRef={ai.actionRef}
            {...(status.state.status.ai_processing === "agreed"
              ? { actionLabel: copy.aiAction, onSelect: ai.requestWithdraw, busy: ai.busy }
              : { action: <GoAgreeLink /> })}
          />
          <ChoiceSection
            title={copy.storageTitle}
            lines={[copy.storageEffect]}
            status={<BundleStatus state={status.state.status.storage} />}
            actionLabel={
              status.state.status.storage === "none"
                ? copy.storageActionNoRecord
                : copy.storageAction
            }
            onSelect={() => void storage.open()}
            disabled={ai.busy}
          />
        </div>
      )}

      <p
        role="status"
        aria-live="polite"
        className={`text-label-primary ${SUBHEADLINE} empty:hidden`}
      >
        {ai.announcement ?? ""}
      </p>
      <InlineAlert message={ai.errorMessage} />
    </PanelCard>
  );
}
