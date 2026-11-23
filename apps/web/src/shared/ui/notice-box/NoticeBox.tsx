import type { ReactNode } from "react";

interface NoticeBoxProps {
  children: ReactNode;
}

/** 결제 고지·안내 상자(구독 신청 고지, 보호자 화면 미성년자 계약 안내). 강조 값은 사용처가 `<strong className="font-bold">`로 감싼다. */
export function NoticeBox({ children }: NoticeBoxProps) {
  return (
    <div className="bg-bg-canvas text-label-primary flex flex-col gap-2 rounded-[14px] p-4 text-[15px] leading-[20px] break-keep">
      {children}
    </div>
  );
}
