import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Outlet } from "react-router";
import type { Grade, ResumeMode } from "shared-types";
import { useDiagnose, type DiagnoseInput } from "../ai-solution/useDiagnose";
import { useResumeStream } from "../ai-solution/useResumeStream";
import { useSolveStream } from "../ai-solution/useSolveStream";
import { useChatMessages } from "../follow-up-chat/useChatMessages";
import { useRecognizeProblem } from "../problem-recognition/useRecognizeProblem";
import { useRecognizeWork } from "../problem-recognition/useRecognizeWork";
import { exportStrokesToJpegBlob } from "../../shared/lib/canvas/exportStrokesToJpegBlob";
import { useDrawingStrokes } from "../../shared/lib/canvas/useDrawingStrokes";
import { getSuggestedQuestions } from "../../shared/api/suggestedQuestions";
import { blobToObjectUrl, revokeObjectUrl } from "../../shared/lib/image/objectUrl";
import { ProblemInputContext, type CapturedImage } from "./ProblemInputContext";
import { normalizeProblemInput } from "./normalizeProblemInput";

interface ProblemInputProviderProps {
  /** 로그인한 사용자의 학년. 인증 관련 로직은 `features/auth`(다른 feature) 소관이므로 이 컴포넌트는
   *  직접 조회하지 않고 상위(app 레이어, `ProblemInputRoute`)에서 주입받는다. */
  grade: Grade | null;
}

/**
 * `/solve/pencilcanvas`, `/solve/landscape`, `/camera`, `/camera/preview` 4개 라우트를 감싸는
 * route-scoped Provider. 사진 Blob과 필기 획(strokes) 상태를 메모리로만 보존해 라우트 전환 간
 * 유실되지 않게 한다(이전에는 페이지마다 각자 `useCameraSession`/`useDrawingStrokes`를 호출해서
 * 화면을 옮기면 상태가 사라지는 문제가 있었다).
 */
export function ProblemInputProvider({ grade }: ProblemInputProviderProps) {
  // 사진 입력
  const [capturedImage, setCapturedImageState] = useState<CapturedImage | null>(null);
  const previewUrlRef = useRef<string | null>(null);

  const setCapturedImage = useCallback((blob: Blob) => {
    if (previewUrlRef.current) {
      revokeObjectUrl(previewUrlRef.current);
    }
    const previewUrl = blobToObjectUrl(blob);
    previewUrlRef.current = previewUrl;
    setCapturedImageState({ blob, previewUrl });
  }, []);

  // recognize → solve 제출 오케스트레이션 — `clearCapturedImage`가 새 문제 시작 시점마다 채팅도
  // 함께 초기화해야 해서(PRD CHAT-9, 아래 참고) `problemId`/`resetChat`보다 먼저 선언한다.
  const {
    status: recognizeStatus,
    problemId,
    recognizedText,
    errorMessage: recognizeErrorMessage,
    isConnectionError: isRecognizeConnectionError,
    errorKind: recognizeErrorKind,
    recognize,
    resumeFromHistory: recognizeResumeFromHistory,
    reset: resetRecognize,
  } = useRecognizeProblem();
  const {
    status: solveStatus,
    streamedText,
    result: solveResult,
    errorMessage: solveErrorMessage,
    errorKind: solveErrorKind,
    solve,
    reset: resetSolve,
    figuresPhase: solveFiguresPhase,
  } = useSolveStream();

  // 후속 질문(채팅) — 이 Provider가 유일하게 `useChatMessages`를 호출한다(필기 획을
  // `useDrawingStrokes`로 옮긴 것과 동일한 패턴).
  const {
    messages: chatMessages,
    status: chatStatus,
    errorMessage: chatErrorMessage,
    errorKind: chatErrorKind,
    sendMessage: sendChatMessage,
    reset: resetChat,
    dismissError: dismissChatError,
  } = useChatMessages(problemId);

  // 학생 풀이 인식/진단(WORK/DIAG) — 이 Provider가 유일하게 `useRecognizeWork`/`useDiagnose`를
  // 호출한다(다른 recognize/solve/chat 훅과 동일한 소유권 이전 패턴). 4a-1 범위에서는 아직 어느
  // 화면에도 연결하지 않는다(화면 흐름 전환은 4b 범위).
  const {
    status: recognizeWorkStatus,
    workLines,
    errorMessage: recognizeWorkErrorMessage,
    errorKind: recognizeWorkErrorKind,
    recognizeWork,
    reset: resetRecognizeWork,
  } = useRecognizeWork();
  const {
    status: diagnoseStatus,
    diagnosis,
    errorMessage: diagnoseErrorMessage,
    errorKind: diagnoseErrorKind,
    diagnose: diagnoseRequest,
    reset: resetDiagnose,
  } = useDiagnose();
  const {
    status: resumeStatus,
    mode: resumeMode,
    streamedText: resumeStreamedText,
    result: resumeSolution,
    errorMessage: resumeErrorMessage,
    errorKind: resumeErrorKind,
    resume: resumeRequest,
    reset: resetResume,
    figuresPhase: resumeFiguresPhase,
  } = useResumeStream();

  const clearCapturedImage = useCallback(() => {
    if (previewUrlRef.current) {
      revokeObjectUrl(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    setCapturedImageState(null);
    // 사진 재촬영(`CameraPreviewPage`)/새 촬영 시작(`CameraCapturePage` 마운트)/성공적인 제출 직후
    // (아래 `submitProblem`)가 모두 이 함수를 거친다 — 이전 문제의 대화가 다음 문제로 이어지지
    // 않도록 항상 채팅 상태도 함께 초기화한다(PRD CHAT-9, plan-agent 지적 반영).
    resetChat();
  }, [resetChat]);

  // 컴포넌트가 완전히 해제될 때(예: /solve 서브트리를 완전히 벗어남)도 objectURL을 해제한다.
  useEffect(() => {
    return () => {
      if (previewUrlRef.current) {
        revokeObjectUrl(previewUrlRef.current);
        previewUrlRef.current = null;
      }
    };
  }, []);

  // 필기 입력 — 이 Provider가 유일하게 `useDrawingStrokes`를 호출한다(필기 유실 버그 근본 수정).
  const {
    strokes,
    tool,
    setTool,
    commitStroke,
    undo: undoStroke,
    redo: redoStroke,
    clear: clearStrokes,
    canUndo: canUndoStroke,
    canRedo: canRedoStroke,
  } = useDrawingStrokes();

  // WORK 단계(캔버스에 학생 풀이를 쓰는 중) 전용 필기 획 — INPUT 단계의 `strokes`(문제 사진/필기)와
  // 완전히 독립된 두 번째 인스턴스다. 이 Provider가 유일하게 소유하며(§3.5 필기 유실 버그 재발
  // 방지와 동일한 이유), 페이지는 직접 `useDrawingStrokes()`를 호출하지 않고 이 값만 소비한다.
  const {
    strokes: workStrokes,
    tool: workTool,
    setTool: setWorkTool,
    commitStroke: commitWorkStroke,
    undo: undoWorkStroke,
    redo: redoWorkStroke,
    clear: clearWorkStrokes,
    canUndo: canUndoWorkStroke,
    canRedo: canRedoWorkStroke,
  } = useDrawingStrokes();

  const hasCaptureData = capturedImage !== null;
  const hasProblemInput = hasCaptureData || strokes.length > 0;

  // 마지막으로 제출한 입력이 사진/필기 중 무엇이었는지 — "수정"(다시 입력) 흐름에서 어느 입력을
  // 초기화할지 판단하는 데 쓴다. 풀이가 성공하면 `capturedImage`는 지워지지만(아래
  // `clearCapturedImage` 호출) 이 값은 남아 있어야 결과 화면에서도 모달리티를 알 수 있다.
  const [lastInputType, setLastInputType] = useState<"photo" | "handwriting" | null>(null);

  // 후속 질문 제안 pill(Final QA MEDIUM-4) — 풀이 성공 직후 별도 AI 호출로 문제/풀이에 맞는 짧은
  // 질문 2개를 받는다. 선택적 보조 UI라 실패해도 조용히 숨긴다(별도 에러 UI 없음, 로딩 상태도
  // 노출하지 않는다 — "간단하게" 요청 반영).
  const [suggestedQuestions, setSuggestedQuestions] = useState<string[] | null>(null);
  const fetchSuggestedQuestions = useCallback(async (targetProblemId: string) => {
    try {
      const response = await getSuggestedQuestions(targetProblemId);
      setSuggestedQuestions(response.questions);
    } catch {
      setSuggestedQuestions(null);
    }
  }, [setSuggestedQuestions]);

  // RESULT 단계 "새 문제 풀기"(`startNewProblem`) 전용 플래그. 문제/입력을 초기화한 직후
  // `/solve/pencilcanvas`로 `navigate`하기 전까지의 짧은 순간에도 아직 새 입력(사진/필기)이 없어
  // `hasProblemInput`도 false다 — `RequireProblemInputGuard`가 이 순간을 "입력 없음"으로 오해해
  // `/camera`로 튕겨버리는 것을 막는다. 이 플래그가 켜져 있는 동안은 가드가 계속 `/solve/landscape`
  // 접근을 허용한다.
  const [isRequestingReinput, setIsRequestingReinput] = useState(false);

  const submitProblem = useCallback(async () => {
    if (!grade) {
      return;
    }

    // 새 제출이 시작됐으니 "수정" 대기 상태는 끝난다(가드가 이제 `hasProblemInput`/`problemId`
    // 자체로 접근을 판단하면 된다).
    setIsRequestingReinput(false);

    // "풀기" 클릭 즉시(=새 제출 시작 시점) 이전 문제의 채팅을 초기화한다(PRD CHAT-9). recognize가
    // 진행되는 동안에는 `solveStatus`/`solveResult`가 아직 이전 문제 값 그대로 남아있어(solve()
    // 시작 시점에야 리셋됨, `useSolveStream.ts` 참고) `isResultReady`가 계속 true이고 이전 결과
    // 패널이 그대로 보인다 — 그 사이에도 최소한 채팅만은 섞이지 않도록 여기서 먼저 비운다.
    resetChat();
    setSuggestedQuestions(null);

    const normalized = await normalizeProblemInput({
      photoBlob: capturedImage?.blob ?? null,
      strokes,
      grade,
      exportStrokes: exportStrokesToJpegBlob,
    });
    if (!normalized) {
      return;
    }
    setLastInputType(normalized.inputType);

    // 훅이 반환하는 값을 바로 쓴다(위 컨텍스트로 노출하는 `problemId` 상태는 아직 이 렌더에 반영되지
    // 않았을 수 있어 비동기 타이밍에 의존하지 않기 위함 — 기존 `submitProblem`의 `solution` 처리와
    // 같은 이유).
    const recognizedProblemId = await recognize({
      imageBlob: normalized.imageBlob,
      inputType: normalized.inputType,
      grade: normalized.grade,
    });
    if (!recognizedProblemId) {
      return;
    }

    // v2.0(SOLVE-1 폐기)부터는 개념설명/풀이를 사용자가 체크박스로 고르지 않는다 — `resumeFromHistory`
    // (아래)와 동일하게 항상 개념 + 풀이를 모두 요청한다.
    const solution = await solve({
      problemId: recognizedProblemId,
      options: { concept: true, solution: true },
    });
    // 오너 확정: 풀이 스트리밍이 성공적으로 끝나면 더 이상 필요 없는 사진 Blob 참조를 정리한다
    // (실패 시에는 재시도할 수 있어야 하므로 그대로 유지한다). `solve()`의 반환값으로 바로 판단해서
    // 훅 상태 업데이트의 비동기 타이밍(effect)에 의존하지 않는다. 단, 사진으로 입력한 경우
    // (`lastInputType === "photo"`)에는 결과 화면(`ProblemCard`)에 원본 사진을 계속 보여줘야 하므로
    // 정리하지 않는다(오너 확정, 2026-09).
    if (solution) {
      if (lastInputType !== "photo") {
        clearCapturedImage();
      }
      void fetchSuggestedQuestions(recognizedProblemId);
    }
  }, [
    grade,
    capturedImage,
    strokes,
    recognize,
    solve,
    clearCapturedImage,
    resetChat,
    fetchSuggestedQuestions,
    setSuggestedQuestions,
    lastInputType,
  ]);

  /**
   * "문제 인식하기"(INPUT 단계) 클릭 시 호출한다. `submitProblem()`과 입력 정규화 → recognize까지는
   * 완전히 동일하지만, 그 뒤 solve()를 호출하지 않고 WORK 단계(줄 단위 풀이 인식/진단)로 넘어간다 —
   * v2.0부터는 recognize와 solve(진단)가 분리된 두 단계이기 때문이다(오너 확정, 이번 4b 작업 범위).
   * `resetChat`/`suggestedQuestions` 초기화(PRD CHAT-9 재발 방지)는 `submitProblem`과 동일하게 그대로
   * 옮겨온다 — 새 문제 인식 시점마다 이전 문제의 채팅이 섞이지 않아야 하기 때문이다.
   */
  const recognizeOnly = useCallback(async (): Promise<string | null> => {
    if (!grade) {
      return null;
    }

    setIsRequestingReinput(false);
    resetChat();
    setSuggestedQuestions(null);

    const normalized = await normalizeProblemInput({
      photoBlob: capturedImage?.blob ?? null,
      strokes,
      grade,
      exportStrokes: exportStrokesToJpegBlob,
    });
    if (!normalized) {
      return null;
    }
    setLastInputType(normalized.inputType);

    return recognize({
      imageBlob: normalized.imageBlob,
      inputType: normalized.inputType,
      grade: normalized.grade,
    });
  }, [grade, capturedImage, strokes, recognize, resetChat, setSuggestedQuestions]);

  /**
   * WORK-4("아직 못 풀겠어요") 전용. 전용 힌트 엔드포인트를 새로 만들지 않고(오너 확정) 기존
   * `submitProblem()`의 후반부(solve → 성공 시 사진 정리 + 제안 질문 요청)를 그대로 재사용한다 —
   * `resetChat()`은 이미 `recognizeOnly()`가 새 문제 시작 시점에 호출했으므로 여기서 다시 부르지
   * 않는다(중복 호출 방지).
   */
  const giveUp = useCallback(async () => {
    if (!problemId) {
      return;
    }

    const solution = await solve({
      problemId,
      options: { concept: true, solution: true },
    });
    if (solution) {
      if (lastInputType !== "photo") {
        clearCapturedImage();
      }
      void fetchSuggestedQuestions(problemId);
    }
  }, [problemId, solve, clearCapturedImage, fetchSuggestedQuestions, lastInputType]);

  /**
   * 마이페이지 "다시 풀기" 경로. 사진/필기가 전혀 없는 상태에서 시작하므로 `normalizeProblemInput`을
   * 거치지 않고, 서버에 저장된 인식 결과를 그대로 재수화(`reopen`)한 뒤 곧바로 solve를 실행한다.
   * 그 외에는 `submitProblem`과 동일한 흐름·상태·에러 UI를 공유한다.
   */
  const resumeFromHistory = useCallback(
    async (historyProblemId: string): Promise<boolean> => {
      if (!grade) {
        return false;
      }

      // 새 문제를 시작하는 시점이므로 이전 문제의 대화를 먼저 비운다(PRD CHAT-9, `submitProblem` 동일).
      resetChat();
      setSuggestedQuestions(null);

      const resumedProblemId = await recognizeResumeFromHistory(historyProblemId);
      if (!resumedProblemId) {
        return false;
      }

      // 결정 필요(오너 확인 필요): "다시 풀기"에는 `ActionBar`의 개념설명/풀이 체크박스를 거치는 UX가
      // 없어 확정된 옵션 기준이 없다. 우선 개념 + 풀이를 모두 받는 것을 기본값으로 한다.
      const solution = await solve({
        problemId: resumedProblemId,
        options: { concept: true, solution: true },
      });
      if (solution) {
        void fetchSuggestedQuestions(resumedProblemId);
      }
      return solution !== null;
    },
    [grade, resetChat, recognizeResumeFromHistory, solve, fetchSuggestedQuestions, setSuggestedQuestions],
  );

  /**
   * 마이페이지 History Row "다시풀기" 버튼(마이페이지 개선 4번) 전용. `resumeFromHistory`(위)와
   * 이미지/텍스트를 서버에 재수화하는 첫 단계(`recognizeResumeFromHistory` → `reopen` API)는
   * 동일하지만, 그 뒤 `solve()`를 호출하지 않는다 — 오너 확정: "문제풀기 화면에 문제 인식이 이미
   * 된 것처럼 표시되어(문제 인식 버튼이 아니라 바로 풀 수 있는 WORK 단계) 다시 풀 수 있어야" 하기
   * 때문이다. `SolvePencilcanvasPage`의 `isWorkStage = problemId !== null` 판정을 그대로 타므로,
   * 이 함수가 성공하면(=`problemId`가 채워지면) 화면은 자동으로 WORK 캔버스로 전환된다.
   *
   * 새 문제를 시작하는 시점과 동일하므로 `startNewProblem()`과 같은 이유로 이전 문제의 부가
   * 상태(채팅/제안 질문/학생풀이인식/진단/이어풀기/INPUT·WORK 캔버스 획/사진)를 모두 초기화한다 —
   * 마이페이지는 `ProblemInputProvider` 트리 밖이라 이 호출 자체는 항상 Provider가 막 새로
   * 마운트된 시점(=이미 비어 있는 상태)에 일어나지만, 방어적으로 명시 초기화한다.
   */
  const resumeToWork = useCallback(
    async (historyProblemId: string): Promise<boolean> => {
      if (!grade) {
        return false;
      }

      resetChat();
      setSuggestedQuestions(null);
      resetRecognizeWork();
      resetDiagnose();
      resetResume();
      clearStrokes();
      clearWorkStrokes();
      clearCapturedImage();
      setLastInputType(null);

      const resumedProblemId = await recognizeResumeFromHistory(historyProblemId);
      return resumedProblemId !== null;
    },
    [
      grade,
      resetChat,
      setSuggestedQuestions,
      resetRecognizeWork,
      resetDiagnose,
      resetResume,
      clearStrokes,
      clearWorkStrokes,
      clearCapturedImage,
      setLastInputType,
      recognizeResumeFromHistory,
    ],
  );

  /**
   * RESULT 단계 Action Bar의 "새 문제 풀기"(v2.0 4b) 전용. 문제/풀이/채팅/진단/학생풀이인식 상태를
   * 전부 리셋하고, INPUT용 캔버스(`strokes`)와 WORK용 캔버스(`workStrokes`) 획도 모두 지워 완전히
   * 새로운 문제를 처음부터 시작할 수 있게 한다.
   *
   * `startNewProblem()` 호출 직후 `/solve/landscape`를 벗어나기 전 짧은 순간에도
   * `RequireProblemInputGuard`가 `/camera`로 튕기지 않도록 `isRequestingReinput`을 잠깐
   * 켠다(베이스는 "수정" 재입력과 동일한 가드 우회 메커니즘, `recognizeOnly()`가 다음 제출
   * 시점에 자동으로 꺼준다).
   */
  const startNewProblem = useCallback(() => {
    setIsRequestingReinput(true);
    resetRecognize();
    resetSolve();
    resetChat();
    resetRecognizeWork();
    resetDiagnose();
    resetResume();
    setSuggestedQuestions(null);
    clearCapturedImage();
    clearStrokes();
    clearWorkStrokes();
  }, [
    resetRecognize,
    resetSolve,
    resetChat,
    resetRecognizeWork,
    resetDiagnose,
    resetResume,
    setSuggestedQuestions,
    clearCapturedImage,
    clearStrokes,
    clearWorkStrokes,
  ]);

  const resetSubmission = useCallback(() => {
    resetRecognize();
    resetSolve();
    // 에러 팝업 "확인"(재시도) 경로 — 이전 시도의 채팅(있었다면)도 함께 초기화한다(PRD CHAT-9).
    resetChat();
  }, [resetRecognize, resetSolve, resetChat]);

  /**
   * 에러 팝업의 "인식취소" 클릭 시 호출한다(오너 UX 확정: 확인 팝업 없이 즉시 초기화). INPUT
   * 단계(첫 인식 실패, `isRecognizeError`)와 WORK 단계(재인식/진단 실패, `isWorkError`) 양쪽 모두
   * 동일한 이 함수를 재사용한다 — 어느 단계에서 호출됐든 항상 완전히 빈 INPUT 단계 상태로 되돌아간다.
   *
   * 다른 초기화 함수와의 책임 차이:
   * - `resetSubmission`("확인"/재시도): recognize/solve/chat 상태만 지우고 입력(사진/필기)은 그대로
   *   남겨 같은 입력으로 다시 시도할 수 있게 한다.
   * - `cancelRecognition`(이 함수, "인식취소"): 위 재시도 대상에 더해 INPUT 캔버스 입력(사진/필기
   *   획)과 WORK 단계 상태(학생 풀이 캔버스/인식 결과/진단)까지 전부 지워, 입력 자체를 처음부터 다시
   *   받아야 하는 완전 초기화다. 이미 `/solve/pencilcanvas`에 머무르는 중이므로 라우트 이동이나
   *   `startNewProblem()`의 `isRequestingReinput` 가드 우회는 필요 없다.
   * - `startNewProblem`("새 문제 풀기"): 초기화 대상은 이 함수와 거의 동일하지만, RESULT 단계에서
   *   `/solve/landscape`를 벗어나는 라우트 전환이 함께 일어나므로 `isRequestingReinput` 가드
   *   우회가 추가로 필요하다.
   */
  const cancelRecognition = useCallback(() => {
    clearCapturedImage();
    clearStrokes();
    resetRecognize();
    resetSolve();
    setLastInputType(null);
    setSuggestedQuestions(null);
    // WORK 단계 실패(`isWorkError`)에도 이 함수를 그대로 재사용하므로(오너 확정) WORK 관련 상태도
    // 함께 초기화한다 — INPUT 단계 실패 시에는 이 상태들이 애초에 비어 있으므로 호출해도 안전하다.
    resetRecognizeWork();
    resetDiagnose();
    resetResume();
    clearWorkStrokes();
  }, [
    clearCapturedImage,
    clearStrokes,
    resetRecognize,
    resetSolve,
    setSuggestedQuestions,
    resetRecognizeWork,
    resetDiagnose,
    resetResume,
    clearWorkStrokes,
  ]);

  /**
   * `RecognizedChip`의 "인식 수정"(필기 입력 전용) 클릭 시 호출한다. `cancelRecognition`("인식
   * 취소", 사진 입력 전용)과 초기화 대상이 거의 같지만 `clearCapturedImage()`/`clearStrokes()`/
   * `setLastInputType(null)`는 호출하지 않는다 — 학생이 이미 써 놓은 필기 획(`strokes`)이 그대로
   * 남아 있어야 INPUT 단계로 돌아가 이어서 고쳐 쓸 수 있다(오너 확정, Figma 프로토타입 목적지
   * "Pencil_afterwrite"). WORK 단계 이어풀기 결과(`resumeSolution` 등)도 함께 폐기한다(오너 결정)
   * — `resetResume()`을 포함한다.
   */
  const beginRecognitionEdit = useCallback(() => {
    resetRecognize();
    resetSolve();
    resetChat();
    setSuggestedQuestions(null);
    resetRecognizeWork();
    resetDiagnose();
    resetResume();
    clearWorkStrokes();
  }, [
    resetRecognize,
    resetSolve,
    resetChat,
    setSuggestedQuestions,
    resetRecognizeWork,
    resetDiagnose,
    resetResume,
    clearWorkStrokes,
  ]);

  /**
   * `/solve/landscape` `RecognizedProblemBar`의 "수정" 클릭 시 호출한다. `beginRecognitionEdit`와
   * 달리 `problemId`/`recognizedText`(문제 인식 자체)와 학생이 이미 쓴
   * 풀이(`workStrokes`)는 전혀 건드리지 않는다 — 결과(`solveStatus`)/진단(`diagnoseStatus`)/
   * 이어풀기(`resumeStatus`) 진행 상태만 초기화해 WORK 단계로 되돌린다. `/solve/pencilcanvas`로
   * 돌아가면 `RecognizedChip`이 다시 표시되고, 학생이 원하면 거기서 (이미 구현된) "인식 수정"/
   * "인식 취소"를 눌러 실제로 문제 인식을 고칠 수 있다(Figma `267-607`/`365-1275`, design-agent
   * 확인 완료 — 이 두 프레임은 `/solve/pencilcanvas` WORK 단계 화면 그 자체다).
   */
  const returnToWorkFromResult = useCallback(() => {
    resetSolve();
    resetDiagnose();
    resetResume();
  }, [resetSolve, resetDiagnose, resetResume]);

  /**
   * `useDiagnose().diagnose`를 그대로 노출하지 않고 감싼다 — 진단이 성공하면(DIAG 화면 진입 직전)
   * 오너 확정(§5)에 따라 더 이상 필요 없는 사진 Blob 참조를 정리한다. 단, 사진으로 입력한 경우
   * (`lastInputType === "photo"`)에는 결과 화면(`ProblemCard`)에 원본 사진을 계속 보여줘야 하므로
   * 정리하지 않는다(오너 확정, 2026-09). 페이지가 아니라 이 Provider가 `clearCapturedImage()` 호출을
   * 소유한다("pages는 조립만" 원칙, `.claude/rules/frontend.md` §2).
   */
  const diagnose = useCallback(
    async (input: DiagnoseInput) => {
      const result = await diagnoseRequest(input);
      if (result) {
        if (lastInputType !== "photo") {
          clearCapturedImage();
        }
        void fetchSuggestedQuestions(input.problemId);
      }
      return result;
    },
    [diagnoseRequest, clearCapturedImage, fetchSuggestedQuestions, lastInputType],
  );

  /**
   * `ResumeModeBar`의 버튼 클릭 시 호출한다(오너 확정: 진단 성공 시 자동 트리거 없음, 사용자가
   * 직접 모드를 선택해야 한다). `problemId`가 아직 없으면(예: 진단 전) 아무 동작도 하지 않는다.
   * 이어풀기가 성공하면 질문 추천 pill을 다시 불러온다 — 서버가 이제 이어풀기 결과를 대화
   * 컨텍스트로 쓰므로(`resolveSolutionContext`), 이어풀기 이후 기준의 질문을 받을 수 있다.
   */
  const startResume = useCallback(
    async (mode: ResumeMode) => {
      if (!problemId) {
        return;
      }
      const result = await resumeRequest({ problemId, mode });
      if (result) {
        void fetchSuggestedQuestions(problemId);
      }
    },
    [problemId, resumeRequest, fetchSuggestedQuestions],
  );

  const submitErrorMessage = recognizeErrorMessage ?? solveErrorMessage;

  const value = useMemo(
    () => ({
      capturedImage,
      setCapturedImage,
      clearCapturedImage,
      hasCaptureData,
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
      lastInputType,
      isRequestingReinput,
      startNewProblem,
      recognizeStatus,
      isRecognizeConnectionError,
      recognizeErrorKind,
      problemId,
      recognizedText,
      solveStatus,
      streamedText,
      solveResult,
      solveFiguresPhase,
      solveErrorKind,
      suggestedQuestions,
      submitErrorMessage,
      submitProblem,
      recognizeOnly,
      giveUp,
      resumeFromHistory,
      resumeToWork,
      resetSubmission,
      cancelRecognition,
      beginRecognitionEdit,
      returnToWorkFromResult,
      chatMessages,
      chatStatus,
      chatErrorMessage,
      chatErrorKind,
      sendChatMessage,
      resetChat,
      dismissChatError,
      recognizeWorkStatus,
      workLines,
      recognizeWorkErrorMessage,
      recognizeWorkErrorKind,
      recognizeWork,
      resetRecognizeWork,
      diagnoseStatus,
      diagnosis,
      diagnoseErrorMessage,
      diagnoseErrorKind,
      diagnose,
      resetDiagnose,
      resumeMode,
      resumeStatus,
      resumeStreamedText,
      resumeSolution,
      resumeErrorMessage,
      resumeErrorKind,
      resumeFiguresPhase,
      startResume,
      resetResume,
    }),
    [
      capturedImage,
      setCapturedImage,
      clearCapturedImage,
      hasCaptureData,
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
      lastInputType,
      isRequestingReinput,
      startNewProblem,
      recognizeStatus,
      isRecognizeConnectionError,
      recognizeErrorKind,
      problemId,
      recognizedText,
      solveStatus,
      streamedText,
      solveResult,
      solveFiguresPhase,
      solveErrorKind,
      suggestedQuestions,
      submitErrorMessage,
      submitProblem,
      recognizeOnly,
      giveUp,
      resumeFromHistory,
      resumeToWork,
      resetSubmission,
      cancelRecognition,
      beginRecognitionEdit,
      returnToWorkFromResult,
      chatMessages,
      chatStatus,
      chatErrorMessage,
      chatErrorKind,
      sendChatMessage,
      resetChat,
      dismissChatError,
      recognizeWorkStatus,
      workLines,
      recognizeWorkErrorMessage,
      recognizeWorkErrorKind,
      recognizeWork,
      resetRecognizeWork,
      diagnoseStatus,
      diagnosis,
      diagnoseErrorMessage,
      diagnoseErrorKind,
      diagnose,
      resetDiagnose,
      resumeMode,
      resumeStatus,
      resumeStreamedText,
      resumeSolution,
      resumeErrorMessage,
      resumeErrorKind,
      resumeFiguresPhase,
      startResume,
      resetResume,
    ],
  );

  return (
    <ProblemInputContext.Provider value={value}>
      <Outlet />
    </ProblemInputContext.Provider>
  );
}
