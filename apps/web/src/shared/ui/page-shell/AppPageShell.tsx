import type { ReactNode } from "react";
import { AppBackHeader } from "../app-header/AppBackHeader";
import { AppHeader } from "../app-header/AppHeader";

/**
 * 헤더 형태. 기본 `"tabs"`는 기존 `AppHeader`(로고 + 문제풀기/마이페이지 탭) — 기존 화면 DOM 불변.
 * `"back"`은 결제 Phase 3 화면(Figma BILL-8A·BILL-11)·설정(BILL-10A~E)·구독 신청(BILL-3A/3B, 2026-12-08)의 로고 + 뒤로 가기 한 행(`AppBackHeader`, DN-1).
 */
type AppPageShellHeader =
  | { header?: "tabs"; back?: never }
  | { header: "back"; back: { to: string; label: string } };

type AppPageShellProps = AppPageShellHeader & {
  /** top: 위쪽 정렬(설정·구독 신청 폼), center: 가운데 정렬(연령 선택·대기·처리 중·안내). */
  align: "top" | "center";
  /** 결과 모달이 열린 동안 헤더·본문을 `inert`로(배경으로 초점이 나가지 않게). */
  inert?: boolean;
  /** 모달처럼 `main` 밖에 둘 요소. */
  overlay?: ReactNode;
  children: ReactNode;
};

/**
 * 로그인 사용자 결제·설정 화면 공통 틀(설정 `494:491`, 구독 신청 `504:968`, 결제 결과 `504:2654`(유력, 2026-11-29 재매핑)) — `bg-bg-primary` 전체 화면 +
 * 헤더 + 본문. 헤더는 기본 MyPage와 같은 탭 헤더(마이페이지 탭 활성), `header="back"`이면 로고 + 뒤로 가기(구독 결제·구독 신청·결제 내역·설정).
 * 폭은 본문 안 카드가 `max-w-*`로 정한다.
 */
export function AppPageShell(props: AppPageShellProps) {
  const { align, inert, overlay, children } = props;
  return (
    <div className="bg-bg-primary flex min-h-dvh flex-col">
      {props.header === "back" ? (
        <AppBackHeader back={props.back} inert={inert} />
      ) : (
        <AppHeader activeId="mypage" inert={inert} />
      )}
      <main
        inert={inert}
        className={
          align === "center"
            ? "flex flex-1 flex-col items-center justify-center px-6 pt-2.5 pb-6"
            : "flex flex-1 flex-col items-center px-6 pt-2.5 pb-6"
        }
      >
        {children}
      </main>
      {overlay}
    </div>
  );
}
