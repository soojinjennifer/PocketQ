import { createContext } from "react";
import type {
  ChatFigureContextRequest,
  ChatMessage,
  Diagnosis,
  ResumeMode,
  ResumeSolution,
  Solution,
  WorkLine,
} from "shared-types";
import type { RecognizeStatus } from "../problem-recognition/useRecognizeProblem";
import type { RecognizeWorkInput, RecognizeWorkStatus } from "../problem-recognition/useRecognizeWork";
import type { SolveStreamStatus } from "../ai-solution/useSolveStream";
import type { FiguresPhase } from "../ai-solution/figuresPhase";
import type { DiagnoseInput, DiagnoseStatus } from "../ai-solution/useDiagnose";
import type { ResumeStreamStatus } from "../ai-solution/useResumeStream";
import type { ChatStatus } from "../follow-up-chat/useChatMessages";
import type { DrawingTool, Stroke } from "../../shared/lib/canvas/useDrawingStrokes";
import type { AiErrorKind } from "../../shared/api/aiErrorKind";

export interface CapturedImage {
  blob: Blob;
  /** `blobToObjectUrl`로 생성한 미리보기 URL. 더 이상 필요 없어지면 반드시 revoke해야 한다. */
  previewUrl: string;
}

export interface ProblemInputContextValue {
  // 사진 입력
  capturedImage: CapturedImage | null;
  /** 촬영/선택된 Blob을 저장한다(내부적으로 이전 previewUrl은 해제하고 새 objectURL을 생성한다). */
  setCapturedImage: (blob: Blob) => void;
  /** 사진 입력만 초기화한다(필기 획은 그대로 둔다). */
  clearCapturedImage: () => void;
  /** 촬영 데이터 보유 여부 — `/camera/preview` 가드에 사용된다. */
  hasCaptureData: boolean;

  // 필기 입력 (기존 `useDrawingStrokes`를 Provider가 한 번만 호출해 소유권을 옮긴 것)
  strokes: Stroke[];
  tool: DrawingTool;
  setTool: (tool: DrawingTool) => void;
  /** 완성된 Stroke 하나를 통째로 커밋한다(`HandwritingCanvas`가 제스처 종료 시 1회 호출,
   *  `useDrawingStrokes` JSDoc 참고 — 필기 유실 버그 4단계 수정). */
  commitStroke: (stroke: Stroke) => void;
  undoStroke: () => void;
  /** 오너 UX 확정: `undoStroke`로 되돌린 Stroke를 다시 복원한다. `Pen Rail`의 Redo 버튼이 호출한다. */
  redoStroke: () => void;
  clearStrokes: () => void;
  /** 되돌릴 Stroke가 있는지 — `Pen Rail`의 Undo 버튼 톤다운(opacity-40)/비활성화 판단에 쓴다. */
  canUndoStroke: boolean;
  /** 다시 실행할 Stroke가 있는지(전체 삭제 직후에는 항상 `false` — 오너 UX 확정, `clearStrokes` 호출
   *  시 redo 히스토리도 함께 비워지기 때문이다) — `Pen Rail`의 Redo 버튼 톤다운/비활성화 판단에 쓴다. */
  canRedoStroke: boolean;

  // WORK 단계(캔버스에 학생 풀이를 쓰는 중) 전용 두 번째 필기 획 인스턴스 — INPUT 단계의
  // `strokes`(문제 사진/필기)와 완전히 독립적이다(`ProblemInputProvider` JSDoc 참고). 페이지는
  // `useDrawingStrokes()`를 직접 호출하지 않고 이 필드만 소비해야 한다(필기 유실 버그 재발 방지).
  workStrokes: Stroke[];
  workTool: DrawingTool;
  setWorkTool: (tool: DrawingTool) => void;
  commitWorkStroke: (stroke: Stroke) => void;
  undoWorkStroke: () => void;
  /** `redoStroke`의 WORK 단계 버전. */
  redoWorkStroke: () => void;
  clearWorkStrokes: () => void;
  /** `canUndoStroke`의 WORK 단계 버전. */
  canUndoWorkStroke: boolean;
  /** `canRedoStroke`의 WORK 단계 버전. */
  canRedoWorkStroke: boolean;

  /** 사진 또는 필기 획 중 하나라도 있으면 true. `/solve/*` "풀기" 버튼 활성화 조건에 사용한다. */
  hasProblemInput: boolean;
  /** 마지막으로 제출한 입력이 사진인지 필기인지. 제출 전에는 `null`. `RecognizedChip`이 인식 버튼
   *  라벨/동작을 "인식 취소"(사진)/"인식 수정"(필기)으로 분기하는 데 쓴다 — 풀이 성공 시
   *  `capturedImage`는 지워지므로 그것만으로는 모달리티를 알 수 없다. */
  lastInputType: "photo" | "handwriting" | null;
  /** RESULT 단계 "새 문제 풀기"(`startNewProblem`)로 문제/입력을 초기화한 직후
   *  `/solve/pencilcanvas`로 이동하기 전까지의 짧은 과도기 동안 true. `hasProblemInput`/
   *  `problemId`가 둘 다 비는 이 짧은 구간에도 `RequireProblemInputGuard`가 `/solve/landscape`
   *  접근을 계속 허용하도록 참조한다(아래 `startNewProblem` 참고). */
  isRequestingReinput: boolean;
  /** RESULT 단계 Action Bar의 "새 문제 풀기"(v2.0 4b) 클릭 시 호출한다. 문제/풀이/채팅/진단/
   *  학생풀이인식 상태를 전부 초기화하고, INPUT용 캔버스와 WORK용 캔버스 획도 모두 지운다. */
  startNewProblem: () => void;

  // recognize → solve 제출 오케스트레이션
  recognizeStatus: RecognizeStatus;
  /** `recognizeStatus === "error"`의 원인이 연결 오류(`NetworkError`, 서버 미도달/타임아웃)인지.
   *  recognize와 마이페이지 "다시 풀기"(reopen) 실패에 공통으로 쓰인다. 에러 Modal이 연결 오류
   *  문구(`features/problem-recognition/connectionErrorMessage`)로 분기할 때만 참조한다. */
  isRecognizeConnectionError: boolean;
  /** recognize/reopen 실패 종류(`shared/api/aiErrorKind`). 403(`overseas_consent_required`)이면 해외 서버 이용 동의 팝업,
   *  402(`subscription_required`)면 결제 유도 팝업을 기존 에러 Modal 대신 조립한다(403을 먼저 본다). 실패 전·성공·reset 뒤 `null`. */
  recognizeErrorKind: AiErrorKind | null;
  /** recognize 성공 시 채워지는 문제 ID. `follow-up-chat`(`POST /api/problems/:problemId/chat`)이
   *  참조한다. recognize 전/실패 시에는 `null`. */
  problemId: string | null;
  /** recognize 성공 시 채워지는 인식된 문제 원문. `RecognizedProblemBar`(Result Panel) 표시용. */
  recognizedText: string | null;
  solveStatus: SolveStreamStatus;
  streamedText: string;
  solveResult: Solution | null;
  /** 풀이 스트림의 도형 수신 단계(Stage 4, `features/ai-solution/figuresPhase.ts`): idle / waiting(done 뒤
   *  스트림이 열려 있음) / received(`solveResult.figures` 병합됨) / empty(도형 없이 종료). 화면 표시는 design 결정 후. */
  solveFiguresPhase: FiguresPhase;
  /** solve 스트림 실패 종류(스트림을 열기 전 402·429 포함). */
  solveErrorKind: AiErrorKind | null;
  /** 후속 질문 제안 pill 문구(Final QA MEDIUM-4) — 풀이 성공 직후 별도 AI 호출로 채워진다. 아직
   *  없거나 요청이 실패하면 `null`(별도 에러 UI 없이 pill 행 자체를 렌더링하지 않는다). */
  suggestedQuestions: string[] | null;
  submitErrorMessage: string | null;
  /** "풀기" 클릭 시 호출한다: 입력 정규화 → recognize → solve를 순서대로 실행한다. */
  submitProblem: () => Promise<void>;
  /** "문제 인식하기"(INPUT 단계) 클릭 시 호출한다: 입력 정규화 → recognize까지만 실행하고
   *  solve(진단)는 호출하지 않는다 — v2.0부터 recognize와 진단이 분리된 별도 단계이기 때문이다.
   *  성공하면 새 `problemId`를, 실패하면 `null`을 반환한다. */
  recognizeOnly: () => Promise<string | null>;
  /** "아직 못 풀겠어요"(WORK-4) 클릭 시 호출한다. `problemId`가 있어야 동작하며, 기존
   *  `submitProblem()`과 동일하게 개념 + 풀이 전체(solve)를 요청한다(전용 힌트 엔드포인트 없음,
   *  오너 확정). 성공 시 사진 Blob 정리 + 제안 질문 요청까지 이어진다. */
  giveUp: () => Promise<void>;
  /** 마이페이지 과거 풀이 다시 풀기 — 사진/필기 없이 저장된 텍스트로 recognize 상태를 재수화한 뒤
   *  곧바로 solve를 실행한다. 풀이까지 성공하면 `true`, 중간에 실패하면 `false`를 반환한다.
   *  실패 시 에러 메시지는 `submitErrorMessage`로 흘러 기존 에러 Modal이 그대로 재사용된다. */
  resumeFromHistory: (historyProblemId: string) => Promise<boolean>;
  /** 마이페이지 History Row "다시풀기" 버튼(마이페이지 개선 4번) 전용. `resumeFromHistory`와 달리
   *  재수화 직후 solve()를 호출하지 않고 WORK 단계(`problemId !== null`)까지만 진입시킨다 — 오너
   *  확정: 인식이 이미 된 것처럼 표시하되 곧바로 학생이 풀 수 있어야 한다. 성공하면 `true`, 실패하면
   *  `false`를 반환한다(실패 시 에러 메시지는 `submitErrorMessage`로 흘러 기존 에러 Modal이 그대로
   *  재사용된다, `resumeFromHistory`와 동일). */
  resumeToWork: (historyProblemId: string) => Promise<boolean>;
  resetSubmission: () => void;
  /** 에러 팝업 "인식취소" 클릭 시 호출한다(오너 UX 확정: 확인 팝업 없이 즉시 초기화). INPUT 단계
   *  (첫 인식 실패)와 WORK 단계(재인식/진단 실패) 양쪽에서 동일하게 재사용된다. `resetSubmission`
   *  (재시도 — recognize/solve/chat만 초기화, 입력은 유지)과 달리 사진/필기 캔버스 입력과 WORK 단계
   *  상태(학생 풀이 캔버스/인식 결과/진단)까지 전부 지워 완전히 빈 INPUT 단계로 되돌린다. */
  cancelRecognition: () => void;
  /** 필기 입력 인식 결과의 "인식 수정" 클릭 시 호출한다. `cancelRecognition`과 달리 원본 필기 획
   *  (`strokes`)과 `capturedImage`/`lastInputType`은 보존한 채 recognize/solve/chat/WORK 단계
   *  (recognizeWork/diagnose/workStrokes) 상태만 초기화해 INPUT 단계로 되돌린다 — 학생이 썼던
   *  필기가 그대로 남아 있어야 다시 고쳐 쓸 수 있다(오너 확정, Figma 프로토타입 목적지
   *  'Pencil_afterwrite'). 사진 입력의 "인식 취소"(`cancelRecognition`, 완전 초기화)와는 별도의
   *  함수다. */
  beginRecognitionEdit: () => void;
  /** `/solve/landscape` `RecognizedProblemBar`의 "수정" 클릭 시 호출한다. `beginRecognitionEdit`와
   *  달리 `problemId`/`recognizedText`(문제 인식 자체)와 학생이 이미 쓴 풀이(`workStrokes`)는
   *  전혀 건드리지 않는다 — 결과/진단/이어풀기 진행 상태만 초기화해 WORK 단계로 되돌린다.
   *  `/solve/pencilcanvas`로 돌아가면 `RecognizedChip`이 다시 표시되고, 학생이 원하면 거기서
   *  (이미 구현된) "인식 수정"/"인식 취소"를 눌러 실제로 문제 인식을 고칠 수 있다. */
  returnToWorkFromResult: () => void;

  // 후속 질문(채팅) — `features/follow-up-chat/useChatMessages`를 이 Provider가 한 번만 호출해
  // 소유권을 옮긴 것(필기 획을 `useDrawingStrokes`로 옮긴 것과 동일한 패턴). 새 문제가 시작되면
  // (`clearCapturedImage`/`resetSubmission` 경로) 함께 초기화된다(PRD CHAT-9).
  chatMessages: ChatMessage[];
  chatStatus: ChatStatus;
  chatErrorMessage: string | null;
  /** 후속 질문 실패 종류. 402면 인라인 오류 대신 결제 유도 팝업. */
  chatErrorKind: AiErrorKind | null;
  /** 대화 이력은 두고 후속 질문 오류만 지운다(결제 유도 팝업 닫기). */
  dismissChatError: () => void;
  /** 빈 질문/전송 중 중복 제출은 내부에서 차단한다. 성공하면 `true`, 실패/차단이면 `false`를
   *  반환한다(호출 측이 입력값을 초기화할지 유지할지 판단할 때 사용). `figureContext`(Stage 5)는 학생이 보고 있는
   *  결과의 단계 — `VITE_FIGURES_ENABLED` on일 때만 페이지가 넘긴다. */
  sendChatMessage: (question: string, figureContext?: ChatFigureContextRequest) => Promise<boolean>;
  resetChat: () => void;

  // 학생 풀이 인식/진단(WORK/DIAG) — `features/problem-recognition/useRecognizeWork`,
  // `features/ai-solution/useDiagnose`를 이 Provider가 한 번만 호출해 소유권을 옮긴 것(다른
  // recognize/solve/chat 훅과 동일한 패턴). 4a-1 범위에서는 이 훅들을 어느 화면에도 아직 연결하지
  // 않는다 — 화면 흐름 전환은 4b(다음 단계) 범위다.
  recognizeWorkStatus: RecognizeWorkStatus;
  workLines: WorkLine[] | null;
  recognizeWorkErrorMessage: string | null;
  recognizeWorkErrorKind: AiErrorKind | null;
  recognizeWork: (input: RecognizeWorkInput) => Promise<WorkLine[] | null>;
  /** `useRecognizeWork().reset` — 새 문제 인식 시점(예: 다음 WORK 재시도)에 이전 인식 결과를 지운다. */
  resetRecognizeWork: () => void;
  diagnoseStatus: DiagnoseStatus;
  diagnosis: Diagnosis | null;
  diagnoseErrorMessage: string | null;
  diagnoseErrorKind: AiErrorKind | null;
  /** 성공하면 사진 Blob 참조를 정리한다(`clearCapturedImage()`, 오너 확정 §5) — 페이지가 아니라 이
   *  Provider가 소유한다. */
  diagnose: (input: DiagnoseInput) => Promise<Diagnosis | null>;
  /** `useDiagnose().reset`. */
  resetDiagnose: () => void;

  // 이어풀기(RESUME) — `features/ai-solution/useResumeStream`을 이 Provider가 한 번만 호출해
  // 소유권을 옮긴 것(다른 recognize/solve/chat/diagnose 훅과 동일한 패턴). 진단(diagnose) 성공
  // 시 자동으로 호출되지 않는다 — 사용자가 `ResumeModeBar`의 버튼을 직접 눌러야
  // `startResume()`이 호출된다(오너 확정).
  /** 마지막으로 요청한(또는 요청 중인) 이어풀기 모드. 아직 요청 전이면 `null` — 이 경우 화면은
   *  `ResumeModeBar`의 기본 강조 모드로 `"own"`을 사용한다. */
  resumeMode: ResumeMode | null;
  resumeStatus: ResumeStreamStatus;
  /** `chunk` 이벤트의 delta를 누적한 raw 텍스트(현재 화면은 `resumeSolution`만 사용하지만, 향후
   *  스트리밍 중간 표시가 필요해질 경우를 대비해 노출해 둔다). */
  resumeStreamedText: string;
  resumeSolution: ResumeSolution | null;
  resumeErrorMessage: string | null;
  resumeErrorKind: AiErrorKind | null;
  /** 이어풀기 스트림의 도형 수신 단계(Stage 4) — `solveFiguresPhase`와 같은 의미. */
  resumeFiguresPhase: FiguresPhase;
  /** `ResumeModeBar`의 버튼 클릭 시 호출한다 — `problemId`가 없으면 아무 동작도 하지 않는다. */
  startResume: (mode: ResumeMode) => Promise<void>;
  /** `useResumeStream().reset`. 새 문제를 시작하거나(`startNewProblem`), 결과 화면 "수정"으로 WORK
   *  단계로 돌아가거나(`returnToWorkFromResult`), WORK로 돌아가 학생 풀이를 고칠 때
   *  (`SolveLandscapePage`의 `handleEditWork`) 이전 이어풀기 상태가 남아있지 않도록 함께 호출된다. */
  resetResume: () => void;
}

export const ProblemInputContext = createContext<ProblemInputContextValue | undefined>(undefined);
