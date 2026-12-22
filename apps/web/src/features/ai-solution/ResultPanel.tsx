import type { ReactNode } from "react";
import { AnswerBox } from "./AnswerBox";
import { RecognizedProblemBar } from "./RecognizedProblemBar";
import { ResultCard } from "./ResultCard";
import { ResultPanelBody } from "./ResultPanelBody";
import { Badge } from "../../shared/ui/badge/Badge";
import { FigureSlot } from "./FigureSlot";

interface ResultPanelProps {
  /** `solveResult.conceptTags[0]`. 태그가 없으면 배지를 렌더링하지 않는다. */
  category?: string;
  recognizedText: string;
  onEdit?: () => void;
  /** `RecognizedProblemBar`의 "수정" 버튼 표시 텍스트를 바꾼다(마이페이지 과거 풀이 다시 보기에서는
   *  "다시 풀기"). 전달하지 않으면 기존 그대로 "수정"이다. */
  editLabel?: string;
  conceptMd: string | null;
  solutionMd: string | null;
  /** 최종 답. `null`이면 `AnswerBox`를 렌더하지 않는다(Stage 5 — 마이페이지에서 이어풀기 결과만 있는 문제). 기존 호출부는 문자열이라 DOM이 같다. */
  answerMd: string | null;
  /** 인식된 문제 바로 아래에 둘 저장된 진단(MYPAGE-8: 풀이 줄 + 진단 카드). 페이지가 조립해 넘긴다. 없으면 아무것도 렌더하지 않는다. */
  diagnosisContent?: ReactNode;
  /**
   * 최종 답 다음·`chatContent` 앞에 둘 이어풀기 결과 섹션(Stage 5, `docs/FIGURE_DESIGN.md` §18.1). 페이지가 조립해 넘긴다.
   * 없으면 아무것도 렌더하지 않는다(기존 DOM 동일).
   */
  resumeContent?: ReactNode;
  /** Body 최하단(최종 답 아래)에 렌더링할 후속 질문 콘텐츠 — 제안 질문 pill + 대화 버블 목록
   *  (`features/follow-up-chat`). `ResultPanel`(`features/ai-solution`)은 이 슬롯을 통해서만
   *  받는다 — feature 간 직접 참조를 금지하는 규칙(`.claude/rules/frontend.md` §1) 때문에
   *  실제 조립은 페이지 레이어(`pages/solve/landscape/SolveLandscapePage`)가 담당한다. 없으면
   *  아무 것도 렌더링하지 않는다. */
  chatContent?: ReactNode;
  /** 패널 최하단 고정 Footer(해시태그 pill 행 + 입력창 + 전송 버튼, `features/follow-up-chat/ChatFooter`).
   *  위와 같은 이유로 슬롯으로만 받는다. 없으면 Footer 없이 Body가 패널 하단까지 채운다(기존 동작
   *  유지 — 로딩 중 콘텐츠 등 채팅이 필요 없는 곳에서도 이 컴포넌트를 그대로 쓸 수 있게 한다). */
  chatFooter?: ReactNode;
  /**
   * 단계별 풀이 다음·최종 답 앞에 둘 도형 슬롯(Stage 4 §17.1). `chatContent`와 같은 이유로 페이지가
   * `features/figure-visualization`을 조립해 넘긴다. 없으면(`undefined`, MyPage 등) 아무것도 렌더하지 않는다.
   * `null`을 넘기면 내용 없이 `aria-live="off"` 슬롯 래퍼만 미리 렌더한다(`FigureSlot`, 재작업 1 P2-1).
   */
  figureContent?: ReactNode;
  /** 그림에 표시 중인 전역 단계 번호(Stage 4) — 단계 블록 강조에 쓴다. null/미지정이면 최종. */
  currentStep?: number | null;
}

/**
 * Figma `Result Panel`(`174:639`, 현행 `253:53`, `docs/COMPONENT_MAP.md` §2) — Header(제목/카테고리
 * 배지) + Body(인식된 문제 바 + 개념/풀이 카드 + 최종 답 + 후속 질문 콘텐츠) + Footer(후속 질문
 * 입력, 있을 때만) 3블록. Figma 원안에는 헤더에 "새 문제" 배지도 있지만, 하단 `ActionBar`(RESULT
 * 상태)에 이미 동작하는 "새 문제 풀기" 버튼이 있어 기능이 중복되고 이 배지는 `onClick`이 연결된 적
 * 없는 죽은 UI였다 — 오너 결정으로 삭제했다(Figma 편차, 2026-09, `docs/COMPONENT_MAP.md` §2 참고).
 *
 * 위치/폭/배경/모서리/그림자 등 패널 셸 스타일은 `ResultPanelShell`이 담당한다(로딩 중 콘텐츠와
 * 항상 같은 셸을 공유해야 해서 분리했다 — `SolveLandscapePage` 참고). 이 컴포넌트는 그 셸을
 * 꽉 채우는 header(shrink-0) + body(flex-1, 스크롤) + footer(shrink-0, `chatFooter`가 있을 때만)
 * 블록을 렌더링한다.
 */
export function ResultPanel({
  category,
  recognizedText,
  onEdit,
  editLabel,
  conceptMd,
  solutionMd,
  answerMd,
  chatContent,
  chatFooter,
  figureContent,
  currentStep = null,
  resumeContent,
  diagnosisContent,
}: ResultPanelProps) {
  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-5 py-3">
        <h2 className="text-label-primary text-[17px] leading-[22px] font-[590]">풀이 결과</h2>
        <div className="flex flex-wrap items-center gap-2">
          {category ? <Badge variant="tint-blue">{category}</Badge> : null}
        </div>
      </div>

      <ResultPanelBody>
        <RecognizedProblemBar recognizedText={recognizedText} onEdit={onEdit} editLabel={editLabel} />
        {diagnosisContent}
        {conceptMd ? <ResultCard kind="concept" body={conceptMd} /> : null}
        {solutionMd ? <ResultCard kind="steps" body={solutionMd} currentStep={currentStep} /> : null}
        {figureContent !== undefined ? <FigureSlot>{figureContent}</FigureSlot> : null}
        {answerMd !== null ? <AnswerBox answerMd={answerMd} /> : null}
        {resumeContent}
        {chatContent}
      </ResultPanelBody>

      {chatFooter ? <div className="shrink-0 px-5 pt-2 pb-5">{chatFooter}</div> : null}
    </>
  );
}
