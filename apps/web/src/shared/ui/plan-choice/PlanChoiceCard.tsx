import { useId, type ReactNode } from "react";
import { Button } from "../button/Button";
import { FOOTNOTE, HEADLINE, TITLE2 } from "../page-shell/layoutStyles";

interface PlanChoiceCardProps {
  /** 이용 방법 이름(`<h3>`, 카드 이름 `aria-labelledby`). */
  name: string;
  /** 가격 줄(Title 2). */
  price: string;
  /** 짧은 설명(Footnote). */
  description: string;
  /** 카드 아래 primary 버튼 문구. */
  actionLabel: string;
  onAction: () => void;
  /**
   * 글자 정렬. 기본 `"start"`(두 장 나란히 BILL-12A `617:1773` — 설명이 남은 높이를 채워 버튼이 카드 맨 아래로 내려간다),
   * `"center"`는 한 장만 있을 때(BILL-12A-b `617:1795`, 오너 수정 2026-12-22).
   */
  align?: "start" | "center";
}

/**
 * 요금제 선택 카드(Figma Plan Choice, BILL-12A). 표면은 `NoticeBox`와 같은 `bg/canvas` 14px·안쪽 16·간격 8, 테두리·그림자 없음.
 * 이름·가격은 낱말 중간에서 끊기지 않게 한 줄(`whitespace-nowrap`)이라 카드의 최소 폭이 그 길이가 된다 — `PlanChoiceGroup` 안에서
 * 두 장이 나란히 안 들어가면(1/3 Split View 등) 둘째 카드가 다음 줄로 넘어간다.
 */
export function PlanChoiceCard({ name, price, description, actionLabel, onAction, align = "start" }: PlanChoiceCardProps) {
  const nameId = useId();
  const centered = align === "center";
  return (
    <section
      aria-labelledby={nameId}
      className={`bg-bg-canvas flex flex-1 basis-0 flex-col gap-2 rounded-[14px] p-4${centered ? " items-center text-center" : ""}`}
    >
      <h3 id={nameId} className={`${HEADLINE} whitespace-nowrap`}>
        {name}
      </h3>
      <p className={`${TITLE2} whitespace-nowrap`}>{price}</p>
      <p className={`${FOOTNOTE} break-keep${centered ? "" : " flex-1"}`}>{description}</p>
      <Button variant="primary" className="whitespace-nowrap" onClick={onAction}>
        {actionLabel}
      </Button>
    </section>
  );
}

interface PlanChoiceGroupProps {
  children: ReactNode;
}

/**
 * 요금제 선택 카드 묶음 — `flex-wrap gap 12`, 카드는 `flex-1 basis-0`(`min-w-0` 없음, `ChoiceGroup` card와 같은 규칙)이라
 * 폭이 넉넉하면 같은 폭·같은 높이(stretch)로 나란히, 좁으면 한 열로 쌓인다. DOM 순서가 읽기 순서다.
 */
export function PlanChoiceGroup({ children }: PlanChoiceGroupProps) {
  return <div className="flex flex-wrap gap-3">{children}</div>;
}
