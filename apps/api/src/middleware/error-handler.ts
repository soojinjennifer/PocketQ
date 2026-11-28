import type { ErrorRequestHandler, Request } from "express";
import { AppError } from "../shared/errors/AppError";

/** body-parser(express.json) 오류 유형. 이 오류 객체에는 요청 본문 원문(`body`)이 실려 있어 그대로 로그에 남기면 안 된다. */
const BODY_PARSER_TYPES = new Set([
  "entity.parse.failed",
  "entity.too.large",
  "entity.verify.failed",
  "encoding.unsupported",
  "charset.unsupported",
  "request.aborted",
  "request.size.invalid",
  "stream.encoding.set",
  "stream.not.readable",
]);

export interface BodyParserErrorInfo {
  type: string;
  status: number;
}

/** express.json이 던진 본문 파싱 오류인지 판별한다(본문 원문은 돌려주지 않는다). */
export function bodyParserError(err: unknown): BodyParserErrorInfo | null {
  if (typeof err !== "object" || err === null) return null;
  const type = (err as { type?: unknown }).type;
  const status = (err as { status?: unknown }).status;
  if (typeof type !== "string" || !BODY_PARSER_TYPES.has(type)) return null;
  return { type, status: typeof status === "number" && status >= 400 && status < 500 ? status : 400 };
}

/** 본문 파싱 오류 응답(표준 `{error:{code,message}}`). 413은 payload_too_large, 그 밖은 400 validation_error. */
export function bodyParserAppError(info: BodyParserErrorInfo): AppError {
  if (info.status === 413) return new AppError("payload_too_large", "요청 본문이 너무 큽니다.", 413);
  return new AppError("validation_error", "요청 형식이 올바르지 않습니다.", 400);
}

/** 로그용: 오류 유형·상태·라우트만 남긴다(본문·쿼리 없음). */
export function logBodyParserError(info: BodyParserErrorInfo, req: Request): void {
  console.warn(`[errorHandler] 요청 본문 오류 type=${info.type} status=${info.status} route=${req.method} ${(req.originalUrl || req.url).split("?")[0] ?? ""}`);
}

/**
 * 모든 라우트 뒤에 등록하는 전역 에러 핸들러.
 * AppError는 code/status/message/details를 그대로 사용하고,
 * body-parser 오류(잘못된 JSON·100KB 초과)는 400/413으로 바꾸며 본문 원문을 로그에 남기지 않는다(3A QA MEDIUM-2).
 * 그 외 예상치 못한 에러는 500 + internal_error로 감싼다.
 */
export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  const parse = bodyParserError(err);
  if (parse) {
    logBodyParserError(parse, req);
    const appError = bodyParserAppError(parse);
    res.status(appError.status).json({ error: { code: appError.code, message: appError.message } });
    return;
  }

  if (err instanceof AppError) {
    res.status(err.status).json({
      error: {
        code: err.code,
        message: err.message,
        ...(err.details !== undefined ? { details: err.details } : {}),
      },
    });
    return;
  }

  // AppError가 아닌 예상 못한 에러(Supabase/OpenAI SDK 원본 에러 등)는 서버 로그에만 원본을
  // 남기고, 클라이언트에는 일반 메시지만 노출한다(Final QA MEDIUM-1 — 원본 메시지가 그대로
  // 노출되면 내부 구현 세부사항이 새어나갈 수 있다).
  console.error("[errorHandler] 예상치 못한 오류", err);
  res.status(500).json({ error: { code: "internal_error", message: "예상치 못한 오류가 발생했습니다." } });
};
