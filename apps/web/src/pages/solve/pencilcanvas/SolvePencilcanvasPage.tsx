import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { exportStrokesToJpegBlob } from "../../../shared/lib/canvas/exportStrokesToJpegBlob";
import { CANVAS_OCCLUDER_PROPS } from "../../../shared/lib/canvas/useOccluderMask";
import {
  HandwritingCanvas,
  type HandwritingCanvasHandle,
} from "../../../features/drawing-canvas/HandwritingCanvas";
import { hasAgreedToLatestConsent } from "../../../features/auth/signupConsent";
import { useAuth } from "../../../features/auth/useAuth";
import { SubscriptionRequiredModal } from "../../../features/billing/SubscriptionRequiredModal";
import { OverseasConsentRequiredModal } from "../../../features/overseas-consent/OverseasConsentRequiredModal";
import { PenRail } from "../../../features/drawing-canvas/PenRail";
import { LegalNoticeDialog } from "../../../features/notice/LegalNoticeDialog";
import { useLegalNotice } from "../../../features/notice/useLegalNotice";
import { SolveScroll } from "../../../features/drawing-canvas/SolveScroll";
import type { PhotoUploadErrorKind } from "../../../features/problem-input/preparePhotoForUpload";
import { usePhotoUpload } from "../../../features/problem-input/usePhotoUpload";
import {
  RECOGNIZE_CONNECTION_ERROR_DESCRIPTION,
  RECOGNIZE_CONNECTION_ERROR_TITLE,
} from "../../../features/problem-recognition/connectionErrorMessage";
import { useHasSolveWorkInProgress } from "../../../features/problem-input/useHasSolveWorkInProgress";
import { useProblemInput } from "../../../features/problem-input/useProblemInput";
import { ActionBar } from "../../../features/solve-session/ActionBar";
import { EmptyStateHint } from "../../../features/solve-session/EmptyStateHint";
import {
  InputModeToggle,
  type InputMode,
  type PhotoSource,
} from "../../../features/solve-session/InputModeToggle";
import { LeaveSolveModal } from "../../../features/solve-session/LeaveSolveModal";
import { ProblemCard, type ProblemCardData } from "../../../features/solve-session/ProblemCard";
import { RecognizedChip } from "../../../features/solve-session/RecognizedChip";
import { RecognizedProblemPopup } from "../../../features/solve-session/RecognizedProblemPopup";
import { SolveHeader } from "../../../features/solve-session/SolveHeader";
import { useLeaveSolve } from "../../../features/solve-session/useLeaveSolve";
import { isPaywallErrorKind } from "../../../shared/api/aiErrorKind";
import { useBodyClass } from "../../../shared/lib/dom/useBodyClass";
import { Modal } from "../../../shared/ui/modal/Modal";
import { ModalScope } from "../../../shared/ui/modal-scope/ModalScope";
import { LoadingMark } from "../../../shared/ui/loading-mark/LoadingMark";

/**
 * `/solve/pencilcanvas` — 문제풀기 입력/풀이(WORK) 단계(진입점). Figma 문제풀기 화면의
 * Logo/NavTabBar/PenRail/필기 캔버스/ProblemCard/ActionBar를 조립한다.
 *
 * 두 단계를 같은 라우트에서 조립한다(`docs/FRONTEND_IMPLEMENTATION_PLAN.md` §1.3.1 4b, 오너 확정):
 * - INPUT(`problemId === null`): 문제 사진/필기 입력 캔버스(`strokes`)를 보여준다. "문제 인식하기"
 *   클릭 시 `recognizeOnly()`(recognize만 실행, solve는 아직 호출하지 않는다)를 트리거하고, 이
 *   화면에 그대로 머무른다 — 성공하면 `problemId`가 채워지며 자동으로 WORK 단계로 전환된다.
 * - WORK(`problemId !== null`): 학생이 풀이를 쓰는 두 번째 캔버스(`workStrokes`)로 전환된다.
 *   "아직 못 풀겠어요"는 기존 `solve()`(개념+풀이 전체, 전용 힌트 엔드포인트 없음, 오너 확정)를
 *   재사용하는 `giveUp()`을 호출한 뒤 곧바로 `/solve/landscape`로 이동한다. "봐 주세요"는 1클릭으로
 *   캔버스 인식(`recognizeWork`)과 진단(`diagnose`)을 이어서 실행하고 성공하면 곧바로
 *   `/solve/landscape`로 이동한다(오너 확정, 2026-09: 중간 재확인 단계 제거) — 인식이 틀렸다면
 *   결과 화면(`WorkLineList`)의 "수정" 링크로 이 화면에 돌아와 캔버스를 고쳐 재인식할 수 있다.
 *
 * 마이페이지 History Row "다시풀기" 버튼(마이페이지 개선 4번)으로도 이 화면에 진입할 수 있다 —
 * `location.state.resumeToWorkProblemId`가 있으면 사진/필기 재입력 없이 `resumeToWork()`로 곧바로
 * WORK 단계까지 재수화한다(아래 effect 참고, `SolveLandscapePage`의 `resumeProblemId` 처리와 동일한
 * 패턴). solve()는 호출하지 않으므로 "봐 주세요"/"아직 못 풀겠어요"를 눌러야 다음 단계로 넘어간다.
 */

/** 사진 보관함 업로드(INPUT-4) 실패 안내 문구 — 오너 미확정 초안(Figma 없음). */
const PHOTO_UPLOAD_ERROR_MESSAGE: Record<PhotoUploadErrorKind, string> = {
  "not-image": "사진 파일만 올릴 수 있어요. 다른 파일을 선택해 주세요.",
  "decode-failed": "사진을 읽을 수 없어요. 다른 사진을 선택해 주세요.",
  "too-large": "사진 용량이 너무 커요. 더 작은 사진을 선택해 주세요.",
};

/**
 * INPUT 단계 `EmptyStateHint` 문구 — `InputModeToggle`(사진/필기) 선택에 따라 분기한다(Figma 원문
 * 그대로, 오너 확정). 공백/구두점을 임의로 정리하지 않는다: `photo.subtitle`은 "찍고"와 "하단에"
 * 사이 공백 2칸, `handwriting.title`은 끝에 공백 2칸, `handwriting.subtitle`은 "후" 다음 붙여쓰기를
 * Figma 원문 그대로 유지한다.
 */
const INPUT_EMPTY_STATE_HINT: Record<InputMode, { title: string; subtitle: string }> = {
  photo: {
    title: "문제집을 사진으로 찍어서 올리세요",
    subtitle:
      "한문제씩 사진 안에 문제 내용이 모두 들어오게 찍고  하단에 \"문제인식하기\" 버튼을 눌러 주세요",
  },
  handwriting: {
    title: "문제를 펜으로 쓰면 인식 할 수 있습니다.  ",
    subtitle:
      "한문제씩 또박또박 써주시면 인식이 더 잘 될 수 있어요. 다 쓴 후 \"문제 인식하기\"버튼을 눌러 주세요",
  },
};

export function SolvePencilcanvasPage() {
  // 이 화면 자체엔 현재 텍스트 입력창이 없지만, `/solve/landscape`와 동일하게 PenRail/SolveScroll을
  // absolute로 배치한다 — 이 그룹이 iOS 키보드/받아쓰기 툴바로 인한 body의 scroll-into-view에
  // 함께 끌려 올라가는 것을 막기 위해 두 화면에 동일하게 방어적으로 적용한다(`shared/styles/
  // textures.css`의 `.solve-viewport-lock` JSDoc 참고).
  useBodyClass("solve-viewport-lock");

  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  // D16: 개정 약관·방침에 이미 동의한 사용자는 고지 팝업 없이 배너만 본다.
  const legalNotice = useLegalNotice(user?.id, { hasCurrentConsent: hasAgreedToLatestConsent(user) });
  const {
    capturedImage,
    clearCapturedImage,
    lastInputType,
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
    recognizeOnly,
    giveUp,
    startNewProblem,
    resumeToWork,
    problemId,
    recognizeStatus,
    isRecognizeConnectionError,
    recognizeErrorKind,
    submitErrorMessage,
    recognizedText,
    solveStatus,
    workLines,
    recognizeWork,
    recognizeWorkStatus,
    recognizeWorkErrorKind,
    recognizeWorkErrorMessage,
    resetRecognizeWork,
    diagnose,
    diagnoseStatus,
    diagnoseErrorKind,
    diagnoseErrorMessage,
    resetDiagnose,
    resetSubmission,
    cancelRecognition,
    beginRecognitionEdit,
  } = useProblemInput();
  const leaveSolve = useLeaveSolve(useHasSolveWorkInProgress());

  const problemCardData: ProblemCardData = capturedImage
    ? { imageUrl: capturedImage.previewUrl }
    : null;
  const isWorkStage = problemId !== null;

  // 사진/필기 입력 토글(`InputModeToggle`, Figma `342-833`, 오너 UX 결정) — INPUT 단계 전용.
  // "사진으로 문제 인식"은 모드를 바꾸지 않고 [사진 보관함] [사진 찍기] 메뉴만 연다(2026-10 오너 결정).
  // "사진 찍기"는 곧바로 사진 모드로 바꾸고 `/camera`로 이동한다(카메라는 자동 호출되지 않는다).
  // "사진 보관함"은 라우팅 없이 기기 사진 선택 창만 열고(INPUT-4), 사진이 실제로 올라간 뒤
  // (`onUploaded`)에만 사진 모드로 바꾼다 — 메뉴나 선택 창을 취소하면 이전 모드가 유지된다.
  // "필기로 문제 인식"은 라우팅 없이 `EmptyStateHint`의 안내 문구만 필기 전용으로 바꾼다.
  const [inputMode, setInputMode] = useState<InputMode>("photo");
  const {
    openPicker,
    inputProps: photoUploadInputProps,
    isProcessing: isUploadProcessing,
    errorKind: photoUploadErrorKind,
    dismissError: dismissPhotoUploadError,
  } = usePhotoUpload({ onUploaded: () => setInputMode("photo") });
  // 업로드 처리 중(수백 ms)에는 토글 자체가 disabled지만, 곧 도착할 사진이 `onUploaded`로 마지막 선택을
  // 뒤집지 않도록 핸들러에서도 한 번 더 막는다.
  const handleSelectPhotoSource = (source: PhotoSource) => {
    if (isUploadProcessing) {
      return;
    }
    if (source === "library") {
      // 메뉴 항목 탭 핸들러 안에서 동기적으로 선택 창을 열어야 iOS가 막지 않는다.
      openPicker();
      return;
    }
    setInputMode("photo");
    void navigate("/camera");
  };
  const handleSelectHandwriting = () => {
    if (isUploadProcessing) {
      return;
    }
    setInputMode("handwriting");
    // 선택한 모드와 실제 인식 입력이 어긋나지 않도록 올라간 사진(촬영/보관함 공통)을 지운다(INPUT-4 ⑦).
    if (capturedImage !== null) {
      clearCapturedImage();
    }
  };
  // INPUT 캔버스도 WORK 캔버스와 동일하게 `scrollable`로 전환한다(오너 결정, 2026-09 — "항상
  // disabled 상시 표시"가 아니라 "실제 스크롤 가능 여부 기반"으로 통일). `inputCanvasRef`는 WORK
  // 단계의 `workCanvasRef`와 동일한 역할로 실제 `<HandwritingCanvas>`에 연결되고, `SolveScroll`의
  // 마커 탭 스크롤(`scrollToRatio`)이 이 ref를 통해 동작한다.
  const inputCanvasRef = useRef<HandwritingCanvasHandle>(null);
  const [inputScrollRatio, setInputScrollRatio] = useState(0);
  // 문제 입력이 짧아 스크롤할 필요가 없을 때 `SolveScroll`을 없애지 않고 비활성화만 하기 위한 상태
  // (WORK 단계 `isWorkScrollable`과 동일한 목적) — `HandwritingCanvas`의 `onScrollableChange`로
  // 콘텐츠 성장/축소 시마다 갱신된다.
  const [isInputScrollable, setIsInputScrollable] = useState(false);
  const hasWorkInput = workStrokes.length > 0 || workLines !== null;
  const isRecognizing = !isWorkStage && recognizeStatus === "loading";
  const isRecognizingWork = isWorkStage && recognizeWorkStatus === "loading";
  // "봐 주세요" 1클릭이 캔버스 인식(recognizeWork)과 진단(diagnose)을 순서대로 실행하는 동안(오너
  // 확정 흐름, /solve/landscape로 이동하기 전까지 이 화면에 머무른다) 로딩 표시가 recognizeWork
  // 완료 시점에 사라지고 diagnose가 끝날 때까지는 아무 표시가 없어 멈춘 것처럼 보이는 버그였다
  // (오너 실기기 보고) — diagnose 로딩도 함께 표시해 결과가 나오기 직전까지 로딩이 끊기지 않게 한다.
  const isDiagnosing = isWorkStage && diagnoseStatus === "loading";
  // "인식 취소" 버튼(오너 UX 결정: 인식취소 상시 배치) 비활성화 조건 — 재인식/진단이 진행 중일 때만
  // 막는 최소 방어(오너 확정, `useRecognizeWork`/`useDiagnose`에 세대 가드를 추가하는 근본 리팩터는
  // 이번 범위 밖).
  const isCancelRecognitionDisabled =
    recognizeWorkStatus === "loading" || diagnoseStatus === "loading";

  // 마이페이지 History Row "다시풀기" 버튼(마이페이지 개선 4번)으로 진입한 경우
  // (`location.state.resumeToWorkProblemId`), 사진/필기 재입력 없이 저장된 인식 결과를 재수화해
  // 곧바로 WORK 단계로 전환한다. 마이페이지는 `ProblemInputProvider` 트리 밖이라 상태를 직접 넘길
  // 수 없어서, 의도만 라우터 state로 전달받아 Provider 안쪽인 이 페이지에서 트리거한다
  // (`SolveLandscapePage`의 `resumeProblemId` 처리와 동일한 패턴).
  const resumeToWorkAttemptedRef = useRef(false);
  useEffect(() => {
    const resumeToWorkProblemId = (
      location.state as { resumeToWorkProblemId?: string } | null
    )?.resumeToWorkProblemId;
    if (!resumeToWorkProblemId || resumeToWorkAttemptedRef.current || problemId !== null) {
      return;
    }
    resumeToWorkAttemptedRef.current = true;
    void resumeToWork(resumeToWorkProblemId);
    // 소비한 state는 즉시 비운다(새로고침 시 중복 재수화 방지, 뒤로가기 시 이상 동작 방지).
    void navigate(location.pathname, { replace: true, state: null });
  }, [location, navigate, problemId, resumeToWork]);

  // 사진 인식 완료 → "문제가 인식되었습니다" 확인 팝업 → "계속하기"를 눌러야 WORK 캔버스로 전환되는
  // 게이트(Figma 신규, 오너 승인). 필기 입력에는 이 팝업이 없다(Figma에 필기 전용 variant가 없고
  // 팝업 카피가 "촬영한 문제" 사진 전제로 고정돼 있다) — `recognizeOnly()`가 성공한 뒤 WORK
  // 단계로의 전환 자체는 기존과 동일하게 `problemId`가 채워지는 즉시 일어나므로, 필기 입력이면
  // 이 상태가 계속 `false`로 남아 있어 기존과 똑같이 즉시 WORK 캔버스가 보인다.
  const [isRecognizedPreviewOpen, setIsRecognizedPreviewOpen] = useState(false);

  // SolveScroll(스크롤 인디케이터, WORK 단계 전용) 배선. `workCanvasRef`로 WORK 캔버스의
  // `scrollToRatio`/`isPenActive`를 호출하고, `onScrollRatioChange`로 받은 현재 비율을
  // `workScrollRatio`에 반영해 가장 가까운 마커를 강조한다.
  const workCanvasRef = useRef<HandwritingCanvasHandle>(null);
  const [workScrollRatio, setWorkScrollRatio] = useState(0);
  // 풀이가 짧아 스크롤할 필요가 없을 때 `SolveScroll`을 없애지 않고 비활성화만 하기 위한 상태
  // (오너 요청) — `HandwritingCanvas`의 `onScrollableChange`로 콘텐츠 성장/축소 시마다 갱신된다.
  const [isWorkScrollable, setIsWorkScrollable] = useState(false);

  // PenRail+SolveScroll 그룹화(오너 iPad 실기기 보고 수정): 이전에는 PenRail이 스스로
  // `top-1/2 -translate-y-1/2`로 화면 세로 중앙에 오고, SolveScroll은 그 실제 렌더링 위치를 측정해
  // 아래 16px에 배치했다 — PenRail *혼자만* 중앙에 오고 SolveScroll이 그 아래로 늘어지는 구조라
  // 뷰포트가 짧으면 SolveScroll이 화면 밖으로 잘렸다. 이제 `PenRail`을 `positioned={false}`로
  // 렌더링해 위치 클래스를 빼고, 이 페이지가 소유한 그룹 컨테이너 하나에 PenRail+SolveScroll을
  // `flex flex-col gap-4`(16px)로 함께 넣어 그룹 전체를 세로 중앙 정렬한다 — CSS만으로 배치되므로
  // 더 이상 ref로 실제 렌더링 위치를 측정할 필요가 없다(RecognizedChip도 §3.32 이후 PenRail 기준
  // 측정 없이 화면 상단 중앙에 정적으로 고정되어, 이 페이지에는 더 이상 위치 측정용 ref가 없다).

  // RecognizedChip 확장 토글(work-order 2차, 오너 확정). 위치는 축소/확장 모두 동일하다 — 화면
  // 상단 중앙(Figma `267:607`/`38:21` 두 프레임 모두 동일 좌표, x=400 y=98, 1194×834 프레임 기준,
  // 오너 확정 — iPad 실기기에서 "PenRail 우측 고정"안을 확인한 뒤 철회 요청). 항상 같은 DOM
  // 위치(아래 `top-[90px]` 컨테이너)에 렌더링하고 `isExpanded` prop만 바꾸므로 별도의 autoFocus
  // 플래그 없이도 포커스가 자연히 유지된다. WORK 단계를 벗어나면(예: "새 문제") 다음 WORK 진입 시
  // 항상 축소 상태로 시작하도록 초기화한다. 이펙트에서 setState를 호출하면 추가 렌더 패스가
  // 생기므로(react-hooks/set-state-in-effect), 렌더링 중 이전 값과 비교해 바로 조정하는 React
  // 공식 패턴("Adjusting state when a prop changes")을 쓴다.
  const [isRecognizedChipExpanded, setIsRecognizedChipExpanded] = useState(false);
  const [prevIsWorkStage, setPrevIsWorkStage] = useState(isWorkStage);
  if (isWorkStage !== prevIsWorkStage) {
    setPrevIsWorkStage(isWorkStage);
    if (!isWorkStage) {
      setIsRecognizedChipExpanded(false);
    }
  }

  const handleRecognize = async () => {
    // `capturedImage`가 이 호출 시작 시점에 있었는지로 사진 입력 여부를 판단한다(React state
    // setter는 비동기로 반영되므로, `recognizeOnly()`가 내부적으로 갱신하는 `lastInputType`을
    // await 이후 이 클로저에서 읽으면 클릭 시점 값이 그대로 고정돼 있어 값이 갱신되지 않는다 —
    // `normalizeProblemInput`도 동일하게 `capturedImage` 유무로 `inputType`을 결정하므로 완전히
    // 동등한 판단 기준이다).
    const wasPhotoInput = capturedImage !== null;
    const recognizedProblemId = await recognizeOnly();
    if (recognizedProblemId && wasPhotoInput) {
      setIsRecognizedPreviewOpen(true);
    }
  };

  const handleGiveUp = () => {
    void giveUp();
    void navigate("/solve/landscape");
  };

  const handleDiagnose = async () => {
    if (!problemId) {
      return;
    }

    let currentWorkLines = workLines;
    if (currentWorkLines === null) {
      // WORK 단계 캔버스가 빈 상태(획 없음)면 조용히 무시한다(오너 확정, 방어적 처리).
      const imageBlob = await exportStrokesToJpegBlob(workStrokes);
      if (!imageBlob) {
        return;
      }
      currentWorkLines = await recognizeWork({ problemId, imageBlob });
      if (currentWorkLines === null) {
        return;
      }
    }

    const diagnosis = await diagnose({ problemId, workLines: currentWorkLines });
    if (diagnosis) {
      void navigate("/solve/landscape");
    }
  };

  // INPUT 단계(recognize) 실패는 이 화면에 그대로 머무르므로(더 이상 landscape로 자동 이동하지
  // 않는다) 에러 팝업도 이 화면에서 보여준다 — landscape가 쓰던 것과 동일한 문구/패턴을 그대로
  // 재사용한다(`resetSubmission`으로 재시도할 수 있게 한다).
  const isRecognizeError = recognizeStatus === "error";
  // WORK 단계(recognizeWork/diagnose) 실패도 이 화면에 머무른 채 보여준다.
  const isWorkError = recognizeWorkStatus === "error" || diagnoseStatus === "error";
  // 실패한 쪽의 오류 종류(`shared/api/aiErrorKind`) — 403(국외 이전 동의 철회·거부)이면 동의 팝업, 402면 결제 유도 팝업
  // (서버와 같이 403을 먼저 본다), 429면 서버 문구.
  const workErrorKind = recognizeWorkStatus === "error" ? recognizeWorkErrorKind : diagnoseErrorKind;
  const workErrorMessage = recognizeWorkStatus === "error" ? recognizeWorkErrorMessage : diagnoseErrorMessage;

  const handleDismissWorkError = () => {
    resetRecognizeWork();
    resetDiagnose();
  };

  // 모달 자리(N-5): `ModalScope` overlay로 배경 래퍼 밖에 렌더한다 — 열리면 배경(헤더·캔버스·ActionBar)이 `inert`가 된다.
  // 인식 미리보기 팝업이 열려 있으면 배경의 캔버스 등은 지금처럼 언마운트되고(아래) 오류 팝업 체인은 그리지 않는다.
  // 로고 확인 팝업은 사용자가 방금 연 것이라 맨 앞에 둔다 — 그사이 도착한 인식 결과·오류 팝업은 "계속 풀기" 뒤에 이어서 뜬다.
  const modal = leaveSolve.isConfirmOpen ? (
    <LeaveSolveModal onLeave={leaveSolve.leave} onStay={leaveSolve.stay} />
  ) : isRecognizedPreviewOpen ? (
    <RecognizedProblemPopup
      recognizedText={recognizedText}
      onContinue={() => setIsRecognizedPreviewOpen(false)}
      onCancelRecognition={() => {
        // `cancelRecognition()`은 이 팝업 자체의 열림/닫힘을 제어하는 페이지 로컬 state인
        // `isRecognizedPreviewOpen`을 건드리지 않는다(사진/필기/인식 결과 state만 초기화한다) —
        // 이 state를 여기서 함께 닫지 않으면 팝업이 `recognizedText`가 빈 채로 다시 렌더링되어
        // "인식취소"를 눌러도 빈 팝업이 멈춘 것처럼 남아 있는 버그가 있었다(실기기 보고).
        setIsRecognizedPreviewOpen(false);
        cancelRecognition();
      }}
    />
  ) : photoUploadErrorKind !== null ? (
    <Modal
      icon="error"
      title="사진을 올리지 못했습니다"
      description={PHOTO_UPLOAD_ERROR_MESSAGE[photoUploadErrorKind]}
      actionLabel="확인"
      onAction={dismissPhotoUploadError}
    />
  ) : isRecognizeError && recognizeErrorKind === "overseas_consent_required" ? (
    <OverseasConsentRequiredModal onDismiss={resetSubmission} />
  ) : isRecognizeError && isPaywallErrorKind(recognizeErrorKind) ? (
    <SubscriptionRequiredModal onDismiss={resetSubmission} creditsExhausted={recognizeErrorKind === "credits_exhausted"} />
  ) : isRecognizeError ? (
    <Modal
      icon="error"
      title={
        isRecognizeConnectionError
          ? RECOGNIZE_CONNECTION_ERROR_TITLE
          : "문제를 인식하지 못했습니다"
      }
      description={
        isRecognizeConnectionError
          ? RECOGNIZE_CONNECTION_ERROR_DESCRIPTION
          : ((recognizeErrorKind === "rate_limited" ? submitErrorMessage : null) ??
            "사진이나 손글씨가 선명하게 보이는지 확인하고 다시 시도해 주세요.")
      }
      actionLabel="확인"
      onAction={resetSubmission}
      cancelLabel="인식취소"
      onCancel={cancelRecognition}
    />
  ) : isWorkError && workErrorKind === "overseas_consent_required" ? (
    <OverseasConsentRequiredModal onDismiss={handleDismissWorkError} />
  ) : isWorkError && isPaywallErrorKind(workErrorKind) ? (
    <SubscriptionRequiredModal onDismiss={handleDismissWorkError} creditsExhausted={workErrorKind === "credits_exhausted"} />
  ) : isWorkError ? (
    <Modal
      icon="error"
      title={
        recognizeWorkStatus === "error"
          ? "풀이를 인식하지 못했습니다"
          : "진단하지 못했습니다"
      }
      description={(workErrorKind === "rate_limited" ? workErrorMessage : null) ?? "잠시 후 다시 시도해 주세요."}
      actionLabel="확인"
      onAction={handleDismissWorkError}
      cancelLabel="인식취소"
      onCancel={cancelRecognition}
    />
  ) : legalNotice.dialog ? (
    // NOTICE-1: 약관 개정 고지는 우선순위가 가장 낮다 — 인식·오류·402 팝업이 닫힌 뒤에 뜬다.
    <LegalNoticeDialog active={legalNotice.dialog} onAcknowledge={legalNotice.acknowledge} />
  ) : null;

  return (
    <div className="bg-canvas-texture solve-no-callout relative h-dvh">
      <ModalScope overlay={modal}>
        <SolveHeader onLogoClick={leaveSolve.requestLeave} />

        {/* 사진 보관함용 숨은 파일 input(INPUT-4) — "사진으로 문제 인식" 메뉴의 "사진 보관함"이 `openPicker()`로 연다. */}
        <input {...photoUploadInputProps} />

        {isRecognizedPreviewOpen ? null : (
          <>
            {isWorkStage ? (
              <>
                <HandwritingCanvas
                  ref={workCanvasRef}
                  strokes={workStrokes}
                  tool={workTool}
                  onCommitStroke={commitWorkStroke}
                  onScrollRatioChange={setWorkScrollRatio}
                  onScrollableChange={setIsWorkScrollable}
                  scrollable
                  maskOccluders
                />
                {/* PenRail+SolveScroll 그룹 컨테이너(오너 iPad 실기기 보고 수정) — PenRail을
                `positioned={false}`로 위치 클래스 없이 렌더링하고, 이 컨테이너가 대신
                `absolute top-1/2 left-5 z-10 -translate-y-1/2`로 화면 세로 중앙에 위치한다.
                `gap-[14px]`는 Figma 실측값(PenRail/SolveScroll 간 간격, work-order PenRail 5버튼
                재구성 반영). 카메라 진입은 더 이상 `CameraRailButton`이 아니라 상단 `InputModeToggle`
                "사진으로 문제 인식" 메뉴의 "사진 찍기"가 담당한다(2026-09 토글로 대체, 2026-10 메뉴로 개정). */}
                <div {...CANVAS_OCCLUDER_PROPS} className="absolute top-1/2 left-5 z-10 flex -translate-y-1/2 flex-col items-center gap-[14px]">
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
                    canvasRef={workCanvasRef}
                    currentRatio={workScrollRatio}
                    disabled={!isWorkScrollable}
                  />
                </div>
                {workStrokes.length === 0 ? (
                  <div className="pointer-events-none absolute inset-0 z-[5] flex items-center justify-center">
                    <EmptyStateHint
                      title="Apple Pencil이나 마우스로 풀어보세요"
                      subtitle="풀이를 쓸 수 있는 부분까지 쓰고 모르겠으면 '아직 못 풀겠어요'를 선택해 보세요"
                    />
                  </div>
                ) : null}
              </>
            ) : (
              <>
                <HandwritingCanvas
                  ref={inputCanvasRef}
                  strokes={strokes}
                  tool={tool}
                  onCommitStroke={commitStroke}
                  onScrollRatioChange={setInputScrollRatio}
                  onScrollableChange={setIsInputScrollable}
                  scrollable
                  maskOccluders
                  // INPUT 단계는 문제 하나만 짧게 입력해 WORK 단계 기본값(85%)까지 거의 도달하지 못하고
                  // `SolveScroll`이 계속 비활성으로 남는 오너 실기기 피드백(2026-09)이 있어, 화면 높이
                  // 45% 지점에 필기가 닿으면 곧바로 한 뷰포트 늘어나며 스크롤 가능 상태가 되도록 낮췄다.
                  // WORK 단계 호출부는 이 prop을 주지 않아 기존 85% 동작을 그대로 유지한다.
                  growthThresholdRatio={0.45}
                />
                {/* INPUT 단계도 WORK 단계와 동일하게 PenRail+SolveScroll을 한 그룹으로 묶는다 —
                `gap-[14px]`는 Figma 실측값(위 WORK 단계 그룹 컨테이너 주석 참고). INPUT 캔버스도
                WORK 캔버스와 동일한 `scrollable` 코드 경로를 타므로(오너 결정, 2026-09) `SolveScroll`은
                항상 `disabled`가 아니라 WORK 단계와 동일하게 실제 스크롤 가능 여부(`isInputScrollable`)를
                반영한다. */}
                <div {...CANVAS_OCCLUDER_PROPS} className="absolute top-1/2 left-5 z-10 flex -translate-y-1/2 flex-col items-center gap-[14px]">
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
                    canvasRef={inputCanvasRef}
                    currentRatio={inputScrollRatio}
                    disabled={!isInputScrollable}
                  />
                </div>
              </>
            )}

            {isUploadProcessing || isRecognizing || isRecognizingWork || isDiagnosing ? (
              <div className="pointer-events-none fixed inset-0 z-30 flex items-center justify-center">
                <LoadingMark
                  size={48}
                  label={
                    isUploadProcessing
                      ? "사진을 불러오는 중"
                      : isRecognizing
                        ? "문제를 인식하는 중"
                        : isRecognizingWork
                          ? "풀이를 인식하는 중"
                          : "진단하는 중"
                  }
                />
              </div>
            ) : null}

            {/* EmptyStateHint는 캔버스와 같은 레벨에서 개별 absolute 요소로 배치한다(PenRail/
            SolveHeader와 동일 패턴). EmptyStateHint와 ProblemCard는 오너 실기기 피드백(2026-09)으로
            서로 다른 세로 위치를 갖는다 — ProblemCard와 ActionBar는 아래 세로 흐름 컨테이너에서
            `InputModeToggle` 바로 아래/화면 하단에 배치된다(2026-10).

            EmptyStateHint(`problemCardData === null`, 학생이 아직 문제를 입력하지 않은 초기 상태)
            전용 래퍼: Figma(`260-423`) 재실측 결과 화면 프레임 전체 기준 `top: 50%;
            transform: translateY(-50%)`(세로 정중앙)에 위치해야 한다 — `top-1/2 -translate-y-1/2`로
            구현한다. `pointer-events-none`을 유지한다(`EmptyStateHint` 자신도 이미
            `pointer-events-none`이지만, 부모가 `pointer-events-auto`인 채로 안내 문구 영역을
            캔버스보다 위에서 가로채면 학생이 그 영역에서 펜으로 문제를 쓰기 시작할 때 입력이 캔버스에
            전혀 닿지 않는 P0 데드존 버그가 재현된다, iPad 실기기 보고).

            `strokes.length === 0` 조건 추가(오너 실기기 피드백, 2026-09): 필기 입력을 시작하면(획이
            하나라도 생기면) 이 안내문이 화면 중앙에서 필기를 가리지 않도록 사라져야 한다 — 학생이
            이미 쓰기 시작했다면 "문제를 사진으로 찍거나 손으로 써보세요" 안내는 더 이상 필요 없고
            오히려 방해가 된다. */}
            {!isWorkStage && problemCardData === null && strokes.length === 0 ? (
              <div className="pointer-events-none absolute inset-x-0 top-1/2 z-10 mx-auto w-fit -translate-y-1/2">
                <EmptyStateHint
                  title={INPUT_EMPTY_STATE_HINT[inputMode].title}
                  subtitle={INPUT_EMPTY_STATE_HINT[inputMode].subtitle}
                />
              </div>
            ) : null}

            {/* RecognizedChip(design-agent Figma 재조회로 확정 — `267:607`/`38:21` 두 프레임 모두
            동일 좌표 x=400 y=98, 1194×834 프레임 기준): 화면 상단 중앙에 고정한다 — 오너가 iPad
            실기기에서 "PenRail 그룹 우측 고정"안을 확인한 뒤 "왼쪽 치우침이 이상하다"며 철회를
            요청했다. 다른 상단 중앙 요소(`EmptyStateHint` 컨테이너, 위 참고)와 동일한
            `inset-x-0 + mx-auto` 패턴을 쓴다. 결정 필요: Figma 실측은 y=98px이지만, 기존
            `top-[90px]`(24+42+24 유도값)을 그대로 쓴다(8px 차이). INPUT 단계 ProblemCard는 2026-10부터
            토글 아래 세로 흐름 컨테이너로 옮겨져 더 이상 이 값을 공유하지 않는다. 축소/확장 상태 모두 같은 DOM 위치에 렌더링하고 `isExpanded` prop만
            바꾼다 — 이전에는 축소=화면 상단 중앙, 확장=PenRail 우측으로 서로 다른 DOM 위치에
            마운트되어 토글할 때마다 언마운트/재마운트가 일어나 포커스가 유실됐다. */}
            {isWorkStage && recognizedText ? (
              <div {...CANVAS_OCCLUDER_PROPS} className="pointer-events-auto absolute inset-x-0 top-[90px] z-10 mx-auto w-[400px] max-w-[calc(100%-3rem)]">
                <RecognizedChip
                  recognizedText={recognizedText}
                  isExpanded={isRecognizedChipExpanded}
                  onToggleExpand={() => setIsRecognizedChipExpanded((prev) => !prev)}
                  onCancelRecognition={
                    lastInputType === "handwriting" ? beginRecognitionEdit : cancelRecognition
                  }
                  isCancelDisabled={isCancelRecognitionDisabled}
                  imageUrl={lastInputType === "photo" ? (capturedImage?.previewUrl ?? null) : null}
                  inputMode={lastInputType === "handwriting" ? "handwriting" : "photo"}
                />
              </div>
            ) : null}

            {/* 상단 입력 방식 토글 + ProblemCard + 하단 ActionBar 세로 흐름 컨테이너(2026-10 오너 보고 수정).
            이전에는 토글(top-[78px], 높이 36px)과 ProblemCard(top-[90px]) 래퍼가 각각 absolute로 배치돼
            24px 겹쳤고(DOM상 뒤의 카드가 토글을 가림), 세로가 짧은 뷰포트에서는 카드가 ActionBar와도
            겹쳤다. 이제 하나의 `flex flex-col` 컨테이너가 위(top-[78px])와 아래(ActionBar 하단 여백)
            양쪽에 고정되고, 그 안에 토글 → 카드 → ActionBar(mt-auto로 맨 아래) 순서로 놓인다. 카드
            래퍼는 `min-h-0 overflow-y-auto`라 토글과 ActionBar가 차지하고 남은 공간만 쓰며 넘치면
            스크롤된다 — ActionBar 높이를 숫자로 예약하지 않고 실제 렌더링 높이를 그대로 반영한다.
            - top-[78px]: NavTabBar(top-6=24px + 실측 높이 42px) 바로 아래 12px(Figma 실측) = 78px.
            - bottom-[calc(env(safe-area-inset-bottom)+40px)]: ActionBar Figma 실측(`Solve/Action Bar`
              node 256:405, `127:445` 내부) constraints.vertical=MAX(Bottom), 프레임 하단에서 정확히 40px
              여백 + iPad Safari 하단 툴바/홈 인디케이터 대응 safe-area inset. 기존 ActionBar 래퍼의
              값을 이 컨테이너가 그대로 이어받아 두 값이 한 곳에서만 정의된다.
            - gap-[12px]: 토글 → 카드(→ ActionBar 최소) 간격. 같은 화면 NavTabBar → 토글 Figma 실측값 재사용.
            - 컨테이너 자체는 pointer-events-none이고 occluder가 아니다(빈 영역이 펜 입력을 막거나 잉크를
              가리면 안 된다). 토글/카드/ActionBar 래퍼만 pointer-events-auto + 잉크 가림 표식을 갖는다.
            - 토글 래퍼 `relative z-[1]`: 그 안의 "사진으로 문제 인식" 메뉴와 투명 scrim이 카드·ActionBar
              위에 그려진다. 이 컨테이너는 DOM상 마지막 z-10 오버레이라 scrim이 캔버스·PenRail·
              SolveHeader·ActionBar까지 모든 바깥 탭을 흡수한다(포털 없이 occluder 측정 범위 안에 유지).
            - 카드 래퍼: 가로 제약은 Figma "Left and Right"(STRETCH)를 반영한 w-[448px] + max-w.
            - ActionBar는 INPUT/WORK 두 단계 모두 같은 트리 위치에 렌더링해(앞 형제들은 조건부 슬롯)
              단계 전환 시 리마운트되지 않는다. WORK 단계에서는 토글/카드가 없어 ActionBar만 남는다.
            사진 인식 확인 팝업이 열려 있으면 problemId가 채워져 WORK 단계이므로 토글/카드는 보이지 않는다. */}
            <div className="pointer-events-none absolute inset-x-0 top-[78px] bottom-[calc(env(safe-area-inset-bottom)+40px)] z-10 flex flex-col items-center gap-[12px]">
              {!isWorkStage ? (
                <div {...CANVAS_OCCLUDER_PROPS} className="pointer-events-auto relative z-[1] shrink-0">
                  <InputModeToggle
                    mode={inputMode}
                    onSelectHandwriting={handleSelectHandwriting}
                    onSelectPhotoSource={handleSelectPhotoSource}
                    disabled={isUploadProcessing}
                  />
                </div>
              ) : null}
              {!isWorkStage && problemCardData !== null ? (
                <div {...CANVAS_OCCLUDER_PROPS} className="pointer-events-auto flex min-h-0 w-[448px] max-w-[calc(100%-3rem)] flex-col gap-[11px] overflow-y-auto">
                  <ProblemCard data={problemCardData} />
                </div>
              ) : null}
              <div {...CANVAS_OCCLUDER_PROPS} className="pointer-events-auto mt-auto shrink-0">
                <ActionBar
                  problemId={problemId}
                  // 업로드 처리 중에는 이전 사진(또는 필기)으로 인식이 시작돼 곧 교체될 사진과 어긋나지
                  // 않도록 "문제 인식하기"를 비활성으로 둔다.
                  hasProblemInput={hasProblemInput && !isUploadProcessing}
                  hasWorkInput={hasWorkInput}
                  recognizeStatus={recognizeStatus}
                  solveStatus={solveStatus}
                  recognizeWorkStatus={recognizeWorkStatus}
                  diagnoseStatus={diagnoseStatus}
                  onRecognize={() => void handleRecognize()}
                  onGiveUp={handleGiveUp}
                  onDiagnose={() => void handleDiagnose()}
                  onNewProblem={() => {
                    setIsRecognizedPreviewOpen(false);
                    startNewProblem();
                    void navigate("/solve/pencilcanvas");
                  }}
                />
              </div>
            </div>
          </>
        )}
      </ModalScope>
    </div>
  );
}
