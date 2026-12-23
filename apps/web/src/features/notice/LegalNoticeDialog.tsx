import { useId } from "react";
import { Button } from "../../shared/ui/button/Button";
import { MenuRow } from "../../shared/ui/menu-row/MenuRow";
import { NoticeBox } from "../../shared/ui/notice-box/NoticeBox";
import { FOOTNOTE } from "../../shared/ui/page-shell/layoutStyles";
import { PanelDialog } from "../../shared/ui/panel-dialog/PanelDialog";
import type { ActiveLegalNotice } from "./selectActiveNotice";

interface LegalNoticeDialogProps {
  active: ActiveLegalNotice;
  onAcknowledge: () => void;
}

/**
 * Body(17/22) secondary — 팝업 부제. `SubscriptionRequiredModal` 부제와 같은 조합(공유 상수 없음, 2회째 — 결정 필요 목록 참고).
 */
const DIALOG_SUBTITLE = "text-label-secondary text-[17px] leading-[22px] break-keep";

/**
 * 약관·처리방침 개정 고지 팝업(NOTICE-1A, Figma 카드 `595:1268` — Solve `595:1253`·마이페이지 `595:1310`).
 * `PanelDialog` 무-X 변형(X·Escape·배경 클릭으로 닫히지 않음, DN-8), 위에서부터 제목(Title 2) → 부제(Body) → 안내 상자(`NoticeBox`)
 * → 문서 링크 `MenuRow`(새 탭) → Footnote → `Button primary` "확인했어요". 대화상자 설명은 부제 + 안내 상자(스크린리더가
 * 버튼으로 바로 가도 내용을 읽는다). 배경 `inert`: Solve는 `ModalScope`가, 마이페이지는 페이지가 맡는다.
 */
export function LegalNoticeDialog({ active, onAcknowledge }: LegalNoticeDialogProps) {
  const subtitleId = useId();
  const boxId = useId();
  const { notice, phase } = active;
  return (
    <PanelDialog title={notice.title} describedBy={`${subtitleId} ${boxId}`} initialFocus="heading">
      <p id={subtitleId} className={DIALOG_SUBTITLE}>
        {notice.subtitle[phase]}
      </p>
      <div id={boxId}>
        <NoticeBox>
          {/* 번호를 글 바깥(왼쪽)에 두어 줄이 바뀌어도 문장 시작이 한 줄로 맞는다. */}
          <ol className="flex list-outside list-decimal flex-col gap-2 pl-5">
            {notice.boxLines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ol>
        </NoticeBox>
      </div>
      <div>
        {notice.links.map((link) => (
          <MenuRow key={link.href} label={link.label} href={link.href} />
        ))}
      </div>
      <p className={`${FOOTNOTE} break-keep`}>링크는 새 탭에서 열립니다.</p>
      <Button variant="primary" onClick={onAcknowledge}>
        확인했어요
      </Button>
    </PanelDialog>
  );
}
