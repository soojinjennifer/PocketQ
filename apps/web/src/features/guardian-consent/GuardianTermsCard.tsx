import { useId } from "react";
import type { GuardianConsentView } from "shared-types";
import { formatWon } from "../../shared/lib/format/billingFormat";
import { PanelCard } from "../../shared/ui/card/PanelCard";
import { InfoRows } from "../../shared/ui/info-row/InfoRows";
import { ScreenTitle } from "../../shared/ui/screen-title/ScreenTitle";
import { TEXT_LINK_STYLE } from "../../shared/ui/text-link/textLinkStyle";
import { GUARDIAN_TITLE_SERVICE_NAME } from "./guardianConsentCopy";

const PAYMENT_METHOD_LABEL: Record<GuardianConsentView["paymentMethods"][number], string> = {
  card: "카드",
  app_store: "App Store",
};

interface GuardianTermsCardProps {
  view: GuardianConsentView;
}

/** 보호자에게 보여 주는 결제 조건(Figma BILL-6A `490:264` 위 카드, L1 §4.5 4단계) — InfoRow 8행(서비스·학생·플랜·요금·결제 주기·결제 방법·해지 방법·환불 기준). 해지 방법·환불 기준은 긴 서버 문장이라 줄바꿈 행(`wrap`, Q-12), 환불정책 링크는 환불 기준 값 뒤(Figma 자리 없음). 제목의 서비스 이름은 Figma대로 웹 브랜드 표기 `GUARDIAN_TITLE_SERVICE_NAME`(오너 확정 2026-12-09), 그 밖의 값은 서버 응답 그대로("서비스" 행 포함). 약관 버전은 화면에 없고 서버 기록만. 미성년자 계약 안내는 동의 카드(`GuardianDecisionForm`). */
export function GuardianTermsCard({ view }: GuardianTermsCardProps) {
  const titleId = useId();
  const student = [view.studentNickname, view.studentEmailMasked].filter(Boolean).join(" · ");
  return (
    <PanelCard variant="form" as="section" aria-labelledby={titleId}>
      <ScreenTitle
        id={titleId}
        title={`${GUARDIAN_TITLE_SERVICE_NAME} ${view.plan.name} 결제 동의 요청`}
        description="아래 결제 조건을 확인하고 동의 여부를 선택해 주세요."
      />
      <InfoRows
        rows={[
          { label: "서비스", value: view.service },
          ...(student ? [{ label: "학생", value: student }] : []),
          { label: "플랜", value: view.plan.name },
          { label: "요금", value: `월 ${formatWon(view.plan.amount)}원` },
          { label: "결제 주기", value: "매월 자동결제" },
          {
            label: "결제 방법",
            value: view.paymentMethods.map((method) => PAYMENT_METHOD_LABEL[method]).join(" 또는 "),
          },
          { label: "해지 방법", value: view.cancelGuide, wrap: true },
          {
            label: "환불 기준",
            wrap: true,
            value: (
              <>
                {view.refundNotice}
                {view.refundPolicyUrl ? (
                  <>
                    {" "}
                    <a
                      href={view.refundPolicyUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={TEXT_LINK_STYLE}
                    >
                      환불정책 보기<span className="sr-only"> (새 탭)</span>
                    </a>
                  </>
                ) : null}
              </>
            ),
          },
        ]}
      />
    </PanelCard>
  );
}
