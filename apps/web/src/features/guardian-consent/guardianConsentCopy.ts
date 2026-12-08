/**
 * 보호자 동의 결과(6B) 문구. 오너 확정 전 권장안은 여기 한 곳에서만 바꾼다(계획 §6.7·Q-16 A안).
 */

/** 6B 둘째 문단 — 승인 직후(철회 토큰이 메모리에 있음), 철회 메일도 보냈을 때. (결정 필요: Figma "동의는 이 페이지에서 언제든 철회할 수 있어요." 대신 권장안) */
export const APPROVED_REVOKE_HERE_COPY = "동의는 이 화면이나 동의 완료 메일의 링크에서 철회할 수 있어요.";

/** 6B 둘째 문단 — 새로고침·링크 재방문(조회)으로 연 승인 상태. 이 화면에는 철회 수단이 없다. */
export const APPROVED_REVOKE_BY_MAIL_COPY =
  "동의를 철회하려면 동의 완료 안내 메일의 철회 링크를 이용해 주세요.";

/** 승인했지만 철회 안내 메일 발송 실패(`revokeAvailable === false`) — 이 화면이 유일한 철회 수단. (결정 필요: 권장 문구) */
export const REVOKE_MAIL_FAILED_WARNING =
  "철회 안내 메일을 보내지 못했어요. 철회가 필요하면 이 화면을 닫기 전에 철회하거나 고객센터로 문의해 주세요.";

/**
 * 승인했지만 철회 메일 발송 실패(`revokeAvailable === false`)인데 이 화면에 철회 토큰도 없을 때(조회 경로 아님 — 승인 응답 이상).
 * 메일 링크 안내가 사실이 아니므로 문의 안내로. (결정 필요: 권장 문구)
 */
export const APPROVED_REVOKE_CONTACT_COPY =
  "철회 안내 메일을 보내지 못했어요. 동의를 철회하려면 고객센터로 문의해 주세요.";

/** 6B 주 버튼(Figma 문구 그대로). */
export const REVOKE_HERE_BUTTON_LABEL = "동의 철회 하기";
