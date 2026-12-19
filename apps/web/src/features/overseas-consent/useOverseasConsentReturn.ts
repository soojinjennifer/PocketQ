import { useLocation } from "react-router";
import { readOverseasConsentReturn, type OverseasConsentReturn } from "./overseasConsentReturn";

/** `/consent/overseas?returnTo=…`의 돌아갈 곳(허용 목록, 없으면 마이페이지). page는 헤더 뒤로 가기에, 폼은 결과·"나중에"에 쓴다. */
export function useOverseasConsentReturn(): OverseasConsentReturn {
  return readOverseasConsentReturn(useLocation().search);
}
