import type { CheckoutPreviewOpen } from "shared-types";
import { InfoRows } from "../../shared/ui/info-row/InfoRows";
import { NoticeBox } from "../../shared/ui/notice-box/NoticeBox";
import { INLINE_LINK_TOUCH } from "../../shared/ui/page-shell/layoutStyles";
import { TEXT_LINK_STYLE } from "../../shared/ui/text-link/textLinkStyle";
import { formatWon, formatYmd } from "../../shared/lib/format/billingFormat";

interface CheckoutNoticeCardProps {
  preview: CheckoutPreviewOpen;
}

/**
 * 구독 신청 결제 전 필수 고지(L1 §4.2, Figma `504:968`/`504:1562`). 금액·결제 기준일·다음 결제일·환불 문구는 모두 서버 값 그대로(F13).
 * 무료 기간 소멸 고지(Q-O14)는 서버 문구가 있을 때만.
 */
export function CheckoutNoticeCard({ preview }: CheckoutNoticeCardProps) {
  const amount = formatWon(preview.todayAmount);
  return (
    <>
      <InfoRows
        rows={[
          { label: "오늘 결제금액", value: `${amount}원` },
          { label: "매월 결제금액", value: `${formatWon(preview.plan.amount)}원` },
          { label: "다음 결제일", value: formatYmd(preview.nextBillingDate) },
        ]}
      />
      <NoticeBox>
        <p>
          오늘 <strong className="font-bold">{amount}원</strong>이 결제되며, 이후 매월{" "}
          <strong className="font-bold">{preview.anchorDay}일</strong>에 등록한 카드로
          자동결제됩니다.
        </p>
        <p>
          다음 결제일: <strong className="font-bold">{formatYmd(preview.nextBillingDate)}</strong>
        </p>
        <p>다음 결제일 전에 구독을 해지하면 이후 결제는 진행되지 않습니다.</p>
        <p>
          환불 기준: {preview.refundNotice}
          {preview.refundPolicyUrl ? (
            <>
              {" · "}
              <a
                href={preview.refundPolicyUrl}
                target="_blank"
                rel="noopener noreferrer"
                className={`${TEXT_LINK_STYLE} ${INLINE_LINK_TOUCH}`}
              >
                환불정책 보기 <span className="sr-only">(새 탭)</span>
              </a>
            </>
          ) : null}
        </p>
        {preview.freeAccessNotice.willForfeit && preview.freeAccessNotice.message ? (
          <p>{preview.freeAccessNotice.message}</p>
        ) : null}
      </NoticeBox>
    </>
  );
}
