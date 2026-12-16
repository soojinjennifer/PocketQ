import type { ReactNode } from "react";
import { LANDING_FOCUS_RING, LANDING_HIT_AREA } from "./landingStyles";

interface LandingTextLinkProps {
  href: string;
  children: ReactNode;
  className?: string;
}

/**
 * Figma `Landing/Text Link`(`588:103`) — NanumSquare_ac 15 Bold(글자 높이 17, 블록 25), 밑줄, `brand/deep`, 위아래 padding 4.
 * 버튼보다 낮은 위계의 보조 이동(예: CTA의 "이메일로 로그인 · 가입하기")에 쓴다.
 * 보이는 크기는 Figma 그대로 두고 터치 영역 44×44(`LANDING_HIT_AREA`)와 포커스 링을 보장한다(§7).
 */
export function LandingTextLink({ href, children, className }: LandingTextLinkProps) {
  return (
    <a
      href={href}
      className={[
        "text-landing-brand-deep inline-flex w-fit items-center py-1 text-[15px] leading-[17px] font-bold underline underline-offset-2",
        LANDING_HIT_AREA,
        LANDING_FOCUS_RING,
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {children}
    </a>
  );
}
