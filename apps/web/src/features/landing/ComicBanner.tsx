import { useState } from "react";
import coverArtUrl from "../../assets/landing/comic/cover.webp";
import { COMIC_TITLE, ComicFlipbook } from "./ComicFlipbook";
import { LandingButton } from "./LandingButton";
import { LANDING_CONTAINER } from "./landingStyles";

/**
 * GNB와 Hero 사이의 띠 배너(오너 승인 시안, 2026-12-14). `1화 보기`를 누르면 만화를 책처럼 넘겨 보는 팝업을 띄운다.
 * Figma 프레임은 아직 없다 — 띠 높이·간격은 랜딩 기존 값(Nav 64, Primary S 버튼)을 따른 잠정값이다.
 */
export function ComicBanner() {
  const [open, setOpen] = useState(false);

  return (
    <aside aria-label="수학만화 1화" className="bg-landing-brand-deep text-landing-label-on-deep">
      <div className={`${LANDING_CONTAINER} flex min-h-16 flex-wrap items-center justify-center gap-x-5 gap-y-2.5 py-2.5`}>
        <span
          aria-hidden="true"
          className="rounded-landing-icon hidden size-[46px] flex-none bg-cover bg-[center_30%] sm:block"
          style={{ backgroundImage: `url(${coverArtUrl})` }}
        />
        <p className="m-0 flex flex-wrap items-center justify-center gap-2.5 text-center">
          <span className="bg-landing-brand-mint text-landing-brand-deeper rounded-full px-2.5 py-1 text-[13px] font-extrabold">
            NEW
          </span>
          <span className="text-[15px] font-extrabold md:text-[17px]">{COMIC_TITLE}</span>
        </p>
        <LandingButton as="button" variant="on-deep-s" aria-haspopup="dialog" onClick={() => setOpen(true)}>
          1화 보기 <span aria-hidden="true">→</span>
        </LandingButton>
      </div>
      {open ? <ComicFlipbook onClose={() => setOpen(false)} /> : null}
    </aside>
  );
}
