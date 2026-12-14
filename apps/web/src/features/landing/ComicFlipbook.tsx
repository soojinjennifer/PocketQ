import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import coverArtUrl from "../../assets/landing/comic/cover.webp";
import p1L from "../../assets/landing/comic/p1L.webp";
import p1R from "../../assets/landing/comic/p1R.webp";
import p2L from "../../assets/landing/comic/p2L.webp";
import p2R from "../../assets/landing/comic/p2R.webp";
import p3L from "../../assets/landing/comic/p3L.webp";
import p3R from "../../assets/landing/comic/p3R.webp";
import p4L from "../../assets/landing/comic/p4L.webp";
import p4R from "../../assets/landing/comic/p4R.webp";
import p5L from "../../assets/landing/comic/p5L.webp";
import p5R from "../../assets/landing/comic/p5R.webp";
import styles from "./ComicFlipbook.module.css";
import { LandingButton } from "./LandingButton";
import { LANDING_APP_ICON_SRC } from "./landingAppIcon";
import { LANDING_FOCUS_RING } from "./landingStyles";

export const COMIC_TITLE = "정답 대신 ‘왜?’를 알려주는 수학만화";

/** 만화 원본 한 쪽(가로 16:9)을 반으로 나눠 펼침면 하나로 보여준다. 쪽 수 = 펼침면 수. */
const COMIC_PAGE_COUNT = 5;

/**
 * 책장(leaf) 앞·뒷면 순서: 표지 → 1쪽 왼·오른 … 5쪽 왼·오른 → 뒤표지.
 * `null`은 그림 대신 HTML로 그리는 면(표지, 뒤표지)이다.
 */
const FACES: readonly (string | null)[] = [null, p1L, p1R, p2L, p2R, p3L, p3R, p4L, p4R, p5L, p5R, null];
const LEAF_COUNT = FACES.length / 2;

/** 책장 넘김 시간. CSS `--flip`과 같은 값이다. */
const FLIP_MS = 1150;
/** 팝업이 뜬 뒤 표지를 자동으로 여는 지연. */
const OPEN_COVER_DELAY_MS = 650;
const SWIPE_THRESHOLD_PX = 40;

const NAV_BUTTON = `text-landing-label-on-deep border-landing-label-on-deep-secondary/40 bg-landing-label-on-deep/10 hover:bg-landing-label-on-deep/20 grid size-12 cursor-pointer place-items-center rounded-full border text-xl disabled:cursor-default disabled:opacity-30 ${LANDING_FOCUS_RING} focus-visible:ring-landing-brand-mint focus-visible:ring-offset-landing-brand-deeper`;

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;
}

interface Turn {
  leaf: number;
  dir: 1 | -1;
}

interface ComicFlipbookProps {
  onClose: () => void;
}

/**
 * 수학만화 1화 팝업. 표지에서 시작해 책처럼 한 장씩 넘긴다(버튼·책 클릭·스와이프·←/→ 키, Esc로 닫기).
 * 넘김 효과는 오너가 지정한 전자책 미리보기 플립북과 같다(1.15s, 명암·제본선·쪽 두께).
 */
export function ComicFlipbook({ onClose }: ComicFlipbookProps) {
  const [current, setCurrent] = useState(0);
  const [turn, setTurn] = useState<Turn | null>(null);
  const [reduceMotion] = useState(prefersReducedMotion);
  const flipMs = reduceMotion ? 10 : FLIP_MS;
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const turnTimer = useRef<number | undefined>(undefined);
  const swipeStart = useRef<number | null>(null);
  const busy = turn !== null;

  const go = useCallback(
    (dir: 1 | -1) => {
      if (busy) return;
      const to = current + dir;
      if (to < 0 || to > LEAF_COUNT) return;
      setTurn({ leaf: dir > 0 ? current : current - 1, dir });
      setCurrent(to);
      turnTimer.current = window.setTimeout(() => setTurn(null), flipMs);
    },
    [busy, current, flipMs],
  );

  // 팝업이 뜨면 포커스를 닫기 버튼으로, 배경 스크롤을 잠그고, 잠시 뒤 표지를 연다.
  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const root = document.documentElement;
    const previousOverflow = root.style.overflow;
    root.style.overflow = "hidden";
    closeRef.current?.focus();
    const openTimer = window.setTimeout(
      () => {
        setTurn({ leaf: 0, dir: 1 });
        setCurrent(1);
        turnTimer.current = window.setTimeout(() => setTurn(null), reduceMotion ? 10 : FLIP_MS);
      },
      reduceMotion ? 0 : OPEN_COVER_DELAY_MS,
    );
    return () => {
      window.clearTimeout(openTimer);
      window.clearTimeout(turnTimer.current);
      root.style.overflow = previousOverflow;
      previousFocus?.focus({ preventScroll: true });
    };
  }, [reduceMotion]);

  // 처음부터 다시 보기: 모든 책장이 함께 덮이며 표지로 돌아간다.
  const rewind = () => {
    window.clearTimeout(turnTimer.current);
    setTurn(null);
    setCurrent(0);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      go(1);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      go(-1);
    } else if (event.key === "Tab" && dialogRef.current) {
      // 포커스를 팝업 안에 가둔다.
      const focusables = [
        ...dialogRef.current.querySelectorAll<HTMLElement>("button:not(:disabled), a[href], [tabindex='0']"),
      ];
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    }
  };

  const onBookClick = (event: MouseEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest("button, a")) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const toRight = current === 0 ? true : current === LEAF_COUNT ? false : event.clientX - rect.left > rect.width / 2;
    go(toRight ? 1 : -1);
  };

  const label = current === 0 ? "표지" : current === LEAF_COUNT ? "끝" : `${current} / ${COMIC_PAGE_COUNT}쪽`;
  // 닫힌 표지·뒤표지는 가운데로 옮긴다.
  const shiftX = current === 0 ? -25 : current === LEAF_COUNT ? 25 : 0;
  const isOpen = current > 0 && current < LEAF_COUNT;

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="comic-title"
      onKeyDown={onKeyDown}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className={`${styles.root} bg-landing-brand-deeper/95 fixed top-0 left-0 z-50 flex h-dvh w-full flex-col items-center justify-center gap-4 px-4 py-4`}
    >
      <div className="flex w-full max-w-[1200px] items-center justify-between gap-3">
        <h2 id="comic-title" className="text-landing-label-on-deep m-0 text-base font-extrabold md:text-xl">
          <span className="text-landing-brand-mint block text-[13px] font-bold">수풀잉 수학만화 · 1화</span>
          {COMIC_TITLE}
        </h2>
        <button ref={closeRef} type="button" aria-label="만화 닫기" onClick={onClose} className={`${NAV_BUTTON} size-11 flex-none text-2xl`}>
          ×
        </button>
      </div>

      <div className={styles.stage}>
        <div className={styles.shift} style={{ transform: `translateX(${shiftX}%)` }}>
          <div
            role="region"
            aria-roledescription="만화책"
            aria-label="수학만화 1화. 좌우 화살표 키로 넘길 수 있어요."
            tabIndex={0}
            onClick={onBookClick}
            onTouchStart={(event) => {
              swipeStart.current = event.touches[0]?.clientX ?? null;
            }}
            onTouchEnd={(event) => {
              const start = swipeStart.current;
              swipeStart.current = null;
              const end = event.changedTouches[0]?.clientX;
              if (start === null || end === undefined) return;
              const dx = end - start;
              if (Math.abs(dx) > SWIPE_THRESHOLD_PX) go(dx < 0 ? 1 : -1);
            }}
            className={`${styles.book} ${isOpen ? styles.open : ""} ${LANDING_FOCUS_RING} focus-visible:ring-landing-brand-mint focus-visible:ring-offset-landing-brand-deeper`}
          >
            <span
              aria-hidden="true"
              className={`${styles.edge} ${styles.edgeLeft}`}
              style={{ width: current ? `${3 + current * 1.2}px` : 0 }}
            />
            <span
              aria-hidden="true"
              className={`${styles.edge} ${styles.edgeRight}`}
              style={{ width: LEAF_COUNT - current ? `${3 + (LEAF_COUNT - current) * 1.2}px` : 0 }}
            />
            {Array.from({ length: LEAF_COUNT }, (_, i) => {
              const turning = turn?.leaf === i;
              const zIndex = turning ? 999 : i < current ? i + 1 : 2 * LEAF_COUNT - i;
              const leafClass = [
                styles.leaf,
                i < current ? styles.flipped : "",
                turning ? (turn.dir > 0 ? styles.turning : styles.unturning) : "",
              ].join(" ");
              return (
                <div key={i} className={leafClass} style={{ zIndex }} data-testid="comic-leaf">
                  <Face side="front" src={FACES[i * 2] ?? null} page={i * 2}>
                    {i === 0 ? <FrontCover /> : null}
                  </Face>
                  <Face side="back" src={FACES[i * 2 + 1] ?? null} page={i * 2 + 1}>
                    {i === LEAF_COUNT - 1 ? <BackCover onStart={onClose} onRewind={rewind} /> : null}
                  </Face>
                </div>
              );
            })}
            <span aria-hidden="true" className={styles.spine} />
          </div>
        </div>
      </div>

      <div className="text-landing-label-on-deep flex items-center gap-3.5">
        <button type="button" aria-label="이전 쪽" onClick={() => go(-1)} disabled={current === 0} className={NAV_BUTTON}>
          ←
        </button>
        <p aria-live="polite" className="m-0 min-w-24 text-center text-[15px] font-bold tabular-nums">
          {label}
        </p>
        <button
          type="button"
          aria-label="다음 쪽"
          onClick={() => go(1)}
          disabled={current === LEAF_COUNT}
          className={NAV_BUTTON}
        >
          →
        </button>
      </div>
      <div aria-hidden="true" className="bg-landing-label-on-deep/10 h-[3px] w-[min(320px,60vw)] overflow-hidden rounded-full">
        <i
          className={`${styles.progress} bg-landing-brand-mint block h-full`}
          style={{ width: `${(current / LEAF_COUNT) * 100}%` }}
        />
      </div>
      <p className="text-landing-label-on-deep-secondary m-0 text-center text-[13px]">
        책을 누르거나 밀어서, 또는 ← → 키로 넘겨요 · Esc로 닫기
      </p>
    </div>
  );
}

interface FaceProps {
  side: "front" | "back";
  src: string | null;
  /** 0부터 센 면 번호(표지 0, 1쪽 왼쪽 1 …). 그림 면의 대체 텍스트에 쓴다. */
  page: number;
  children?: ReactNode;
}

function Face({ side, src, page, children }: FaceProps) {
  const sideClass = side === "front" ? styles.front : styles.back;
  if (src === null) {
    return <div className={`${styles.face} ${sideClass} ${styles.cover} ${side === "back" ? styles.coverEnd : ""}`}>{children}</div>;
  }
  const comicPage = Math.ceil(page / 2);
  const half = page % 2 === 1 ? "왼쪽" : "오른쪽";
  const style: CSSProperties = { backgroundImage: `url(${src})` };
  return <div role="img" aria-label={`만화 ${comicPage}쪽 ${half}`} className={`${styles.face} ${sideClass}`} style={style} />;
}

function FrontCover() {
  return (
    <>
      <span className={styles.coverBrand}>
        <img src={LANDING_APP_ICON_SRC} alt="" />
        수풀잉 수학만화
      </span>
      <h3 className={styles.coverTitle}>
        정답 대신
        <br />
        ‘왜?’를 알려주는
        <br />
        수학만화
      </h3>
      <span className={styles.coverEpisode}>1화</span>
      <span
        role="img"
        aria-label="지민이가 부등호가 뒤집히는 이유를 깨닫는 장면"
        className={styles.coverArt}
        style={{ backgroundImage: `url(${coverArtUrl})` }}
      />
    </>
  );
}

function BackCover({ onStart, onRewind }: { onStart: () => void; onRewind: () => void }) {
  return (
    <>
      <p className={styles.coverNote}>수학만화 1화 끝</p>
      <h3 className={styles.coverTitle}>
        이제 ‘왜?’가 떠올라도
        <br />
        막막하지 않아요
      </h3>
      <LandingButton as="a" href="#start" variant="on-deep-s" onClick={onStart}>
        무료 체험 시작하기
      </LandingButton>
      <button type="button" onClick={onRewind} className={`${styles.coverAgain} ${LANDING_FOCUS_RING}`}>
        처음부터 다시 보기
      </button>
    </>
  );
}
