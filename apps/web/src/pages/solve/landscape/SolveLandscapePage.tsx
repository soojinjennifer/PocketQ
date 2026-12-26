import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import {
  HandwritingCanvas,
  type HandwritingCanvasHandle,
} from "../../../features/drawing-canvas/HandwritingCanvas";
import { HandwritingHighlightOverlay } from "../../../features/drawing-canvas/HandwritingHighlightOverlay";
import { SubscriptionRequiredModal } from "../../../features/billing/SubscriptionRequiredModal";
import { OverseasConsentRequiredModal } from "../../../features/overseas-consent/OverseasConsentRequiredModal";
import { PenRail } from "../../../features/drawing-canvas/PenRail";
import {
  RECOGNIZE_CONNECTION_ERROR_DESCRIPTION,
  RECOGNIZE_CONNECTION_ERROR_TITLE,
} from "../../../features/problem-recognition/connectionErrorMessage";
import { SolveScroll } from "../../../features/drawing-canvas/SolveScroll";
import { AnswerBox } from "../../../features/ai-solution/AnswerBox";
import { DiagnosisCard } from "../../../features/ai-solution/DiagnosisCard";
import { parseStreamingSolve } from "../../../features/ai-solution/parseStreamingSolve";
import { RecognizedProblemBar } from "../../../features/ai-solution/RecognizedProblemBar";
import { ResultCard } from "../../../features/ai-solution/ResultCard";
import { ResultPanel } from "../../../features/ai-solution/ResultPanel";
import { ResultPanelBody } from "../../../features/ai-solution/ResultPanelBody";
import { ResultPanelShell, type ResultPanelWidth } from "../../../features/ai-solution/ResultPanelShell";
import { ResumeModeBar } from "../../../features/ai-solution/ResumeModeBar";
import { ResumeResultCard } from "../../../features/ai-solution/ResumeResultCard";
import { WorkLineList } from "../../../features/ai-solution/WorkLineList";
import { figureSlotContent } from "../../../features/figure-visualization/LazySolutionFigures";
import { ChatBubble } from "../../../features/follow-up-chat/ChatBubble";
import { ChatFooter, type ChatFooterHandle } from "../../../features/follow-up-chat/ChatFooter";
import { SuggestionPill } from "../../../features/follow-up-chat/SuggestionPill";
import { useHasSolveWorkInProgress } from "../../../features/problem-input/useHasSolveWorkInProgress";
import { useProblemInput } from "../../../features/problem-input/useProblemInput";
import { ActionBar } from "../../../features/solve-session/ActionBar";
import { LeaveSolveModal } from "../../../features/solve-session/LeaveSolveModal";
import { SolveHeader } from "../../../features/solve-session/SolveHeader";
import { useLeaveSolve } from "../../../features/solve-session/useLeaveSolve";
import { isPaywallErrorKind } from "../../../shared/api/aiErrorKind";
import { useBodyClass } from "../../../shared/lib/dom/useBodyClass";
import { deriveHighlightRegion } from "../../../shared/lib/solve/deriveHighlightRegion";
import { deriveWorkLineJudgments } from "../../../shared/lib/solve/deriveWorkLineJudgments";
import { LoadingMark } from "../../../shared/ui/loading-mark/LoadingMark";
import { Modal } from "../../../shared/ui/modal/Modal";
import { ModalScope } from "../../../shared/ui/modal-scope/ModalScope";

// 도형 슬롯 조립(`figureSlotContent`)은 Stage 5에서 `features/figure-visualization/LazySolutionFigures`로 옮겼다(MyPage와 공용).

/**
 * CHAT에 넘길 단계 맥락(Stage 5, 계획 §3.7) — 웹 플래그 on일 때만 `[{ step, source }]`(step: 1~N, null = 최종), off면 빈
 * 배열이라 `sendChatMessage(question)`과 같은 호출이 되어 요청 본문이 기존과 바이트 단위로 같다. 도형 자체는 보내지 않는다.
 * `source`(장부 §8.16 B-1)는 그 단계가 어느 결과의 단계인지다 — AI 풀이 분기는 "solve", 진단·이어풀기 분기는 "resume".
 * 같은 문제에 두 결과가 함께 있어도(결과 "수정" 뒤 다시 진단) 서버가 학생이 보고 있는 결과로 맥락을 고른다.
 */
function chatFigureContextArgs(
  step: number | null,
  source: "solve" | "resume",
): [] | [{ step: number | null; source: "solve" | "resume" }] {
  return import.meta.env.VITE_FIGURES_ENABLED === "true" ? [{ step, source }] : [];
}

/**
 * `/solve/landscape` — 문제풀기 결과 단계. `/solve/pencilcanvas`의 "풀기" 버튼 클릭 후 진입한다.
 * Pen Rail과 필기 캔버스를 동일하게 포함해서 결과 화면에서도 계속 필기할 수 있게 한다.
 *
 * 결과 표시: 제출을 시작한 순간(`isSubmitting || streamedText.length > 0`)부터 성공
 * (`isResultReady`)까지 `ResultPanelShell` 하나를 항상 같은 DOM 요소로 유지한 채, 그 안의
 * 콘텐츠만 로딩용 ↔ 완료용(`ResultPanel`)으로 전환한다(오너 iPad 실사용 중 발견: 로딩 박스와
 * Result Panel이 서로 다른 위치·스타일에 각각 마운트되어 "다른 곳에서 갑자기 나타나는" 것처럼
 * 보이던 문제 수정, 2026-08-14). 셸을 두 조건부 블록으로 나누지 않는 이유는 그렇게 하면 React가
 * 서로 다른 엘리먼트로 인식해 성공 시점에 마운트 애니메이션이 다시 재생되기 때문이다.
 *
 * 로딩 중 콘텐츠도 완료 후와 같은 카드 구조를 쓴다 — `streamedText`(누적 raw 텍스트)를 매 렌더마다
 * `parseStreamingSolve`로 헤더 기준 파싱해서, 아직 스트리밍 중이라도 도착한 섹션(관련 개념/단계별
 * 풀이/최종 답)만큼 `ResultCard`/`AnswerBox`를 그대로 채워 넣는다. 완료 시점에 구조화된
 * `ResultPanel`로 전환되어도 같은 컴포넌트들이 같은 자리에 있으므로 "깜빡이며 바뀌는" 느낌이 없다
 * (오너 요청, 2026-08-14). 헤더가 하나도 도착하지 않았을 때만 `LoadingMark`(브랜드 마크 펄스
 * 로딩)를 보여준다(오너 요청, 2026-08-16 — Claude 자체 채팅 UI처럼 진행 중임을 알리기 위함).
 */
export function SolveLandscapePage() {
  // iOS 키보드/받아쓰기 툴바가 후속 질문 입력창(`ChatFooter`)에 포커스될 때 body 전체가
  // scroll-into-view로 밀려 이 화면의 absolute 레이아웃(PenRail/SolveScroll 등)이 함께 끌려
  // 올라가는 것을 막는다(`shared/styles/textures.css`의 `.solve-viewport-lock` JSDoc 참고).
  useBodyClass("solve-viewport-lock");

  const {
    strokes,
    tool,
    setTool,
    commitStroke,
    undoStroke,
    redoStroke,
    clearStrokes,
    canUndoStroke,
    canRedoStroke,
    workStrokes,
    workTool,
    setWorkTool,
    commitWorkStroke,
    undoWorkStroke,
    redoWorkStroke,
    clearWorkStrokes,
    canUndoWorkStroke,
    canRedoWorkStroke,
    hasProblemInput,
    startNewProblem,
    submitProblem,
    resumeFromHistory,
    problemId,
    recognizeStatus,
    isRecognizeConnectionError,
    recognizeErrorKind,
    recognizedText,
    solveStatus,
    solveErrorKind,
    submitErrorMessage,
    streamedText,
    solveResult,
    solveFiguresPhase,
    suggestedQuestions,
    resetSubmission,
    chatMessages,
    chatStatus,
    chatErrorMessage,
    chatErrorKind,
    dismissChatError,
    sendChatMessage,
    workLines,
    recognizeWorkStatus,
    resetRecognizeWork,
    diagnosis,
    diagnoseStatus,
    resetDiagnose,
    resumeMode,
    resumeStatus,
    resumeSolution,
    resumeFiguresPhase,
    resumeErrorMessage,
    resumeErrorKind,
    startResume,
    resetResume,
    returnToWorkFromResult,
  } = useProblemInput();
  const leaveSolve = useLeaveSolve(useHasSolveWorkInProgress());

  // 마이페이지 "다시 풀기"로 진입한 경우(`RecognizedProblemBar`의 "다시 풀기" → `/solve/landscape`),
  // 사진/필기 재입력 없이 저장된 인식 결과를 재수화하고 곧바로 풀이를 시작한다. 마이페이지는
  // `ProblemInputProvider` 트리 밖이라 상태를 직접 넘길 수 없어서, 의도만 라우터 state로 전달받아
  // Provider 안쪽인 이 페이지에서 트리거한다.
  const location = useLocation();
  const navigate = useNavigate();
  const resumeAttemptedRef = useRef(false);

  useEffect(() => {
    const resumeProblemId = (location.state as { resumeProblemId?: string } | null)?.resumeProblemId;
    if (!resumeProblemId || resumeAttemptedRef.current || problemId !== null) {
      return;
    }
    resumeAttemptedRef.current = true;
    void resumeFromHistory(resumeProblemId);
    // 소비한 state는 즉시 비운다(새로고침 시 중복 재수화 방지, 뒤로가기 시 이상 동작 방지).
    // 이 시점에는 아직 problemId가 없지만 `RequireProblemInputGuard`가 `recognizeStatus`도 보고
    // 있어 `/camera`로 튕기지 않는다(가드 JSDoc 참고).
    void navigate(location.pathname, { replace: true, state: null });
  }, [location, navigate, problemId, resumeFromHistory]);

  // `ChatFooter`(Footer)는 `ResultPanel`의 `chatContent`/`chatFooter` 슬롯으로 나뉘어 DOM 상
  // 분리돼 있다 — `ResultPanel`(features/ai-solution)이 `features/follow-up-chat`를 직접
  // import하지 않게 하기 위한 구조(`ResultPanel` JSDoc 참고)라, 두 슬롯을 조립하는 이 페이지가
  // `ref`로 연결한다. 해시태그 pill(`onHashtagClick`)은 이 ref로 입력창을 채우고 포커스만 준다
  // (오너 확정: pill 클릭 → 입력창 채움 → 포커스 → 사용자 확인/수정 → 전송 버튼/Enter로만 제출).
  // 후속 질문 추천 pill(`SuggestionPill`, `suggestedQuestions`)은 이와 달리 `sendChatMessage`를
  // 직접 호출해 클릭 즉시 전송한다(오너 요청, 2026-09 — 아래 `chatContent` 참고).
  const chatFooterRef = useRef<ChatFooterHandle>(null);

  // 스크롤 앵커 패턴: `ResultPanel`의 `chatContent` 슬롯 맨 끝에 빈 앵커 요소를 두고, 새 메시지/로딩
  // 인디케이터가 추가될 때마다 이 요소로 스크롤한다. `ResultPanel`/`ResultPanelShell`은 스크롤
  // 컨테이너(`overflow-y-auto`)만 소유할 뿐 이 로직을 몰라도 된다 — `scrollIntoView`는 가장 가까운
  // 스크롤 가능한 조상을 스크롤하므로 앵커가 그 컨테이너 안에 있기만 하면 된다(오너 iPad 실사용 중
  // 발견: 새 질문/로딩이 스크롤 영역 밖으로 밀려나 안 보이던 문제 수정, 2026-08-16).
  const chatEndRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [chatMessages.length, chatStatus]);

  // "수정" 흐름 — 오너 확정 UX(2026-09, `267-607`/`365-1275` 목적지 재정의): 결과 화면에서 "수정"을
  // 누르면 안내 메시지를 띄우고, 확인하면 결과/진단 진행 상태만 초기화한 뒤 문제 인식이 이미 끝난
  // `/solve/pencilcanvas` WORK 단계로 돌아간다 — 그 화면에서 `RecognizedChip`이 다시 표시되므로,
  // 학생은 거기서 (이미 구현된) "인식 수정"/"인식 취소"를 눌러 실제로 문제 인식을 고칠 수 있다.
  const [isReinputModalOpen, setIsReinputModalOpen] = useState(false);
  // "#개념설명" 해시태그 pill 토글 상태(DIAG 결과 화면 전용, 패널 폭 Extend/Default와 무관한 로컬
  // state — 오너 확정). 켜지면 `diagnosis.conceptExplanations`를 관련 개념 카드로 보여준다.
  const [isConceptCardVisible, setIsConceptCardVisible] = useState(false);

  // PenRail+SolveScroll 그룹(오너 iPad 실기기 보고 수정, `38:21` 재실측 — landscape에도
  // `/solve/pencilcanvas`와 동일한 좌측 그룹이 있어야 한다). 진단 전(`strokes`)/후(`workStrokes`)
  // 두 분기는 서로 다른 조건부 렌더링 블록으로 배타적으로 마운트되므로(둘이 동시에 보이는 경우가
  // 없다) ref/state 하나를 공유해도 안전하다 — `SolvePencilcanvasPage`의 `workCanvasRef` 명명
  // 패턴을 그대로 재사용한다.
  const canvasScrollRef = useRef<HandwritingCanvasHandle>(null);
  const [canvasScrollRatio, setCanvasScrollRatio] = useState(0);
  const [isCanvasScrollable, setIsCanvasScrollable] = useState(false);

  const handleRequestReinput = () => setIsReinputModalOpen(true);

  const handleReinputConfirm = () => {
    setIsReinputModalOpen(false);
    // 결과/진단 진행 상태만 초기화하고 문제 인식(`problemId`/`recognizedText`)과 학생이 이미 쓴
    // 풀이(`workStrokes`)는 그대로 보존한 채 WORK 화면으로 돌아간다(위 "수정" 흐름 JSDoc 참고).
    returnToWorkFromResult();
    void navigate("/solve/pencilcanvas");
  };

  // WorkLineList "수정" 링크(오너 확정, 2026-09) — 인식된 학생 풀이가 틀렸을 때 WORK 캔버스로
  // 돌아가 고쳐서 재인식할 수 있게 한다. recognizeWork/diagnose 상태만 초기화하고 WORK 캔버스의
  // 필기 스트로크(`workStrokes`) 자체는 지우지 않는다 — 학생이 지우개로 일부만 고칠 수 있어야
  // 하는 게 의도된 동작이다.
  const handleEditWork = () => {
    resetRecognizeWork();
    resetDiagnose();
    // 이전 진단에 딸려 있던 이어풀기 결과도 더 이상 유효하지 않다 — WORK로 돌아가 학생 풀이를
    // 고치면 진단이 다시 실행돼야 하므로 남겨두지 않는다.
    resetResume();
    void navigate("/solve/pencilcanvas");
  };

  // WORK-4("아직 못 풀겠어요", 기존 solve 재사용)와 SOLVE-2("봐 주세요", recognizeWork → diagnose
  // 2단계) 중 어느 경로로 도달했든 제출 진행 중 상태를 함께 반영한다(오너 확정 §4b).
  const isSubmitting =
    recognizeStatus === "loading" ||
    solveStatus === "loading" ||
    recognizeWorkStatus === "loading" ||
    diagnoseStatus === "loading";
  const isRecognizeError = recognizeStatus === "error";
  const hasError = isRecognizeError || solveStatus === "error";
  // 실패 종류(`shared/api/aiErrorKind`) — 402(`subscription_required`)면 기존 오류 팝업·인라인 오류 대신 결제 유도
  // 팝업 하나만 띄우고, 닫으면 그 요청의 기존 정리 함수를 부른다. 429(`rate_limited`)는 기존 제목 + 서버 문구.
  const submitErrorKind = isRecognizeError ? recognizeErrorKind : solveErrorKind;
  const submitRateLimitedMessage = submitErrorKind === "rate_limited" ? submitErrorMessage : null;
  // 403(`overseas_consent_required`, 국외 이전 동의 철회·거부)은 402보다 먼저 본다(서버도 동의 검사가 이용 권한 앞) — 같은 자리에
  // "해외 서버 이용 동의 필요" 팝업 하나만 띄우고, 닫으면 같은 정리 함수를 부른다.
  const isSubmitConsentError = hasError && submitErrorKind === "overseas_consent_required";
  const isResumeConsentError = resumeStatus === "error" && resumeErrorKind === "overseas_consent_required";
  const isChatConsentError = chatStatus === "error" && chatErrorKind === "overseas_consent_required";
  const dismissConsentError = isSubmitConsentError
    ? resetSubmission
    : isResumeConsentError
      ? resetResume
      : isChatConsentError
        ? dismissChatError
        : null;
  // 402는 `subscription_required`·`credits_exhausted`(크레딧 부족, BILL-12D) 둘 다 결제 유도 팝업이다(`isPaywallErrorKind`).
  const isSubmitSubscriptionError = hasError && isPaywallErrorKind(submitErrorKind);
  const isResumeSubscriptionError = resumeStatus === "error" && isPaywallErrorKind(resumeErrorKind);
  const isChatSubscriptionError = chatStatus === "error" && isPaywallErrorKind(chatErrorKind);
  const dismissSubscriptionError = dismissConsentError
    ? null
    : isSubmitSubscriptionError
      ? resetSubmission
      : isResumeSubscriptionError
        ? resetResume
        : isChatSubscriptionError
          ? dismissChatError
          : null;
  const subscriptionErrorKind = isSubmitSubscriptionError
    ? submitErrorKind
    : isResumeSubscriptionError
      ? resumeErrorKind
      : isChatSubscriptionError
        ? chatErrorKind
        : null;
  const isSubmitPopupError = isSubmitConsentError || isSubmitSubscriptionError;
  const isResumePopupError = isResumeConsentError || isResumeSubscriptionError;
  const chatInlineErrorMessage = isChatSubscriptionError || isChatConsentError ? null : chatErrorMessage;
  const isResultReady = solveStatus === "success" && solveResult !== null;
  // SOLVE-2(진단) 경로의 결과 준비 상태 — `isResultReady`(WORK-4/solve 경로)와 별개다.
  const isDiagnosisReady = diagnoseStatus === "success" && diagnosis !== null;
  // 진단(DIAG) 단계에서만 "막힌 지점" 하이라이트를 계산한다 — 학생이 실제로 쓴 WORK 캔버스
  // (`workStrokes`)와 그 인식 결과(`workLines`)를 진단 결과(`diagnosis.stallLine`)에 매핑한다
  // (오너 승인, work-order 6단계). `diagnosis.stallLine === null`(중단형)이거나 매핑 신뢰도가
  // 너무 낮으면 `deriveHighlightRegion`이 `null`을 반환해 오버레이가 아무것도 그리지 않는다.
  const highlightRegion =
    isDiagnosisReady && diagnosis ? deriveHighlightRegion(workStrokes, workLines ?? [], diagnosis) : null;
  // 제출을 시작한 시점부터 성공까지 `ResultPanelShell`을 항상 같은 DOM 요소로 유지한다(위 JSDoc
  // 참고) — 로딩용/완료용을 별개의 조건부 렌더링으로 나누지 않는다.
  const isPanelVisible = isSubmitting || streamedText.length > 0 || isResultReady || isDiagnosisReady;
  // 로딩 중에도 완료 후와 같은 카드 구조로 채워 넣기 위한 실시간 파싱(위 JSDoc 참고).
  // `isResultReady`가 되면 이 값은 더 이상 렌더링에 쓰이지 않는다.
  const { conceptSoFar, stepsSoFar, answerSoFar } = parseStreamingSolve(streamedText);
  const hasAnyStreamedSection = conceptSoFar !== null || stepsSoFar !== null || answerSoFar !== null;

  // `ResultPanelShell` 좌측 `ResultPanelResizeHandle`의 폭 상태. 새 제출이 시작돼 셸이 새로
  // 마운트되는 시점(`isPanelVisible`이 false→true로 바뀔 때)마다 `"default"`로 리셋해서, 이전
  // 문제에서 넓혀본 상태가 다음 문제까지 이어지지 않게 한다. `useEffect` 대신 React 공식
  // "prop이 바뀔 때 state 조정" 패턴(렌더 중 이전 값과 비교해 즉시 setState)을 사용한다 —
  // effect 안에서 setState하면 불필요한 커밋이 한 번 더 발생한다.
  const [panelWidth, setPanelWidth] = useState<ResultPanelWidth>("default");

  // 그림·단계 블록이 공유하는 현재 단계(Stage 4 §17.4): 1~N, null = 최종(기본). 새 요청·reset으로 결과가
  // 비면 최종으로 돌린다(렌더 중 이전 값 비교 패턴 — 아래 panelWidth 리셋과 같은 방식).
  const [solveStep, setSolveStep] = useState<number | null>(null);
  const [resumeStep, setResumeStep] = useState<number | null>(null);
  const [prevSolveResultEmpty, setPrevSolveResultEmpty] = useState(solveResult === null);
  if ((solveResult === null) !== prevSolveResultEmpty) {
    setPrevSolveResultEmpty(solveResult === null);
    if (solveResult === null) setSolveStep(null);
  }
  const [prevResumeSolutionEmpty, setPrevResumeSolutionEmpty] = useState(resumeSolution === null);
  if ((resumeSolution === null) !== prevResumeSolutionEmpty) {
    setPrevResumeSolutionEmpty(resumeSolution === null);
    if (resumeSolution === null) setResumeStep(null);
  }
  const [prevIsPanelVisible, setPrevIsPanelVisible] = useState(isPanelVisible);
  if (isPanelVisible !== prevIsPanelVisible) {
    setPrevIsPanelVisible(isPanelVisible);
    if (isPanelVisible) {
      setPanelWidth("default");
      // 이전 문제에서 열어뒀던 "#개념설명" 관련개념 카드 상태가 새 진단 결과로 이어지지 않게
      // 함께 리셋한다(재입력 후 새 문제 풀이 시작 시점, panelWidth 리셋과 동일 조건/위치).
      setIsConceptCardVisible(false);
    }
  }

  // 모달 자리(N-5): `ModalScope` overlay로 배경 래퍼 밖에 렌더한다 — 하나라도 열리면 배경(헤더·캔버스·결과 패널·ActionBar)이 `inert`가 된다.
  const modal = (
    <>
      {dismissConsentError ? <OverseasConsentRequiredModal onDismiss={dismissConsentError} /> : null}

      {dismissSubscriptionError ? (
        <SubscriptionRequiredModal
          onDismiss={dismissSubscriptionError}
          creditsExhausted={subscriptionErrorKind === "credits_exhausted"}
        />
      ) : null}

      {hasError && !isSubmitPopupError ? (
        <Modal
          icon="error"
          title={
            isRecognizeError
              ? isRecognizeConnectionError
                ? RECOGNIZE_CONNECTION_ERROR_TITLE
                : "문제를 인식하지 못했습니다"
              : "풀이를 만들지 못했습니다"
          }
          description={
            isRecognizeError
              ? isRecognizeConnectionError
                ? RECOGNIZE_CONNECTION_ERROR_DESCRIPTION
                : (submitRateLimitedMessage ?? "사진이나 손글씨가 선명하게 보이는지 확인하고 다시 시도해 주세요.")
              : (submitRateLimitedMessage ?? "잠시 후 다시 시도해 주세요.")
          }
          actionLabel="확인"
          onAction={resetSubmission}
        />
      ) : null}

      {resumeStatus === "error" && !isResumePopupError ? (
        <Modal
          icon="error"
          title="이어풀기를 만들지 못했습니다"
          description={resumeErrorMessage ?? "잠시 후 다시 시도해 주세요."}
          actionLabel="확인"
          onAction={resetResume}
        />
      ) : null}

      {/* RESUME-5: CAS 최종 답 검증에 실패한 이어풀기 결과는 카드로 보여주지 않고(위 `verified`
          조건 참고), 대신 재시도를 안내한다(PRD "재생성 또는 오류 안내로 대체", stage-qa-agent
          회귀 HIGH 결함 수정, 2026-09). 기존 이어풀기 에러 Modal과 동일한 패턴을 재사용한다. */}
      {resumeStatus === "success" && resumeSolution && !resumeSolution.verified ? (
        <Modal
          icon="error"
          title="이어풀기 검증에 실패했습니다"
          description="생성된 풀이의 최종 답을 확인하지 못했어요. 다시 시도해 주세요."
          actionLabel="확인"
          onAction={resetResume}
        />
      ) : null}

      {isReinputModalOpen ? (
        <Modal
          icon="check"
          title="문제를 다시 입력해주세요"
          description="결과 화면을 나가서 인식된 문제 화면으로 돌아갈까요? 인식이 잘못됐다면 그 화면에서 문제를 다시 촬영하거나 손글씨를 고쳐 쓸 수 있어요."
          actionLabel="확인"
          onAction={handleReinputConfirm}
        />
      ) : null}

      {leaveSolve.isConfirmOpen ? <LeaveSolveModal onLeave={leaveSolve.leave} onStay={leaveSolve.stay} /> : null}
    </>
  );

  return (
    <div className="bg-canvas-texture solve-no-callout relative h-dvh">
      <ModalScope overlay={modal}>
        <SolveHeader onLogoClick={leaveSolve.requestLeave} />

        {/* 캔버스/PenRail 소스 전환(오너 승인, work-order 6단계 발견 A 수정): 진단(DIAG) 결과가
            준비된 뒤에는 이 화면이 학생이 실제로 쓴 WORK 캔버스(`workStrokes`)를 보여줘야 한다 —
            이전에는 INPUT 캔버스(`strokes`)만 보여줘서 진단에 쓰인 필기 자체를 볼 수 없는 공백이
            있었다. 캔버스와 PenRail을 반드시 함께 전환한다(하나만 바꾸면 화면에 보이는 캔버스와
            지우개/undo가 서로 다른 버퍼를 참조하게 된다) — `SolvePencilcanvasPage.tsx`의 동일
            패턴 참고. 이로 인해 진단 화면의 지우개/undo가 진단에 쓰인 원본 필기를 지울 수 있는
            부작용이 있지만 단순함을 우선해 그대로 둔다(오너 승인). */}
        {isDiagnosisReady ? (
          <>
            <HandwritingHighlightOverlay region={highlightRegion} />
            <HandwritingCanvas
              ref={canvasScrollRef}
              strokes={workStrokes}
              tool={workTool}
              onCommitStroke={commitWorkStroke}
              onScrollRatioChange={setCanvasScrollRatio}
              onScrollableChange={setIsCanvasScrollable}
              scrollable
            />
            {/* PenRail+SolveScroll 그룹(`/solve/pencilcanvas` WORK 단계와 동일 패턴, 위 그룹 state
                주석 참고) — Figma(`38:21`) 실측 결과 이 화면에도 동일 좌표(wrapper left-5, 화면 세로
                중앙)로 같은 그룹이 있어야 한다. `gap-[14px]`는 Figma 실측값(PenRail/SolveScroll 간
                간격, work-order PenRail 5버튼 재구성 반영). 카메라 진입은 더 이상 `CameraRailButton`이
                아니라 `/solve/pencilcanvas` 상단 `InputModeToggle` "사진으로 문제 인식" 메뉴의 "사진 찍기"가
                담당한다(2026-09 사진/필기 토글로 대체, 2026-10 2버튼+메뉴로 개정). */}
            <div className="absolute top-1/2 left-5 z-10 flex -translate-y-1/2 flex-col items-center gap-[14px]">
              <PenRail
                positioned={false}
                activeTool={workTool}
                onSelectTool={setWorkTool}
                onUndo={undoWorkStroke}
                onRedo={redoWorkStroke}
                onClear={clearWorkStrokes}
                canUndo={canUndoWorkStroke}
                canRedo={canRedoWorkStroke}
              />
              <SolveScroll
                canvasRef={canvasScrollRef}
                currentRatio={canvasScrollRatio}
                disabled={!isCanvasScrollable}
              />
            </div>
          </>
        ) : (
          <>
            <HandwritingCanvas
              ref={canvasScrollRef}
              strokes={strokes}
              tool={tool}
              onCommitStroke={commitStroke}
              onScrollRatioChange={setCanvasScrollRatio}
              onScrollableChange={setIsCanvasScrollable}
              scrollable
            />
            <div className="absolute top-1/2 left-5 z-10 flex -translate-y-1/2 flex-col items-center gap-[14px]">
              <PenRail
                positioned={false}
                activeTool={tool}
                onSelectTool={setTool}
                onUndo={undoStroke}
                onRedo={redoStroke}
                onClear={clearStrokes}
                canUndo={canUndoStroke}
                canRedo={canRedoStroke}
              />
              <SolveScroll
                canvasRef={canvasScrollRef}
                currentRatio={canvasScrollRatio}
                disabled={!isCanvasScrollable}
              />
            </div>
          </>
        )}

        {/* Result Panel(`174:639`)은 화면 우측에 독립 도킹된 패널이다. design-agent가 Figma(`38:21`)를
            재실측한 결과, Default 상태에서도 Action Bar 우측 끝이 Result Panel 좌측 끝과 10px
            겹치는 것으로 나타나(오너 명시 확인, 2026-08-14) — Figma 원안 자체가 "겹치지 않게 우측
            공간을 예약"하는 구조가 아니라 "겹쳐도 z-index로 위에 얹는" 구조다. 이에 따라 ActionBar는
            더 이상 우측 예약폭(pr-*)을 두지 않고 화면 전체 폭 기준으로 정상 중앙정렬하며,
            `ResultPanelShell`이 더 높은 z-index로 그 위에 얹혀 필요하면 겹친다(아래 `ResultPanelShell`의
            z-20 참고). 결과 화면에서는 촬영 사진을 완전히 숨긴다(오너 확정, 2026-09-08 — Figma `38:21`
            재실측 결과 이 화면에 Problem Card 인스턴스 자체가 없음을 확인). 과거에는 "수정" 재촬영
            안내(`{needsRetake:true}`)만 예외로 남겨뒀지만, "수정"이 `/solve/pencilcanvas`로 이동하는
            흐름으로 바뀌면서(2026-09) 이 화면에는 더 이상 `ProblemCard` 렌더 지점 자체가 없다. */}

        {isPanelVisible ? (
          <ResultPanelShell
            width={panelWidth}
            onExtend={() => setPanelWidth("extend")}
            onBackToDefault={() => setPanelWidth("default")}
            onClose={() => setPanelWidth("close")}
            onOpen={() => setPanelWidth("default")}
          >
            {isResultReady && solveResult ? (
              <ResultPanel
                category={solveResult.conceptTags[0]}
                recognizedText={recognizedText ?? ""}
                onEdit={handleRequestReinput}
                conceptMd={solveResult.conceptMd}
                solutionMd={solveResult.solutionMd}
                answerMd={solveResult.answerMd}
                currentStep={solveStep}
                figureContent={figureSlotContent(solveFiguresPhase, solveResult.solutionMd, (Slot) => (
                  <Slot
                    phase={solveFiguresPhase}
                    figures={solveResult.figures}
                    solutionMd={solveResult.solutionMd}
                    step={solveStep}
                    onStepChange={setSolveStep}
                  />
                ))}
                chatContent={
                  <>
                    {/* 제안 질문 pill(Final QA MEDIUM-4) — 풀이 성공 직후 별도 AI 호출로 채워진다.
                        아직 안 왔거나(로딩 중) 실패했으면 행 자체를 그리지 않는다(선택적 보조 UI라
                        별도 로딩/에러 표시 없음). 클릭 시 입력창을 거치지 않고 곧바로 전송한다(오너
                        요청, 2026-09 — `sendChatMessage`가 빈/공백 질문·중복 전송 가드를 이미
                        갖추고 있어 안전하다). 해시태그 pill(아래 `onHashtagClick`)은 채움+포커스만
                        하는 기존 동작을 그대로 유지한다 — 오너가 이번에 언급한 대상이 아니다. */}
                    {suggestedQuestions && suggestedQuestions.length > 0 ? (
                      <div className="flex flex-wrap gap-2">
                        {suggestedQuestions.map((question) => (
                          <SuggestionPill
                            key={question}
                            label={question}
                            onClick={() => void sendChatMessage(question, ...chatFigureContextArgs(solveStep, "solve"))}
                          />
                        ))}
                      </div>
                    ) : null}
                    {chatMessages.map((message, index) => (
                      // 메시지는 항상 끝에만 추가되고 재정렬/삭제되지 않아 index를 key로 써도 안전하다.
                      <ChatBubble key={index} role={message.role} content={message.content} />
                    ))}
                    {/* 후속 질문 응답 대기 중: 마지막 메시지 다음, AI 답변이 도착하기 전까지 좌측
                        정렬로 표시한다(Claude 자체 채팅 UI 패턴, 오너 요청 2026-08-16). */}
                    {chatStatus === "submitting" ? (
                      <div className="flex justify-start">
                        <LoadingMark label="답변을 생성하는 중" />
                      </div>
                    ) : null}
                    <div ref={chatEndRef} />
                  </>
                }
                chatFooter={
                  <ChatFooter
                    ref={chatFooterRef}
                    // 해시태그 pill 콘텐츠는 실제 문제의 `conceptTags`를 그대로 재사용한다(새 텍스트를
                    // 발명하지 않기 위함) — 헤더 카테고리 배지(`conceptTags[0]`)와 일부 겹칠 수
                    // 있는데, 이를 제외할지는 Figma에 근거가 없어 결정 필요(오너 확인 필요).
                    hashtags={solveResult.conceptTags}
                    status={chatStatus}
                    errorMessage={chatInlineErrorMessage}
                    onSend={(question) => sendChatMessage(question, ...chatFigureContextArgs(solveStep, "solve"))}
                    // 오너 확정 UX: 해시태그 pill도 `SuggestionPill`과 동일하게 입력창을 채우고
                    // 포커스만 한다(자동 전송 없음). 정확한 문구 템플릿은 Figma/오너가 확정한 바
                    // 없어 결정 필요(오너 확인 필요) — 우선 자연스러운 문장으로 조립한다.
                    onHashtagClick={(tag) => chatFooterRef.current?.fillAndFocus(`${tag}에 대해 좀 더 설명해주세요`)}
                  />
                }
              />
            ) : isDiagnosisReady && diagnosis ? (
              // SOLVE-2(진단) 결과 콘텐츠 — `ResultPanel`은 concept/solution/answer(solve 결과)
              // 형태를 전제로 하는 컴포넌트라 진단 결과에는 맞지 않는다. 새 컴포넌트를 만들지 않고
              // 기존 조각(`RecognizedProblemBar`/`WorkLineList`/`DiagnosisCard`/`ResumeModeBar`/
              // `ResumeResultCard`)을 이 페이지가 직접 조립한다(오너 확정 §4b, RESUME 화면 연결은
              // 5단계 2차 — `docs/PROJECT_STATUS.md` §3.23).
              <>
                {/* Figma 원안(`253:67`) 헤더에는 "새 문제" 배지도 있지만, 하단 `ActionBar`
                    (RESULT 상태)에 이미 동작하는 "새 문제 풀기" 버튼이 있어 기능이 중복되고 이 배지는
                    `onClick`이 연결된 적 없는 죽은 UI였다 — 오너 결정으로 삭제했다(Figma 편차, 2026-09,
                    `docs/COMPONENT_MAP.md` §2 참고). */}
                <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-5 py-3">
                  <h2 className="text-label-primary text-[17px] leading-[22px] font-[590]">풀이 결과</h2>
                </div>
                <ResultPanelBody>
                  {recognizedText ? (
                    <RecognizedProblemBar recognizedText={recognizedText} onEdit={handleRequestReinput} />
                  ) : null}
                  <WorkLineList
                    lines={deriveWorkLineJudgments(workLines ?? [], diagnosis)}
                    onEdit={handleEditWork}
                  />
                  <DiagnosisCard diagnosis={diagnosis} />
                  {/* 이어풀기(RESUME) — Figma(`253:53`) 실측: Body 내 순서는 진단 → 이어풀기 →
                      추천 질문 pill → 관련개념 카드다(위 `isConceptCardVisible` 주석 참고). 진단
                      성공 시 자동으로 호출되지 않는다 — 사용자가 아래 버튼을 직접 눌러야
                      `startResume()`이 호출된다(오너 확정). */}
                  <ResumeModeBar
                    mode={resumeMode ?? "own"}
                    onModeChange={(mode) => void startResume(mode)}
                    ownModeDisabled={!diagnosis.isMethodApplicable}
                    applicabilityNote={diagnosis.methodApplicabilityNote}
                  />
                  {resumeStatus === "loading" ? (
                    <LoadingMark label="이어서 풀이를 만드는 중" />
                  ) : resumeStatus === "success" && resumeSolution && resumeSolution.verified ? (
                    <ResumeResultCard
                      solution={resumeSolution}
                      currentStep={resumeStep}
                      figureContent={figureSlotContent(resumeFiguresPhase, resumeSolution.solutionMd, (Slot) => (
                        <Slot
                          phase={resumeFiguresPhase}
                          figures={resumeSolution.figures}
                          solutionMd={resumeSolution.solutionMd}
                          step={resumeStep}
                          onStepChange={setResumeStep}
                        />
                      ))}
                    />
                  ) : null}
                  {suggestedQuestions && suggestedQuestions.length > 0 ? (
                    <div className="flex flex-wrap gap-2">
                      {suggestedQuestions.map((question) => (
                        <SuggestionPill
                          key={question}
                          label={question}
                          onClick={() => void sendChatMessage(question, ...chatFigureContextArgs(resumeStep, "resume"))}
                        />
                      ))}
                    </div>
                  ) : null}
                  {chatMessages.map((message, index) => (
                    <ChatBubble key={index} role={message.role} content={message.content} />
                  ))}
                  {chatStatus === "submitting" ? (
                    <div className="flex justify-start">
                      <LoadingMark label="답변을 생성하는 중" />
                    </div>
                  ) : null}
                  {/* "#개념설명" 해시태그 pill 토글(오너 확정) — 켜져 있을 때만 관련 개념 각각의
                      제목+설명을 `ResultCard`(kind="concept")로 보여준다. Figma(174:640) 실측: Body
                      내 순서는 진단 → 이어풀기 → 추천 질문 pill → 관련개념 카드(Footer 직전, 맨 아래). */}
                  {isConceptCardVisible && diagnosis.conceptExplanations.length > 0
                    ? diagnosis.conceptExplanations.map((concept) => (
                        <ResultCard
                          key={concept.name}
                          kind="concept"
                          title={concept.title}
                          body={concept.explanationMd}
                        />
                      ))
                    : null}
                  <div ref={chatEndRef} />
                </ResultPanelBody>
                {/* 후속 질문 입력창(`ChatFooter`) — solve-result 분기(`ResultPanel`의 `chatFooter` 슬롯)와
                    동일하게, 결과 준비 후(`isDiagnosisReady`)에만 보이도록 body와 형제로 둔다
                    (`ResultPanel.tsx`의 `chatFooter` 슬롯 렌더 패턴과 동일). */}
                <div className="shrink-0 px-5 pt-2 pb-5">
                  <ChatFooter
                    ref={chatFooterRef}
                    // Figma(`253:53`/`174:617~625`/`174:663~671`) 공통 4-패턴: "#개념설명"(고정, 항상
                    // 첫 번째) + 관련 개념 태그(가변 개수, `diagnosis.relatedConcepts`) + "#비슷한
                    // 문제"(고정, 항상 마지막).
                    hashtags={["개념설명", ...diagnosis.relatedConcepts, "비슷한 문제"]}
                    status={chatStatus}
                    errorMessage={chatInlineErrorMessage}
                    onSend={(question) => sendChatMessage(question, ...chatFigureContextArgs(resumeStep, "resume"))}
                    // "#개념설명"만 로컬 토글(관련 개념 카드 노출/숨김)로 처리하고, 그 외(개별 관련
                    // 개념 태그, "#비슷한 문제" 포함)는 기존 default 동작(입력창 채움+포커스)을 그대로
                    // 적용한다(오너 확정).
                    onHashtagClick={(tag) =>
                      tag === "개념설명"
                        ? setIsConceptCardVisible((prev) => !prev)
                        : chatFooterRef.current?.fillAndFocus(`${tag}에 대해 좀 더 설명해주세요`)
                    }
                  />
                </div>
              </>
            ) : (
              <ResultPanelBody padding="loading">
                {hasAnyStreamedSection ? (
                  <>
                    {recognizedText ? <RecognizedProblemBar recognizedText={recognizedText} /> : null}
                    {conceptSoFar ? <ResultCard kind="concept" body={conceptSoFar} /> : null}
                    {stepsSoFar ? <ResultCard kind="steps" body={stepsSoFar} streaming /> : null}
                    {answerSoFar ? <AnswerBox answerMd={answerSoFar} /> : null}
                  </>
                ) : (
                  <LoadingMark
                    label={
                      recognizeStatus === "loading"
                        ? "문제를 인식하는 중"
                        : recognizeWorkStatus === "loading"
                          ? "풀이를 인식하는 중"
                          : diagnoseStatus === "loading"
                            ? "진단하는 중"
                            : "풀이를 생성하는 중"
                    }
                  />
                )}
              </ResultPanelBody>
            )}
          </ResultPanelShell>
        ) : null}

        {/* Action Bar: Figma 실측(`Solve/Action Bar` 인스턴스 node 256:405, `3-1 · Solve/Pencilcanvas`
            `127:445` 내부) constraints.vertical=MAX(Bottom), 프레임 하단에서 정확히
            40px 여백. iPad Safari 하단 툴바/홈 인디케이터 회피를 위해 세이프에어리어 inset도 더한다.
            이전에는 좌측(캔버스) 영역 안에서만 중앙정렬되도록 우측 예약폭(pr-*)을 뒀지만,
            design-agent의 Figma(`38:21`) 재실측 결과 Default 상태에서도 Result Panel과 10px
            겹치는 것이 원안에 가까워(오너 명시 확인, 2026-08-14) 예약을 제거하고 화면 전체 폭
            기준으로 정상 중앙정렬한다 — 필요하면 `ResultPanelShell`(z-20)이 위에 겹쳐 보인다. */}
        <div className="pointer-events-auto absolute inset-x-0 bottom-[calc(env(safe-area-inset-bottom)+40px)] z-10">
          <div className="mx-auto w-fit">
            {/* "아직 못 풀겠어요"/"봐 주세요"(WORK 단계) 클릭은 `/solve/pencilcanvas`에서만 발생한다
                (오너 확정 §4b) — 이 화면은 WORK-4(`giveUp`)가 이미 트리거된 뒤 곧바로 이동해 온
                상태이거나(진행 중 solveStatus="loading"), SOLVE-2(`diagnose`)가 이미 성공한 뒤
                도달한 상태(RESULT 단계)라 실질적으로 두 버튼이 클릭 가능한 구간이 없다. `onRecognize`
                (기존 "수정" 이후 재제출 등 `submitProblem()` 경로)는 그대로 유지한다.
                RESULT 단계([1] 세그먼트가 "새 문제 풀기"로 전환된 상태)에서는 `startNewProblem()`으로
                전체 상태를 초기화한 뒤 `/solve/pencilcanvas`(INPUT 단계)로 돌아간다. `hasWorkInput`은
                이 페이지(RESULT 단계)의 세그먼트 강조 판단에는 쓰이지 않지만 타입상 필수라 WORK 캔버스
                보유 여부(`workLines !== null`)를 그대로 전달한다. */}
            <ActionBar
              problemId={problemId}
              hasProblemInput={hasProblemInput}
              hasWorkInput={workLines !== null}
              recognizeStatus={recognizeStatus}
              solveStatus={solveStatus}
              recognizeWorkStatus={recognizeWorkStatus}
              diagnoseStatus={diagnoseStatus}
              onRecognize={() => void submitProblem()}
              onNewProblem={() => {
                startNewProblem();
                void navigate("/solve/pencilcanvas");
              }}
            />
          </div>
        </div>
      </ModalScope>
    </div>
  );
}
