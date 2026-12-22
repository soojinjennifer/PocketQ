import type { ResumeWorkContext } from "shared-types";

/** 두 풀이 맥락의 줄(번호·내용)과 판정 근거가 모두 같은지 본다. 같으면 상세에서 풀이 줄 목록을 한 번만 보여준다. */
export function isSameWorkContext(a: ResumeWorkContext, b: ResumeWorkContext): boolean {
  return (
    a.lastValidLine === b.lastValidLine &&
    a.stallLine === b.stallLine &&
    a.lines.length === b.lines.length &&
    a.lines.every((line, index) => {
      const other = b.lines[index];
      return other !== undefined && line.lineNo === other.lineNo && line.latex === other.latex;
    })
  );
}
