import wordmarkUrl from "../../assets/landing/wordmark.png";
import { LANDING_CONTAINER, LANDING_FOCUS_RING, LANDING_HIT_AREA } from "./landingStyles";

/** 법적 고지 페이지(Round 2 F). 오너가 `public/{privacy,terms}.html`로 올린다 — 공개 전 두 페이지가 있어야 한다. */
const LEGAL_LINKS = [
  { href: "/privacy.html", label: "개인정보처리방침" },
  { href: "/terms.html", label: "이용약관" },
  { href: "/credit-policy.html", label: "크레딧 환불 정책" },
] as const;

/**
 * 사업자 정보(전자상거래법 표시 의무, Figma v2 Footer `551:291`). 사업자등록증·통신판매업신고증(2026-07-31) 기준.
 * 전화는 오너가 정한 고객 응대 번호다(2026-12-28, 휴대폰 번호는 포트원 심사에서 쓸 수 없다. 신고증의 02-450-7322는 광진구청 담당 부서 번호라 쓰지 않는다).
 */
const BUSINESS_INFO = [
  ["상호", "주식회사 더그라운드모여"],
  ["대표자", "안수진"],
  ["사업자등록번호", "812-88-03709"],
  ["통신판매업 신고번호", "제2026-서울광진-1298호"],
  ["주소", "서울특별시 광진구 광나루로 382, 3층 311호(화양동)"],
  ["전화", "070-4506-9118"],
] as const;

/** 문의 이메일 — 개인정보처리방침 §11 개인정보 보호책임자 이메일과 같은 주소다. */
const CONTACT_EMAIL = "soojin.jennifer@gmail.com";

/**
 * Footer(`447:143`) — 상단 hairline, py 26, 양 끝 정렬. 글꼴은 본문과 같은 NanumSquare ac(랜딩 v2, Figma에서 SF Pro → NanumSquare_ac).
 * 개인정보처리방침·이용약관은 같은 탭에서 여는 정적 페이지 링크다(D-19 → Round 2 F). SW가 가로채지 않는다(vite.config).
 */
export function LandingFooter() {
  return (
    <footer className="border-landing-border-hairline border-t">
      <div
        className={`${LANDING_CONTAINER} text-landing-label-ink flex flex-col gap-3 py-[26px] text-[13px] leading-[18px] sm:flex-row sm:items-center sm:justify-between`}
      >
        <p className="m-0 flex items-center gap-2.5">
          <img src={wordmarkUrl} alt="수풀잉" width={47} height={18} loading="lazy" className="h-[18px] w-auto" />
          <span>· 수학 풀이 진단 튜터</span>
        </p>
        <ul className="m-0 flex list-none gap-[18px] p-0">
          {LEGAL_LINKS.map((link) => (
            <li key={link.href}>
              <a
                href={link.href}
                className={`text-landing-label-ink -mx-1 inline-flex items-center rounded-landing-icon-sm px-1 ${LANDING_HIT_AREA} ${LANDING_FOCUS_RING}`}
              >
                {link.label}
              </a>
            </li>
          ))}
        </ul>
      </div>
      <ul
        aria-label="사업자 정보"
        className={`${LANDING_CONTAINER} text-landing-label-ink m-0 flex list-none flex-col gap-1 pb-8 text-[13px] leading-[1.6]`}
      >
        {BUSINESS_INFO.map(([label, value]) => (
          <li key={label}>
            <span className="font-bold">{label}: </span>
            {value}
          </li>
        ))}
        <li>
          <span className="font-bold">이메일: </span>
          <a
            href={`mailto:${CONTACT_EMAIL}`}
            className={`text-landing-label-ink rounded-landing-icon-sm ${LANDING_FOCUS_RING}`}
          >
            {CONTACT_EMAIL}
          </a>
        </li>
      </ul>
    </footer>
  );
}
