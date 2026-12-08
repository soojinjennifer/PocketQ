import { useEffect, useId, useRef, type ReactNode } from "react";
import { PanelCard } from "../../shared/ui/card/PanelCard";
import { BUTTON_ROW, FLOW_CARD } from "../../shared/ui/page-shell/layoutStyles";
import { SCREEN_DESCRIPTION_STYLE, ScreenTitle } from "../../shared/ui/screen-title/ScreenTitle";
import type { GuardianResultKind } from "./useGuardianConsent";

/** unreachable = 조회 실패(연결·서버 오류) — 링크 문제와 구분한다. */
export type GuardianResultViewKind = GuardianResultKind | "unreachable";

function copyFor(
  result: GuardianResultViewKind,
  nickname: string | null,
): { title: string; description: string } {
  switch (result) {
    case "approved":
      return {
        title: "동의가 완료되었어요",
        description: `${nickname ? `${nickname} 님은` : "학생은"} 이제 구독을 신청할 수 있어요. 동의를 철회하려면 동의 완료 안내 메일의 철회 링크를 이용해 주세요.`,
      };
    case "declined":
      return {
        title: "동의하지 않음으로 처리했어요",
        description: `${nickname ? `${nickname} 님은` : "학생은"} 결제할 수 없어요. 필요하면 학생이 동의를 다시 요청할 수 있어요.`,
      };
    case "revoked":
      return {
        title: "동의를 철회했어요",
        description: "구독은 해지 예약으로 바뀌고, 이미 결제한 기간은 끝까지 이용할 수 있어요.",
      };
    case "expired":
      return {
        title: "링크가 만료됐어요",
        description: "학생에게 동의 요청을 다시 보내 달라고 해 주세요.",
      };
    case "pending":
      return { title: "동의를 기다리고 있어요", description: "링크를 다시 열어 주세요." };
    case "invalid":
      return { title: "링크를 찾을 수 없어요", description: "메일의 링크를 다시 확인해 주세요." };
    case "unreachable":
      return {
        title: "동의 요청을 불러오지 못했어요",
        description: "인터넷 연결을 확인하고 다시 시도해 주세요.",
      };
  }
}

interface GuardianResultViewProps {
  result: GuardianResultViewKind;
  /** 학생 닉네임(동의 화면에서 본 값). 없으면 "학생". */
  studentNickname?: string | null;
  /**
   * 기본 설명 대신 쓸 문단들(6B 두 문단). 각 문단은 카드 직속 `<p>`라 카드 `gap-4`(16px, Figma)로 띄워진다.
   */
  paragraphs?: readonly ReactNode[];
  /** 마운트 시 제목(`<h1 tabIndex=-1>`)으로 초점을 옮긴다 — 결정·철회 뒤 결과로 바뀔 때(버튼이 사라져 초점이 body로 빠지지 않게). */
  focusOnMount?: boolean;
  /** 결과에 덧붙일 안내(예: 철회 시 이용 가능 기간·App Store 해지 안내). */
  extra?: ReactNode;
  /** 철회 확인 등 행동 버튼. */
  action?: ReactNode;
}

/** 보호자 화면 결과(Figma `507:3201` 완료 / `490:329` 거절 / `490:349` 철회, 만료·잘못된 링크). 카드 폭 560px까지. */
export function GuardianResultView({
  result,
  studentNickname = null,
  paragraphs,
  focusOnMount = false,
  extra,
  action,
}: GuardianResultViewProps) {
  const titleId = useId();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const copy = copyFor(result, studentNickname);

  useEffect(() => {
    if (focusOnMount) titleRef.current?.focus();
  }, [focusOnMount]);

  return (
    <PanelCard variant="form" as="section" aria-labelledby={titleId} className={FLOW_CARD}>
      <ScreenTitle
        id={titleId}
        title={copy.title}
        description={paragraphs ? undefined : copy.description}
        headingRef={focusOnMount ? titleRef : undefined}
      />
      {paragraphs?.map((paragraph, index) => (
        <p key={index} className={`${SCREEN_DESCRIPTION_STYLE} break-keep`}>
          {paragraph}
        </p>
      ))}
      {extra}
      {action ? <div className={BUTTON_ROW}>{action}</div> : null}
    </PanelCard>
  );
}
