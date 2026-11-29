/**
 * 관리자 환불의 권한 조정 규칙(결제 3-3 D5, L1 §4.2·§8).
 * `revoke_now`(즉시 이용 종료)는 **구독의 현재 기간 주문**에만 쓸 수 있다. 지난 기간 주문을 환불하면서 지금 기간 이용까지 끊으면
 * 사용자는 이번 기간 결제분을 환불받지 못한 채 이용을 잃는다 → 서버가 거부한다(409). 지난 기간 주문은 `none` 또는 `keep_until_period_end`.
 * 같은 규칙이 RPC `billing_request_refund`(마이그레이션 3-3)와 in-memory store에도 있다.
 */
const OPEN_STATUSES: readonly string[] = ["active", "cancel_scheduled", "past_due"];

export function isRevokePastPeriod(order: { periodEnd: Date }, sub: { status: string; currentPeriodEnd: Date | null }): boolean {
  if (!OPEN_STATUSES.includes(sub.status) || sub.currentPeriodEnd === null) return false;
  return order.periodEnd.getTime() !== sub.currentPeriodEnd.getTime();
}

export const REVOKE_PAST_PERIOD_MESSAGE =
  "지난 기간 주문에는 revoke_now를 쓸 수 없어요. 지금 이용 중인 기간의 주문을 환불하거나 entitlementAction을 none 또는 keep_until_period_end로 보내 주세요.";

/**
 * 적용 단계 가드(3-3 D5, QA M1): revoke_now 환불이 미확정(requested·unknown)인 사이 갱신 결제가 성공해 주문이 지난 기간이 된 뒤
 * 재전송이 성공하면, `billing_apply_refund`(마이그레이션 3-3)·in-memory store가 구독을 refunded로 바꾸지 않고 권한 조정을 none으로 낮춘다.
 * 주문·환불 기록(canceled_amount·done)은 그대로 반영하고 환불 행 error_code에 이 표시를 남긴다(entitlement_action은 요청값 그대로).
 * 서비스는 `refund_revoke_downgraded`(critical) 운영 알림을 낸다.
 */
export const REVOKE_DOWNGRADED_CODE = "REVOKE_PAST_PERIOD_DOWNGRADED";
