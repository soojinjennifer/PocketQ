import { INLINE_LINK_TOUCH } from "../../shared/ui/page-shell/layoutStyles";
import { TEXT_LINK_STYLE } from "../../shared/ui/text-link/textLinkStyle";

interface RefundNoticeLineProps {
  /** 서버 환불 기준 문구(그대로 표시). */
  notice: string;
  /** "환불정책 보기" 링크(서버 값). 없으면 링크 없이 문구만. */
  url: string | null;
}

/**
 * 결제 전 고지의 환불 줄 "환불 기준: {서버 문구} · 환불정책 보기(새 탭)" — 구독 신청 고지(`CheckoutNoticeCard`)에서 추출해
 * 크레딧 충전 고지(BILL-12B)와 공유한다(design 사전 검토 2026-12-20). `NoticeBox` 안의 한 문단이다.
 */
export function RefundNoticeLine({ notice, url }: RefundNoticeLineProps) {
  return (
    <p>
      환불 기준: {notice}
      {url ? (
        <>
          {" · "}
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className={`${TEXT_LINK_STYLE} ${INLINE_LINK_TOUCH}`}
          >
            환불정책 보기 <span className="sr-only">(새 탭)</span>
          </a>
        </>
      ) : null}
    </p>
  );
}
