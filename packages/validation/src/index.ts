/**
 * validation
 *
 * recognize/solve 요청·응답의 zod 런타임 검증 스키마와 그로부터 도출한 DTO 타입.
 * DTO 타입은 항상 `z.infer`로만 도출하고 별도로 재선언하지 않는다.
 */
import { z } from "zod";

export * from "./figures";
export * from "./signupConsent";
export * from "./consentDocuments";

/**
 * 풀이·이어풀기 응답과 이력 상세의 도형 필드(선택). 외곽에서는 원소를 검사하지 않고 관대하게
 * 받는다 — 도형 하나가 잘못됐다고 풀이 전체 파싱이 실패하면 안 되기 때문이다. 원소 단위 검증은
 * `parseSolutionFigures`(./figures)가 도형마다 따로 수행한다. 이 키를 스키마에 두는 이유는
 * `z.object`가 모르는 키를 제거해 도형이 조용히 사라지는 것을 막기 위해서다.
 */
const optionalFiguresShape = {
  figures: z.array(z.unknown()).optional(),
  stepFigureRefs: z.array(z.unknown()).optional(),
};

const gradeSchema = z.enum(["M1", "M2", "M3", "H1", "H2", "H3"]);

/**
 * POST /api/problems/recognize 요청 스키마.
 * 이미지 파일 자체는 multer가 별도로 처리하므로 여기서는 텍스트 필드만 검증한다.
 */
export const recognizeRequestSchema = z.object({
  inputType: z.enum(["photo", "handwriting"]),
  grade: gradeSchema,
});
export type RecognizeRequestDto = z.infer<typeof recognizeRequestSchema>;

/**
 * Vision 모델의 원시 구조화 출력(Structured Outputs) 검증 스키마.
 * `recognizeResponseSchema`(HTTP 응답 전체)와는 별개로, AI가 실제로 반환한 값만 검증한다
 * (problemId/createdAt은 AI 응답이 아니라 서버가 이후에 부여하는 값이라 이 스키마엔 없다).
 */
export const recognizedProblemSchema = z.object({
  recognizedText: z.string(),
  recognizedLatex: z.string().nullable(),
});
export type RecognizedProblemDto = z.infer<typeof recognizedProblemSchema>;

/** POST /api/problems/recognize 응답 스키마 */
export const recognizeResponseSchema = z.object({
  problemId: z.string(),
  recognizedText: z.string(),
  recognizedLatex: z.string().nullable(),
  createdAt: z.string(),
});
export type RecognizeResponseDto = z.infer<typeof recognizeResponseSchema>;

/** POST /api/problems/:problemId/solve 요청 스키마 */
export const solveRequestSchema = z.object({
  options: z.object({
    concept: z.boolean(),
    solution: z.boolean(),
  }),
  confirmedText: z.string().optional(),
});
export type SolveRequestDto = z.infer<typeof solveRequestSchema>;

/**
 * POST /api/problems/:problemId/chat 요청 스키마.
 * `history`는 서버에 저장하지 않는 stateless 설계라 매 요청마다 클라이언트가 전체 이력을 보낸다.
 * `max(2000)`은 Figma/PRD에 명시된 근거가 없는 합리적 기본값이다 — 결정 필요, 오너 확인 시 조정 가능.
 */
export const chatRequestSchema = z.object({
  question: z.string().trim().min(1).max(2000),
  history: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string(),
      }),
    )
    .default([]),
  /**
   * 학생이 보고 있는 결과의 단계(Stage 5, 선택). step: 1~99 = 그 단계, null = 최종. 웹은 `VITE_FIGURES_ENABLED`
   * on일 때만 보낸다. 도형 자체는 받지 않는다 — 서버는 메모리의 검증 도형만 쓰고, 이 객체의 다른 키(도형·탐색 상태
   * 등)는 버린다(`z.object`는 모르는 키를 제거한다). 서버 `FIGURES_ENABLED` off면 값이 와도 쓰지 않는다.
   *
   * `source`(선택): 학생이 보고 있는 결과가 AI 풀이("solve")인지 이어풀기("resume")인지. 같은 문제에 두 결과가 함께
   * 있을 때 `step`을 어느 결과의 단계로 해석할지 정한다(장부 §8.16 B-1). 없으면 기존대로 solve 우선이다.
   */
  figureContext: z
    .object({
      step: z.number().int().min(1).max(99).nullable(),
      source: z.enum(["solve", "resume"]).optional(),
    })
    .optional(),
});
export type ChatRequestDto = z.infer<typeof chatRequestSchema>;

/** POST /api/problems/:problemId/chat 응답 스키마 (일반 JSON 완료 응답 — SSE 아님, PRD CHAT-8) */
export const chatResponseSchema = z.object({
  answerMd: z.string(),
});
export type ChatResponseDto = z.infer<typeof chatResponseSchema>;

/** POST /api/problems/:problemId/suggestions 응답 스키마(Final QA MEDIUM-4 — 동적 후속 질문 제안). */
export const suggestedQuestionsResponseSchema = z.object({
  questions: z.array(z.string()),
});
export type SuggestedQuestionsResponseDto = z.infer<typeof suggestedQuestionsResponseSchema>;

/**
 * 풀이 결과(`shared-types.Solution`) 스키마 — SSE `done` 이벤트 payload 모양.
 * Stage 1(도형 시각화 데이터 계약)에서 신설했으며, 아직 어떤 라우터·클라이언트도 이 스키마로
 * 실제 응답을 파싱하지 않는다(실행 동작 불변). 하위 호환 검사와 이후 Stage의 기준으로 쓴다.
 */
export const solutionSchema = z.object({
  conceptMd: z.string().nullable(),
  solutionMd: z.string().nullable(),
  answerMd: z.string(),
  conceptTags: z.array(z.string()),
  aiProvider: z.enum(["openai", "claude"]),
  aiModel: z.string(),
  ...optionalFiguresShape,
});
export type SolutionDto = z.infer<typeof solutionSchema>;

/**
 * 이어풀기 결과(`shared-types.ResumeSolution`) 스키마. `solutionSchema`와 같은 이유로 신설했고
 * 아직 실행 경로에서 쓰지 않는다.
 */
export const resumeSolutionSchema = z.object({
  mode: z.enum(["own", "alternative"]),
  methodName: z.string(),
  solutionMd: z.string(),
  answerMd: z.string(),
  verified: z.boolean(),
  ...optionalFiguresShape,
});
export type ResumeSolutionDto = z.infer<typeof resumeSolutionSchema>;

/** GET /api/problems 응답의 개별 이력 항목 */
export const problemHistoryListItemSchema = z.object({
  problemId: z.string(),
  recognizedText: z.string(),
  conceptTags: z.array(z.string()),
  createdAt: z.string(),
  /** 저장된 진단이 있을 때만 있다(MYPAGE-7). 진단 저장이 꺼져 있으면 키 자체가 없다. */
  diagnosis: z
    .object({
      stallLine: z.number().int().min(1).nullable(),
      reachedAnswerWithNotes: z.boolean(),
      isLowConfidence: z.boolean(),
    })
    .optional(),
});
export type ProblemHistoryListItemDto = z.infer<typeof problemHistoryListItemSchema>;

/** GET /api/problems 응답 스키마 (마이페이지 풀이 이력 목록).
 *  최신순 정렬은 서버가 처리하므로 클라이언트는 재정렬하지 않는다. */
export const problemHistoryListResponseSchema = z.object({
  items: z.array(problemHistoryListItemSchema),
  /** 오답노트를 쓸 수 있을 때만 `true`(진단 저장 on + 테이블 있음 + 진단 조회 성공). 아니면 키가 없고 화면은 버튼을 숨긴다. */
  wrongNoteAvailable: z.literal(true).optional(),
});
export type ProblemHistoryListResponseDto = z.infer<typeof problemHistoryListResponseSchema>;

/**
 * GET /api/problems/:problemId 응답 스키마 (풀이 이력 상세).
 * `solution`은 recognize만 끝나고 solve가 완료되지 않은 문제를 위해 nullable이다.
 */
/** workContext 상한. **결정 필요(임시값, 계획 §12)** — 50줄·줄당 500자·JSON 32KB. */
export const RESUME_WORK_LINES_MAX = 50;
export const RESUME_WORK_LINE_MAX_CHARS = 500;
export const RESUME_WORK_CONTEXT_MAX_BYTES = 32_768;

/** UTF-8 바이트 수(런타임 API 없이 — 이 패키지는 DOM·Node 타입을 쓰지 않는다). */
function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

/**
 * 이어풀기 진단 맥락(Stage 5 §12.1·§12.3) 엄격 검사 — 서버가 저장 전·재조회 때 쓴다. lineNo 1~999 정수·중복 없음·오름차순,
 * latex 문자열 500자 이하, 50줄 이하, lines JSON 32KB 이하. 하나라도 어기면 통째로 실패한다(부분 저장 금지).
 */
export const resumeWorkContextSchema = z
  .object({
    lines: z
      .array(z.object({ lineNo: z.number().int().min(1).max(999), latex: z.string().max(RESUME_WORK_LINE_MAX_CHARS) }))
      .min(1)
      .max(RESUME_WORK_LINES_MAX),
    lastValidLine: z.number().int().min(0).max(999),
    stallLine: z.number().int().min(1).max(999).nullable(),
  })
  .superRefine((value, ctx) => {
    for (let i = 1; i < value.lines.length; i += 1) {
      const prev = value.lines[i - 1];
      const current = value.lines[i];
      if (prev && current && current.lineNo <= prev.lineNo) {
        ctx.addIssue({ code: "custom", path: ["lines", i, "lineNo"], message: "lineNo는 중복 없이 오름차순이어야 합니다." });
        return;
      }
    }
    if (utf8ByteLength(JSON.stringify(value.lines)) > RESUME_WORK_CONTEXT_MAX_BYTES) {
      ctx.addIssue({ code: "custom", path: ["lines"], message: "lines가 너무 큽니다." });
    }
  });

/** 저장된 진단(MYPAGE-8, `shared-types.SavedDiagnosis`) 엄격 검사 — 서버가 저장 전·재조회 때 쓴다. 풀이 줄 규칙은 `resumeWorkContextSchema`와 같다. */
export const savedDiagnosisSchema = z.intersection(
  resumeWorkContextSchema,
  z.object({
    errorTypeLabel: z.string().nullable(),
    errorDetail: z.string().nullable(),
    relatedConcepts: z.array(z.string()),
    reachedAnswerWithNotes: z.boolean(),
    isLowConfidence: z.boolean(),
  }),
);
export type SavedDiagnosisDto = z.infer<typeof savedDiagnosisSchema>;

export const problemHistoryDetailSchema = z.object({
  /** 저장된 진단이 있을 때만 있다(MYPAGE-8). 저장 off·행 없음·검사 실패면 키 자체가 없다. */
  diagnosis: savedDiagnosisSchema.optional(),
  problemId: z.string(),
  recognizedText: z.string(),
  recognizedLatex: z.string().nullable(),
  createdAt: z.string(),
  solution: z
    .object({
      conceptMd: z.string().nullable(),
      solutionMd: z.string().nullable(),
      answerMd: z.string(),
      conceptTags: z.array(z.string()),
      aiProvider: z.enum(["openai", "claude"]),
      aiModel: z.string(),
      ...optionalFiguresShape,
    })
    .nullable(),
  chatMessages: z.array(
    z.object({
      role: z.enum(["user", "assistant"]),
      content: z.string(),
      createdAt: z.string(),
    }),
  ),
  /**
   * 저장된 이어풀기 결과(Stage 5, 서버 `RESUME_PERSIST_ENABLED` + `resume_solutions` 테이블이 있고 행이 있을 때만).
   * 키가 없으면 기존 응답과 같다(선택 필드, nullable 아님). 서버가 행을 검증한 뒤에만 키를 넣고, 도형은 solution과 같은
   * 관대 규칙(`optionalFiguresShape`, 원소 검증은 `parseSolutionFigures`)이다. 서버는 `verified === true`인 결과만 저장한다.
   */
  resumeSolution: z
    .object({
      mode: z.enum(["own", "alternative"]),
      methodName: z.string(),
      solutionMd: z.string(),
      answerMd: z.string(),
      verified: z.boolean(),
      ...optionalFiguresShape,
      /**
       * 진단에 쓴 학생 풀이 줄과 진단 근거(§12.3, 선택). 서버가 엄격 검사(`resumeWorkContextSchema`)를 통과한 값만 넣고,
       * 실패·과거 행·플래그 off면 키가 없다. 웹은 모양만 확인한다.
       */
      workContext: z
        .object({
          lines: z.array(z.object({ lineNo: z.number(), latex: z.string() })),
          lastValidLine: z.number(),
          stallLine: z.number().nullable(),
        })
        .optional(),
    })
    .optional(),
});
export type ProblemHistoryDetailDto = z.infer<typeof problemHistoryDetailSchema>;

/** 줄 단위 인식 결과(`shared-types.WorkLine`) 응답 스키마 — `POST /api/problems/:problemId/work-lines`. */
export const workLinesResponseSchema = z.object({
  workLines: z.array(
    z.object({
      lineNo: z.number(),
      latex: z.string(),
      isLowConfidence: z.boolean(),
    }),
  ),
});
export type WorkLinesResponseDto = z.infer<typeof workLinesResponseSchema>;

/**
 * `POST /api/problems/:problemId/diagnose` 요청 스키마.
 * 클라이언트가 확인/수정한 줄만 보낸다(`isLowConfidence` 등 인식 메타데이터는 서버가 다시 필요로
 * 하지 않는다).
 */
export const diagnoseRequestSchema = z.object({
  workLines: z.array(
    z.object({
      lineNo: z.number(),
      latex: z.string(),
    }),
  ),
});
export type DiagnoseRequestDto = z.infer<typeof diagnoseRequestSchema>;

/** `POST /api/problems/:problemId/diagnose` 응답 스키마(`shared-types.Diagnosis`와 필드 동일). */
export const diagnoseResponseSchema = z.object({
  lastValidLine: z.number(),
  stallLine: z.number().nullable(),
  errorTypeLabel: z.string().nullable(),
  errorDetail: z.string().nullable(),
  relatedConcepts: z.array(z.string()),
  reachedAnswerWithNotes: z.boolean(),
  isLowConfidence: z.boolean(),
  conceptExplanations: z.array(
    z.object({
      name: z.string(),
      title: z.string(),
      explanationMd: z.string(),
    }),
  ),
  identifiedMethod: z
    .object({
      methodId: z.string(),
      methodName: z.string(),
    })
    .nullable(),
  isMethodApplicable: z.boolean(),
  methodApplicabilityNote: z.string().nullable(),
  problemAnswerLatex: z.string(),
});
export type DiagnoseResponseDto = z.infer<typeof diagnoseResponseSchema>;

/**
 * `POST /api/problems/:problemId/resume` 요청 스키마(RESUME). problemId는 URL 파라미터로
 * 전달되므로 body에는 `mode`만 담는다.
 */
export const resumeRequestSchema = z.object({
  mode: z.enum(["own", "alternative"]),
});
export type ResumeRequestDto = z.infer<typeof resumeRequestSchema>;

/**
 * `POST /api/problems/bulk-delete` 요청 스키마(마이페이지 개선 3번, 체크박스 일괄 삭제).
 * `DELETE /api/problems`가 아니라 POST 액션 경로를 쓴다 — 이 라우터의 다른 변형 액션
 * (`POST /api/problems/:problemId/reopen`)과 동일한 컨벤션을 따른다.
 */
export const bulkDeleteProblemsRequestSchema = z.object({
  problemIds: z.array(z.string()).min(1),
});
export type BulkDeleteProblemsRequestDto = z.infer<typeof bulkDeleteProblemsRequestSchema>;

/**
 * `POST /api/problems/bulk-delete` 응답 스키마. `getProblemDetail`과 동일한 정보 노출 방지
 * 원칙(존재하지 않음/타인 소유를 구분하지 않음)에 따라, 실제로 삭제된(=본인 소유로 확인된)
 * `problemId`만 돌려준다 — 요청에 포함됐지만 삭제되지 않은 id가 "없어서"인지 "타인 소유"인지는
 * 응답에서 구분하지 않는다.
 */
export const bulkDeleteProblemsResponseSchema = z.object({
  deletedProblemIds: z.array(z.string()),
});
export type BulkDeleteProblemsResponseDto = z.infer<typeof bulkDeleteProblemsResponseSchema>;
