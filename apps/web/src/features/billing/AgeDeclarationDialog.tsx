import { useCallback, useEffect, useId, useRef } from "react";
import { useNavigate } from "react-router";
import type { AgeDeclaration } from "shared-types";
import { postAgeDeclaration } from "../../shared/api/billingCheckout";
import { PanelDialog } from "../../shared/ui/panel-dialog/PanelDialog";
import { SCREEN_DESCRIPTION_STYLE } from "../../shared/ui/screen-title/ScreenTitle";
import { AGE_DECLARATION_DESCRIPTION, AGE_DECLARATION_TITLE } from "./ageDeclarationCopy";
import { AgeDeclarationFields } from "./AgeDeclarationFields";
import { useAgeDeclarationForm } from "./useAgeDeclarationForm";

interface AgeDeclarationDialogProps {
  /** X(닫기)·Escape — 결제 유도 팝업 X와 같은 의미(팝업 전체 닫기). */
  onDismiss: () => void;
}

/**
 * 풀이 화면 위 연령 확인 팝업(Figma `517:1208` 카드 `517:1209`). 결제 유도 팝업 CTA에서 연령 미신고(`age_declaration_required`)일 때 연다.
 * 저장(`POST /api/billing/age-declaration`)에 성공하면 `/billing/subscribe`로 이동한다 — 오류 상태를 지우지 않는다
 * (지우면 `/solve/landscape` 가드가 먼저 `/camera`로 보낸다). 이동한 화면은 미리보기를 다시 불러 19+ → 결제, 미만 → 보호자 입력.
 * 저장 중에는 X·Escape·선택·"다음"이 비활성이고, 닫힌 뒤 도착한 응답으로는 이동하지 않는다.
 */
export function AgeDeclarationDialog({ onDismiss }: AgeDeclarationDialogProps) {
  const navigate = useNavigate();
  const titleId = useId();
  const descriptionId = useId();
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const save = useCallback(
    async (declaration: AgeDeclaration) => {
      await postAgeDeclaration(declaration);
      if (mountedRef.current) void navigate("/billing/subscribe");
    },
    [navigate],
  );
  const form = useAgeDeclarationForm(save);

  return (
    <PanelDialog
      title={AGE_DECLARATION_TITLE}
      titleId={titleId}
      describedBy={descriptionId}
      onClose={onDismiss}
      closeDisabled={form.submitting}
    >
      <p id={descriptionId} className={`${SCREEN_DESCRIPTION_STYLE} break-keep`}>
        {AGE_DECLARATION_DESCRIPTION}
      </p>
      <AgeDeclarationFields labelledBy={titleId} form={form} />
    </PanelDialog>
  );
}
