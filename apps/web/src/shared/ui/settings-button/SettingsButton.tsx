import { Link } from "react-router";
import { FOCUS_RING } from "../focus/focusRing";

/**
 * Figma `493:479` 설정 버튼(MyPage 헤더 오른쪽 위, `488:4`) — 유리 pill + Elevation/Tab Pill 그림자, 46px(12+20+12+테두리).
 * 접근 가능한 이름은 보이는 글자 "설정"이다. 톱니 아이콘은 Figma 에셋이 없어 점선 원 자리표시(장식)로 둔다 — 결정 필요 D-1(Q-O12).
 * Tab Pill 그림자·안쪽 하이라이트 리터럴은 `NavTabBar`와 같은 값(두 번째 사용, 세 번째 사용 시 상수화).
 */
export function SettingsButton() {
  return (
    <Link
      to="/settings"
      className={`border-glass-border bg-glass-fill text-label-primary relative inline-flex items-center gap-1.5 rounded-full border px-4 py-3 text-[15px] leading-[20px] font-[590] drop-shadow-[0px_7px_6.5px_rgba(35,43,56,0.11),0px_2px_0px_rgba(35,43,56,0.18)] ${FOCUS_RING}`}
    >
      <span
        aria-hidden="true"
        className="border-icon-default size-5 shrink-0 rounded-full border border-dashed"
      />
      설정
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 rounded-[inherit] shadow-[inset_0px_2px_0px_0px_rgba(255,255,255,0.6)]"
      />
    </Link>
  );
}
