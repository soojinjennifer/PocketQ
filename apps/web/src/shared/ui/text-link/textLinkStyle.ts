import { INLINE_LINK_TOUCH, SUBHEADLINE } from "../page-shell/layoutStyles";

/**
 * Figma `203:328`/`203:330` 실측 — 밑줄 텍스트 링크(SF Pro Semibold 15px/20px/590,
 * 색상 `--color-brand`). 배경이 있는 pill/전체폭 모델인 공용 `Button`과 형태가 달라
 * 별도 공용 상수로 둔다. 로그인 화면과 비밀번호 재설정 팝업 등 여러 화면에서 재사용한다
 * (스타일 드리프트 방지를 위해 지역 상수로 복제하지 않는다).
 */
/**
 * 텍스트 링크 공용 포커스 표시(Stage 5 S5-V10, `docs/FIGURE_DESIGN.md` §18.13 — 오너 승인). `Button`과 같은 링
 * (`ring-2 ring-brand ring-offset-2`, 키보드 조작 때만) + 기존 chip 모서리 `rounded-[6px]`. 밑줄 링크(`TEXT_LINK_STYLE`)와
 * 인식 바의 "수정"/"다시 풀기"(`RecognizedProblemBar`)가 함께 쓴다 — 같은 조합을 화면마다 복사하지 않는다(frontend.md §2).
 * `Button`은 자체 `FOCUS_STYLE`을 그대로 쓴다(이번에 바꾸지 않음).
 */
export const TEXT_LINK_FOCUS_RING =
  "rounded-[6px] outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2";

export const TEXT_LINK_STYLE = `text-brand text-[15px] leading-[20px] font-[590] underline disabled:opacity-50 ${TEXT_LINK_FOCUS_RING}`;

/**
 * 보조 동작 텍스트 링크 버튼 — 44px 행(`min-h-11`) 안의 밑줄 링크(가입 동의 게이트 "동의하지 않고 나가기", 국외 이전 동의 "나중에").
 */
export const SECONDARY_LINK_STYLE = `${TEXT_LINK_STYLE} inline-flex min-h-11 items-center`;

/**
 * 카드 안에 혼자 놓는 문서 링크 한 줄(처리방침 전문 보기 등) — 밑줄 링크 + 44px 히트 영역 + Subheadline, 왼쪽 정렬.
 * 국외 이전 동의·관리 화면·개정본 가입 동의가 함께 쓴다(같은 조합 3회 반복 → 공통화, frontend.md §2).
 */
export const STANDALONE_TEXT_LINK_STYLE = `${TEXT_LINK_STYLE} ${INLINE_LINK_TOUCH} ${SUBHEADLINE} self-start`;
