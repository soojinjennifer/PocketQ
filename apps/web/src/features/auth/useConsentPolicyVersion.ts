import { useState } from "react";
import { consentPolicyVersionAt } from "./signupConsent";

/**
 * 동의 화면이 보여 주고 기록할 정책 버전. 화면을 처음 그릴 때 한 번 정한다 — 화면을 연 채 2026-12-30 00:00 KST가 지나도 보여 준
 * 문서(현행본)와 기록하는 버전이 어긋나지 않는다. 다시 들어오면 그 시각 기준으로 다시 정한다.
 *
 * @param now 판정 시각. 테스트가 경계를 고정할 때만 넘긴다.
 */
export function useConsentPolicyVersion(now: () => Date = () => new Date()): string {
  const [policyVersion] = useState(() => consentPolicyVersionAt(now()));
  return policyVersion;
}
