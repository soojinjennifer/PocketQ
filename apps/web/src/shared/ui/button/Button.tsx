import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";

type ButtonVariant =
  | "social-kakao"
  | "social-google"
  | "primary"
  | "pill-dark"
  | "pill-primary"
  | "pill-glass"
  | "pill-tint"
  | "select"
  | "logout";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant: ButtonVariant;
  children: ReactNode;
  /** React 19: ref는 일반 prop으로 `<button>`까지 전달된다(그림 스테퍼의 포커스 이동용, Stage 4). */
  ref?: Ref<HTMLButtonElement>;
}

const VARIANT_STYLES: Record<ButtonVariant, string> = {
  "social-kakao": "bg-kakao-bg text-kakao-label",
  "social-google": "bg-bg-elevated border border-label-quaternary text-label-primary",
  primary: "bg-brand text-label-on-dark",
  "pill-dark": "bg-label-primary text-bg-elevated",
  "pill-primary": "bg-brand text-bg-elevated",
  "pill-glass": "bg-glass-fill border border-glass-border text-label-primary",
  // Figma `Button/Pill`(node `272:248`, "다른 방법으로" 비선택 상태) 실측 — `fill/tint-blue`
  // 배경(블루그레이 톤). 크림톤 `pill-glass`(`bg-glass-fill`)와는 다른 색으로, ResumeModeBar의
  // 비선택 버튼 전용이다.
  "pill-tint": "bg-fill-tint-brand border border-glass-border text-label-primary",
  // Figma `Button/Selct`(node `42:188`) / `Button/Logout`(node `42:191`) — 마이페이지 프로필
  // 헤더 카드의 보조 액션 버튼. 아래 `COMPACT_PILL_BASE_STYLE`과 함께 쓴다.
  select: "bg-fill-tint-brand text-brand",
  logout: "bg-fill-quaternary text-accent-purple",
};

const PILL_VARIANTS: ReadonlySet<ButtonVariant> = new Set([
  "pill-dark",
  "pill-primary",
  "pill-glass",
  "pill-tint",
]);

/** Figma `Button/Selct`/`Button/Logout` 계열 — pill과 같은 완전 라운드지만 여백이 더 좁다. */
const COMPACT_PILL_VARIANTS: ReadonlySet<ButtonVariant> = new Set(["select", "logout"]);

/** Figma `Button/Pill` `Style=Disable`(node `113:202`) — pill 계열 버튼의 disabled 공용 스타일. */
const PILL_DISABLED_STYLE = "bg-icon-default text-bg-elevated";

/**
 * Figma `Button/Login` 비활성(연령 확인 팝업 `517:1209` "다음") — `primary`만 회색 면(`bg/scrim`) + 회색 보조 글자(`label/secondary`)
 * (오너 결정 2026-11-29 — 흰 글자에서 변경).
 * 반투명(`opacity-50`)을 쓰지 않는다.
 */
const PRIMARY_DISABLED_STYLE = "bg-bg-scrim text-label-secondary";

/** 포커스 키보드 사용자를 위한 공용 focus-visible 스타일. 브랜드 토큰(`--color-brand`)을 재사용한다. */
const FOCUS_STYLE = "outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2";

const BASE_STYLE =
  `w-full rounded-[14px] p-[14px] flex items-center justify-center text-[17px] font-semibold leading-[22px] ${FOCUS_STYLE}`;
/** 소셜 로그인 버튼은 브랜드 색을 유지한 채 반투명으로 비활성을 표시한다(Figma 비활성 실측 없음). */
const SOCIAL_DISABLED_STYLE = "disabled:opacity-50";
const PILL_BASE_STYLE =
  `inline-flex items-center justify-center rounded-full px-[26px] py-[11px] text-[15px] font-semibold leading-[20px] ${FOCUS_STYLE}`;
/** Figma `Button/Selct`/`Button/Logout` 실측(`px-[14px] py-[7px]`) — `PILL_BASE_STYLE`보다 좁다. */
const COMPACT_PILL_BASE_STYLE =
  `inline-flex items-center justify-center rounded-full px-[14px] py-[7px] text-[15px] font-[590] leading-[20px] disabled:opacity-50 ${FOCUS_STYLE}`;

/**
 * Figma `Button/Login`(fileKey `ltyPrCk8UT8DsB3tFuw7Sr`, node `35:22`)과 `Button/Pill`(node `35:31`)
 * 실측 스타일. 소셜 로그인/가입/이메일 제출 버튼과 `풀기`/`재촬영`/`사진 사용` 등 pill 버튼에서
 * 공용으로 사용한다. pill 계열은 `disabled`일 때 variant 색상 대신 Figma `Style=Disable` 스타일을,
 * `primary`는 `PRIMARY_DISABLED_STYLE`(회색 면 `bg-bg-scrim` + `text-label-secondary`)을 적용한다.
 * 소셜(kakao/google) 버튼은 기존 `disabled:opacity-50`을 유지한다.
 *
 * `select`/`logout`(Figma `Button/Selct` `42:188`, `Button/Logout` `42:191`)은 마이페이지 프로필
 * 헤더 카드의 보조 액션이다. 완전 라운드지만 `pill-*`보다 여백이 좁아(`px-[14px] py-[7px]`) 별도
 * 베이스 스타일(`COMPACT_PILL_BASE_STYLE`)을 쓰며, `Style=Disable` 실측값이 없어 disabled는
 * 소셜과 같은 `disabled:opacity-50`을 따른다.
 */
export function Button({ variant, children, className, disabled, ...rest }: ButtonProps) {
  const isPill = PILL_VARIANTS.has(variant);
  const isCompactPill = COMPACT_PILL_VARIANTS.has(variant);
  const variantClassName =
    isPill && disabled
      ? PILL_DISABLED_STYLE
      : variant === "primary" && disabled
        ? PRIMARY_DISABLED_STYLE
        : VARIANT_STYLES[variant];
  const baseClassName = isPill
    ? PILL_BASE_STYLE
    : isCompactPill
      ? COMPACT_PILL_BASE_STYLE
      : variant === "primary"
        ? BASE_STYLE
        : `${BASE_STYLE} ${SOCIAL_DISABLED_STYLE}`;
  const combinedClassName = className
    ? `${baseClassName} ${variantClassName} ${className}`
    : `${baseClassName} ${variantClassName}`;

  return (
    <button type="button" disabled={disabled} className={combinedClassName} {...rest}>
      {children}
    </button>
  );
}
