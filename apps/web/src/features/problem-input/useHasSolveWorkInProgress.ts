import { useProblemInput } from "./useProblemInput";

/**
 * 풀이 화면에서 "작업 중"인지 — 떠나면 메모리에만 있는 상태(사진·필기·진단·채팅)를 잃는 경우 `true`.
 * 판정은 Provider가 가진 값 세 가지로 충분하다(오너 결정 D-4):
 * - `hasProblemInput`: 올린 사진 또는 INPUT 캔버스 필기 획이 있다.
 * - `problemId !== null`: 문제 인식이 끝나 풀이 세션이 시작됐다(풀이·진단·이어풀기·채팅은 모두 이 뒤에만 생긴다).
 * - `workStrokes.length > 0`: WORK 캔버스에 학생 풀이 필기가 있다.
 * "새 문제 풀기"(`startNewProblem`)는 세 값을 모두 비우므로 그 뒤에는 다시 `false`다.
 * `/solve/pencilcanvas`·`/solve/landscape`(Provider 안)에서만 쓸 수 있다.
 */
export function useHasSolveWorkInProgress(): boolean {
  const { hasProblemInput, problemId, workStrokes } = useProblemInput();
  return hasProblemInput || problemId !== null || workStrokes.length > 0;
}
