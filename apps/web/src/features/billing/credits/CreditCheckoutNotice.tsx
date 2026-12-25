import type { CreditCheckoutPack, CreditCheckoutPreviewOpen } from "shared-types";
import { InfoRows } from "../../../shared/ui/info-row/InfoRows";
import { NoticeBox } from "../../../shared/ui/notice-box/NoticeBox";
import { RefundNoticeLine } from "../RefundNoticeLine";
import { guardianNoticeLine, visibleNotices } from "./creditGuardian";
import { creditCheckoutRows } from "./creditCheckoutRows";

interface CreditCheckoutNoticeProps {
  preview: CreditCheckoutPreviewOpen;
  pack: CreditCheckoutPack | null;
}

/**
 * 결제 전 확인(Figma BILL-12B 카드 2) — 결제 확인 3행 + 필수 고지(서버 `notices` 순서 그대로) + 환불 줄(`RefundNoticeLine`, Basic과 공유)
 * + 만 19세 미만 보호자 동의 상태 줄(`guardianNoticeLine`) + 미차감 안내(Basic·체험·무료 운영 중일 때만, D-C7). 문구·금액은 모두 서버 값.
 */
export function CreditCheckoutNotice({ preview, pack }: CreditCheckoutNoticeProps) {
  const guardianLine = guardianNoticeLine(preview, pack?.id ?? null);
  return (
    <>
      <InfoRows rows={creditCheckoutRows(pack)} />
      <NoticeBox>
        {visibleNotices(preview, pack?.id ?? null).map((line) => (
          <p key={line}>{line}</p>
        ))}
        {guardianLine ? <p>{guardianLine}</p> : null}
        <RefundNoticeLine notice={preview.creditRefundNotice} url={preview.refundPolicyUrl} />
        {preview.noChargeNotice ? <p>{preview.noChargeNotice}</p> : null}
      </NoticeBox>
    </>
  );
}
