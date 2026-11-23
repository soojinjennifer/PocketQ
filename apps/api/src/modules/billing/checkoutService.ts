import type {
  BillingCardSummary,
  CheckoutBlocker,
  CheckoutPreviewOpen,
  CheckoutResult,
  CheckoutStartResponse,
} from "shared-types";
import type {
  BillingCheckoutRepository,
  BillingMethodRecord,
  CheckoutSessionRecord,
  BillingProfile,
  PaymentOrderRecord,
  PlanRecord,
  SubscriptionRecord,
} from "../../infrastructure/persistence/billingCheckoutRepository";
import type { GuardianConsentRepository } from "../../infrastructure/persistence/guardianConsentRepository";
import type { TossClientFactory } from "../../infrastructure/payments/toss/resolveTossClient";
import { sanitizeTossPayment } from "../../infrastructure/payments/toss/sanitizeTossPayment";
import {
  TossApiError,
  isDefinitiveChargeFailure,
  isTossCredentialError,
  isTossPaymentNotFound,
  type TossClient,
  type TossPayment,
} from "../../infrastructure/payments/toss/tossClient";
import { AppError } from "../../shared/errors/AppError";
import type { AuthenticatedUser } from "../../shared/types/auth-user";
import type { OpenCheckoutGate, RequestMeta } from "./billingContext";
import { billingDateForPeriodEnd, computeFirstPeriod, formatKstDate } from "./billingPeriod";
import type { EntitlementService } from "./getEntitlement";
import { formatKstMonthDay } from "./kstTime";
import { maskCardNumber, maskForLog } from "./maskers";
import { billingKeyAad, createSecretBox } from "./secretBox";
import { generateOrderId, sha256Hex } from "./tokens";

/**
 * 구독 신청·첫 결제 서비스(L1_BILLING §4.2·§4.3·§6.1·§6.5, 계획 "잠금·멱등"·"API").
 *
 * 이중 청구 방지(§1.3):
 * 1. 구독: incomplete insert, 23505면 기존 행 재사용
 * 2. 주문: 사용자별 진행 중 주문 1건(부분 고유 인덱스 F3). 23505면 새 청구 없이 기존 주문 정리 먼저
 * 3. 세션 CAS(started → confirming). 진 요청은 ~10초 1초 간격 재조회 후 결과, 아니면 processing
 * 4. 같은 authKey(sha256)로 끝난 세션이면 토스 재호출 없이 저장 result
 * 5. Idempotency-Key = orderId
 * 6. 응답 유실: unknown → 주문 조회 1회. DONE → 성공, 실패 확정 → 실패, NOT_FOUND/조회 실패 → processing.
 *    다음 요청(preview·start·confirm·retry) 때 진행 중 주문을 다시 조회해 정리하고, 생성 5분이 지나도 NOT_FOUND면 실패.
 *    **조회로 확인하기 전에는 다시 청구하지 않는다.**
 * 토스 호출 중에는 어떤 DB 잠금도 잡지 않는다(부분 고유 인덱스가 잠금 역할).
 */

export const PLAN_ID = "basic_monthly";
export const SESSION_TTL_MS = 60 * 60 * 1000;
export const INFLIGHT_NOT_FOUND_GRACE_MS = 5 * 60 * 1000;
export const CONFIRM_WAIT_MS = 10_000;
export const CONFIRM_POLL_MS = 1_000;
/**
 * confirming 세션이 이 시간 동안 바뀌지 않으면 고착으로 본다. 정상 처리는 토스 호출 30초(+응답 유실 시 조회 30초) 안에 끝나고
 * 그사이 세션을 갱신하므로(카드 저장·주문 연결) 2분 이상 멈춘 세션은 처리하던 요청이 죽은 것이다.
 */
export const STALE_CONFIRMING_MS = 2 * 60 * 1000;
/** 재결제 때 이전 동의를 다시 쓸 수 있는 시간(Q-O7). 지나면 동의를 다시 받는다. */
export const RETRY_CONSENT_REUSE_MS = 24 * 60 * 60 * 1000;

const TERMINAL_SESSION_STATUSES = new Set(["succeeded", "payment_failed", "auth_failed"]);
const FAILED_PAYMENT_STATUSES = new Set(["ABORTED", "EXPIRED"]);

export interface CheckoutServiceDeps {
  repo: BillingCheckoutRepository;
  guardianRepo: GuardianConsentRepository;
  entitlement: EntitlementService;
  tossFactory: TossClientFactory;
  clock: () => Date;
  sleep?: (ms: number) => Promise<void>;
  confirmWaitMs?: number;
  confirmPollMs?: number;
}

export interface CheckoutStartInput {
  planId: string;
  shownNextBillingDate: string;
}

export interface CheckoutConfirmInput {
  checkoutId: string;
  authKey: string;
  customerKey: string;
}

export interface CheckoutService {
  preview(user: AuthenticatedUser, gate: OpenCheckoutGate): Promise<CheckoutPreviewOpen>;
  start(user: AuthenticatedUser, gate: OpenCheckoutGate, input: CheckoutStartInput, meta: RequestMeta): Promise<CheckoutStartResponse>;
  confirm(user: AuthenticatedUser, gate: OpenCheckoutGate, input: CheckoutConfirmInput): Promise<CheckoutResult>;
  /** agreed: 이번 요청에 정기결제·약관 동의 두 개를 함께 보냈는지. 없으면 24시간 안의 같은 조건 동의를 재사용한다(Q-O7). */
  retry(user: AuthenticatedUser, gate: OpenCheckoutGate, meta: RequestMeta, agreed: boolean): Promise<CheckoutResult>;
}

function cardSummary(method: BillingMethodRecord | null): BillingCardSummary {
  return { company: method?.cardCompany ?? null, numberMasked: method?.cardNumberMasked ?? null };
}

function orderNameFor(plan: PlanRecord): string {
  return `수풀잉 ${plan.name} 1개월`;
}

const SESSION_INVALID_MESSAGE = "결제 정보를 찾지 못했어요. 구독 신청을 처음부터 다시 진행해 주세요.";
const INFLIGHT_MESSAGE = "이전 결제를 확인하고 있어요. 잠시 후 다시 시도해 주세요.";
const NOT_FOUND_FAILURE_MESSAGE = "결제가 완료되지 않았어요. 다시 시도해 주세요.";

export function createCheckoutService(deps: CheckoutServiceDeps): CheckoutService {
  const { repo, guardianRepo, entitlement, tossFactory, clock } = deps;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const confirmWaitMs = deps.confirmWaitMs ?? CONFIRM_WAIT_MS;
  const confirmPollMs = deps.confirmPollMs ?? CONFIRM_POLL_MS;

  async function requirePlan(): Promise<PlanRecord> {
    const plan = await repo.getPlan(PLAN_ID);
    if (!plan?.isActive) throw new AppError("billing_unavailable", "지금은 구독을 신청할 수 없어요.", 403);
    return plan;
  }

  async function cardFor(subscription: SubscriptionRecord | null): Promise<BillingCardSummary> {
    if (!subscription?.billingMethodId) return cardSummary(null);
    return cardSummary(await repo.getBillingMethod(subscription.billingMethodId));
  }

  // ── 결제 결과 반영 ────────────────────────────────────────────────────────

  async function settleSuccess(order: PaymentOrderRecord, payment: TossPayment, attemptId: string | null, card: BillingCardSummary): Promise<CheckoutResult> {
    const parsedApproved = payment.approvedAt ? new Date(payment.approvedAt) : null;
    const approvedAt = parsedApproved && !Number.isNaN(parsedApproved.getTime()) ? parsedApproved : clock();
    const period = computeFirstPeriod(approvedAt);
    if (period.periodEnd.getTime() !== order.periodEnd.getTime()) {
      // Q-O8: 미리보기·주문 생성 뒤 KST 날짜가 바뀌었다. 결제는 진행하고 실제 승인 시각 기준 값을 쓴다.
      console.warn(`[checkout] 승인 시각 기준 이용 기간이 주문 생성 때와 달라 실제 값으로 반영합니다(order ${order.orderId}).`);
    }
    if (payment.totalAmount !== null && payment.totalAmount !== order.amount) {
      console.error(`[checkout] 승인 금액이 주문 금액과 다릅니다(order ${order.orderId}) — 운영 확인 필요`);
    }
    const applied = await repo.applyInitialPayment({
      orderUuid: order.id,
      paymentKey: payment.paymentKey,
      approvedAt,
      periodEnd: period.periodEnd,
      anchorDay: period.anchorDay,
      attemptId,
      rawResponse: sanitizeTossPayment(payment),
    });
    if (!applied.applied && applied.orderStatus !== "paid") {
      console.error(`[checkout] 토스는 승인(DONE)인데 주문 상태가 ${applied.orderStatus ?? "없음"}입니다(order ${order.orderId}) — 운영 확인 필요`);
      const processing: CheckoutResult = { outcome: "processing", card };
      await repo.updateSessionsForOrder(order.id, { status: "processing", result: processing });
      return processing;
    }
    if (applied.applied && !applied.subscriptionActivated) {
      console.error(`[checkout] 결제는 반영됐지만 구독이 incomplete가 아니어서 활성화하지 못했습니다(order ${order.orderId}) — 운영 확인 필요`);
    }
    const result: CheckoutResult = {
      outcome: "succeeded",
      subscription: { currentPeriodEnd: period.periodEnd.toISOString(), nextBillingDate: formatKstDate(period.nextBillingDate) },
      card,
    };
    await repo.updateSessionsForOrder(order.id, { status: "succeeded", result });
    return result;
  }

  async function settleFailure(
    order: PaymentOrderRecord,
    attemptId: string | null,
    failure: { code: string; message: string },
    rawResponse: unknown,
    card: BillingCardSummary,
  ): Promise<CheckoutResult> {
    const marked = await repo.markPaymentFailed({ orderUuid: order.id, attemptId, errorCode: failure.code, errorMessage: failure.message, rawResponse });
    if (!marked.applied && marked.orderStatus === "paid") {
      // 다른 요청이 먼저 성공을 반영했다(웹훅·대사·동시 확인). 실패로 덮지 않는다.
      const session = await findResultForOrder(order);
      if (session) return session;
    }
    const result: CheckoutResult = { outcome: "payment_failed", failure, card };
    await repo.updateSessionsForOrder(order.id, { status: "payment_failed", result });
    return result;
  }

  async function findResultForOrder(order: PaymentOrderRecord): Promise<CheckoutResult | null> {
    const subscription = await repo.getInProgressSubscription(order.userId);
    if (!subscription || subscription.status === "incomplete" || !subscription.currentPeriodEnd) return null;
    const period = subscription.currentPeriodEnd;
    const nextBillingDate = formatKstDate(billingDateForPeriodEnd(period));
    return {
      outcome: "succeeded",
      subscription: { currentPeriodEnd: period.toISOString(), nextBillingDate },
      card: await cardFor(subscription),
    };
  }

  async function markProcessing(order: PaymentOrderRecord, card: BillingCardSummary): Promise<CheckoutResult> {
    const result: CheckoutResult = { outcome: "processing", card };
    await repo.updateSessionsForOrder(order.id, { status: "processing", result });
    return result;
  }

  /** 응답을 못 받은(또는 아직 정리 안 된) 주문을 토스에 조회해 정리한다. 조회 전 재청구는 하지 않는다. */
  async function resolveByLookup(toss: TossClient, order: PaymentOrderRecord, attemptId: string | null, card: BillingCardSummary): Promise<CheckoutResult> {
    let payment: TossPayment;
    try {
      payment = await toss.getPaymentByOrderId(order.orderId);
    } catch (error) {
      if (isTossPaymentNotFound(error)) {
        if (clock().getTime() - order.createdAt.getTime() >= INFLIGHT_NOT_FOUND_GRACE_MS) {
          return settleFailure(order, attemptId, { code: "NOT_FOUND_PAYMENT", message: NOT_FOUND_FAILURE_MESSAGE }, null, card);
        }
        return markProcessing(order, card);
      }
      console.error(`[checkout] 주문 조회 실패 — 처리 중으로 둡니다(order ${order.orderId})`, error instanceof Error ? error.message : "unknown");
      return markProcessing(order, card);
    }
    if (payment.status === "DONE") return settleSuccess(order, payment, attemptId, card);
    if (payment.status && FAILED_PAYMENT_STATUSES.has(payment.status)) {
      return settleFailure(order, attemptId, payment.failure ?? { code: payment.status, message: NOT_FOUND_FAILURE_MESSAGE }, sanitizeTossPayment(payment), card);
    }
    return markProcessing(order, card);
  }

  /** 빌링 결제 1회. Idempotency-Key = orderId. */
  async function charge(
    toss: TossClient,
    order: PaymentOrderRecord,
    billingKey: string,
    customerKey: string,
    card: BillingCardSummary,
  ): Promise<CheckoutResult> {
    const attemptId = await repo.insertAttempt(order.id, order.orderId);
    let payment: TossPayment;
    try {
      payment = await toss.chargeBilling({
        billingKey,
        customerKey,
        amount: order.amount,
        orderId: order.orderId,
        orderName: order.orderName ?? "수풀잉 구독",
        idempotencyKey: order.orderId,
      });
    } catch (error) {
      if (error instanceof TossApiError && isTossCredentialError(error)) {
        console.error(`[checkout] 토스 인증 오류(${error.code}) — 결제 키 설정을 확인하세요(order ${order.orderId})`);
        await settleFailure(order, attemptId, { code: error.code, message: "결제 서비스에 일시적인 문제가 있어요." }, null, card);
        throw new AppError("billing_provider_error", "결제 서비스에 일시적인 문제가 있어요. 잠시 후 다시 시도해 주세요.", 502);
      }
      if (error instanceof TossApiError && isDefinitiveChargeFailure(error)) {
        return settleFailure(order, attemptId, { code: error.code, message: error.message }, { code: error.code, status: error.status }, card);
      }
      // 타임아웃·네트워크·5xx·처리 중(409): 결제됐는지 모른다 → unknown으로 두고 조회 1회.
      console.warn(`[checkout] 결제 응답을 확인하지 못해 주문을 조회합니다(order ${order.orderId})`);
      await repo.markOrderUnknown(order.id, attemptId);
      return resolveByLookup(toss, order, attemptId, card);
    }
    if (payment.status === "DONE") return settleSuccess(order, payment, attemptId, card);
    if (payment.status && FAILED_PAYMENT_STATUSES.has(payment.status)) {
      return settleFailure(order, attemptId, payment.failure ?? { code: payment.status, message: NOT_FOUND_FAILURE_MESSAGE }, sanitizeTossPayment(payment), card);
    }
    await repo.markOrderUnknown(order.id, attemptId);
    return resolveByLookup(toss, order, attemptId, card);
  }

  /**
   * 진행 중 주문(pending·unknown)이 있으면 조회로 정리한다. 없으면 null.
   * 막 만든 pending 주문(5분 이내)은 다른 요청이 지금 토스에 결제를 요청하는 중일 수 있으므로 조회·변경 없이 processing만 돌려준다.
   * unknown(응답 유실)이거나 오래된 pending(서버가 도중에 죽음)만 조회한다.
   */
  async function settleInflight(toss: TossClient, userId: string): Promise<CheckoutResult | null> {
    const order = await repo.findInflightOrder(userId);
    if (!order) return null;
    const subscription = await repo.getInProgressSubscription(userId);
    const card = await cardFor(subscription);
    if (order.status === "pending" && clock().getTime() - order.createdAt.getTime() < INFLIGHT_NOT_FOUND_GRACE_MS) {
      return { outcome: "processing", card };
    }
    return resolveByLookup(toss, order, null, card);
  }

  // ── 자격 검사 ────────────────────────────────────────────────────────────

  interface Eligibility {
    subscription: SubscriptionRecord | null;
    profile: BillingProfile | null;
    guardianConsentId: string | null;
  }

  /** start·confirm·retry 공통 검사(계획 "검사 순서"). 통과하면 연결할 보호자 동의 id를 돌려준다. */
  async function assertEligible(userId: string, plan: PlanRecord, allowIncomplete: boolean): Promise<Eligibility> {
    const subscription = await repo.getInProgressSubscription(userId);
    if (subscription?.provider === "apple") {
      throw new AppError("subscription_exists_other_provider", "App Store에서 결제한 구독이 이용 중이에요.", 409);
    }
    if (subscription && subscription.status !== "incomplete") {
      throw new AppError("already_subscribed", "이미 Basic을 구독하고 있어요.", 409);
    }
    if (subscription && !allowIncomplete) {
      throw new AppError("conflict", "이전 결제를 마무리해 주세요.", 409);
    }
    const profile = await repo.getProfile(userId);
    if (!profile?.ageDeclaration || !profile.ageDeclaredAt) {
      throw new AppError("age_declaration_required", "만 19세 이상인지 먼저 알려 주세요.", 409);
    }
    let guardianConsentId: string | null = null;
    if (profile.ageDeclaration === "minor_under_19") {
      const approved = await guardianRepo.findApproved(userId, { planId: plan.id, amount: plan.amount, interval: plan.interval });
      if (!approved) throw new AppError("guardian_consent_required", "보호자 동의가 필요해요.", 403);
      guardianConsentId = approved.id;
    }
    return { subscription, profile, guardianConsentId };
  }

  async function freeAccessNotice(user: AuthenticatedUser): Promise<CheckoutPreviewOpen["freeAccessNotice"]> {
    try {
      const { decision, now } = await entitlement.getEntitlement(user);
      const end = decision.freeAccessEnd;
      const willForfeit = (decision.state === "open_promo" || decision.state === "trial") && end !== null && end.getTime() > now.getTime();
      if (!willForfeit) return { willForfeit: false, freeAccessEndAt: end ? end.toISOString() : null, message: null };
      const label = formatKstMonthDay(new Date(end.getTime() - 1));
      return {
        willForfeit: true,
        freeAccessEndAt: end.toISOString(),
        message: `지금 결제하면 남은 무료 이용 기간(${label}까지)은 사라지고, 오늘부터 Basic 이용 기간이 시작돼요.`,
      };
    } catch (error) {
      console.error("[checkout] 무료 이용 기간 조회 실패 — 소멸 고지를 생략합니다", error instanceof Error ? error.message : "unknown");
      return { willForfeit: false, freeAccessEndAt: null, message: null };
    }
  }

  /** 24시간 안의 같은 조건(약관·환불 버전·금액·주기) 토스 동의가 있으면 재사용할 수 있다(Q-O7). */
  async function hasReusableConsent(userId: string, gate: OpenCheckoutGate, plan: PlanRecord): Promise<boolean> {
    const latest = await repo.getLatestConsent(userId);
    if (!latest) return false;
    return (
      clock().getTime() - latest.consentedAt.getTime() < RETRY_CONSENT_REUSE_MS &&
      latest.termsVersion === gate.settings.paidTermsVersion &&
      latest.refundPolicyVersion === gate.settings.refundPolicyVersion &&
      latest.shownAmount === plan.amount &&
      latest.shownInterval === plan.interval
    );
  }

  interface ConfirmContext {
    customerKey: string;
    plan: PlanRecord;
  }

  /** confirm 공통 검사: customerKey 대조(§6.2) → 플랜 → 다른 결제사·이미 구독·보호자 동의. */
  async function prepareConfirm(userId: string, customerKeyInput: string): Promise<ConfirmContext> {
    const profile = await repo.getProfile(userId);
    if (!profile?.customerKey || profile.customerKey !== customerKeyInput) {
      console.warn(
        `[checkout] customerKey 불일치로 거부했습니다(user ${maskForLog(userId)}, 받은 값 ${maskForLog(customerKeyInput)}, 저장 값 ${profile?.customerKey ? maskForLog(profile.customerKey) : "없음"})`,
      );
      throw new AppError("customer_key_mismatch", "결제 정보가 올바르지 않아요. 구독 신청을 처음부터 다시 진행해 주세요.", 403);
    }
    const plan = await requirePlan();
    await assertEligible(userId, plan, true);
    return { customerKey: profile.customerKey, plan };
  }

  /** processing·confirming 세션을 다시 확인할 때: 진행 중 주문을 조회로 정리하고 세션 결과를 돌려준다. */
  async function settleSessionOrder(toss: TossClient, userId: string, sessionId: string): Promise<CheckoutResult> {
    const settled = await settleInflight(toss, userId);
    const reloaded = await repo.getSession(sessionId);
    if (reloaded?.result && reloaded.status !== "confirming") return reloaded.result;
    return settled ?? { outcome: "processing" };
  }

  /**
   * 주문을 만든 뒤 구독이 아직 incomplete인지 다시 확인한다(이중 청구 방지 보강).
   * 다른 주문이 결제돼 구독이 active가 됐다면 그 주문은 이미 inflight가 아니므로(paid 반영과 구독 활성화는 같은 RPC 트랜잭션)
   * 새 주문 insert가 성공한 시점에는 활성화가 커밋돼 있다 → 재조회에서 반드시 보인다. 그러면 새 주문은 청구 없이 실패 처리한다.
   */
  async function createOrderGuarded(
    input: Parameters<BillingCheckoutRepository["createOrder"]>[0],
  ): Promise<{ order: PaymentOrderRecord } | { conflict: true } | { alreadyActive: CheckoutResult }> {
    const created = await repo.createOrder(input);
    if ("conflict" in created) return created;
    const subscription = await repo.getInProgressSubscription(input.userId);
    if (subscription?.id === input.subscriptionId && subscription.status === "incomplete") return created;
    await repo.markPaymentFailed({
      orderUuid: created.order.id,
      attemptId: null,
      errorCode: "ALREADY_SUBSCRIBED",
      errorMessage: "이미 진행 중인 구독이 있어요.",
      rawResponse: null,
    });
    const active = await findResultForOrder(created.order);
    return { alreadyActive: active ?? { outcome: "auth_failed", failure: { code: "ALREADY_SUBSCRIBED", message: "이미 진행 중인 구독이 있어요." } } };
  }

  /**
   * CAS로 잡은(또는 인수한) 세션을 끝까지 처리한다. 예외가 나면 세션을 풀어 고착을 막는다:
   * - 주문을 만들기 전(청구 시도 전) → started로 되돌린다(authKey 해시·저장한 카드 유지 → 같은 authKey로 재시도, 빌링키 재발급 없이 이어감)
   * - 주문을 만든 뒤(청구했을 수 있음) → 주문 pending→unknown, 세션 processing → 다음 확인 때 토스 조회로만 정리(재청구 없음)
   * 원래 예외는 그대로 던진다(errorHandler가 로깅·500). 의도적으로 던진 AppError는 이미 세션을 정리했으므로 그대로 둔다.
   */
  async function runClaimed(
    toss: TossClient,
    gate: OpenCheckoutGate,
    userId: string,
    session: CheckoutSessionRecord,
    authKey: string,
    ctx: ConfirmContext,
  ): Promise<CheckoutResult> {
    const state: { orderUuid: string | null } = { orderUuid: session.paymentOrderId };
    try {
      return await processClaimed(toss, gate, userId, session, authKey, ctx, state);
    } catch (error) {
      // AppError(이미 구독·토스 키 오류 등)는 세션 상태를 이미 정리한 뒤 던진 것이다 — 덮어쓰지 않는다.
      if (error instanceof AppError) throw error;
      try {
        if (state.orderUuid) {
          await repo.markOrderUnknown(state.orderUuid, null);
          await repo.updateSession(session.id, { status: "processing", result: { outcome: "processing" } });
        } else {
          await repo.updateSession(session.id, { status: "started" });
        }
      } catch (releaseError) {
        console.error(
          `[checkout] 결제 세션 해제 실패 — ${STALE_CONFIRMING_MS / 60_000}분 뒤 재확인이 인수합니다(session ${maskForLog(session.id)})`,
          releaseError instanceof Error ? releaseError.message : "unknown",
        );
      }
      throw error;
    }
  }

  async function processClaimed(
    toss: TossClient,
    gate: OpenCheckoutGate,
    userId: string,
    session: CheckoutSessionRecord,
    authKey: string,
    { customerKey, plan }: ConfirmContext,
    state: { orderUuid: string | null },
  ): Promise<CheckoutResult> {
    const box = createSecretBox(gate.config.encryptionKey);

    // 인수한 세션에 이미 주문이 있으면 청구하지 않고 그 주문만 조회로 정리한다.
    if (session.paymentOrderId) {
      const order = await repo.getOrder(session.paymentOrderId);
      if (!order) throw new Error("[checkout] 세션의 주문을 찾지 못했습니다.");
      const card = cardSummary(session.billingMethodId ? await repo.getBillingMethod(session.billingMethodId) : null);
      let result: CheckoutResult;
      if (order.status === "pending" || order.status === "unknown") {
        await repo.markOrderUnknown(order.id, null);
        result = await resolveByLookup(toss, { ...order, status: "unknown" }, null, card);
      } else if (order.status === "paid") {
        result = (await findResultForOrder(order)) ?? { outcome: "processing", card };
      } else {
        result = { outcome: "payment_failed", failure: { code: "PAYMENT_FAILED", message: NOT_FOUND_FAILURE_MESSAGE }, card };
      }
      await repo.updateSession(session.id, { status: result.outcome, result });
      return result;
    }

    // 이전 결제(다른 세션·재결제)의 진행 중 주문이 남아 있으면 새로 청구하지 않는다(§1.3-2·6).
    const settled = await settleInflight(toss, userId);
    if (settled?.outcome === "succeeded") {
      await repo.updateSession(session.id, { status: "superseded" });
      throw new AppError("already_subscribed", "이미 Basic을 구독하고 있어요.", 409);
    }
    if (settled?.outcome === "processing") {
      // 세션을 다시 started로 돌려 같은 authKey로 나중에 이어서 확인할 수 있게 한다(authKey 해시는 유지).
      await repo.updateSession(session.id, { status: "started" });
      return settled;
    }

    // 빌링키(§6.1-5). 앞선 시도에서 이미 발급·저장했으면(세션에 카드 id) 재발급하지 않는다.
    // authKey·billingKey는 로그·응답·DB 원문에 남기지 않는다.
    let billingKey: string;
    let method: BillingMethodRecord;
    const saved = session.billingMethodId ? await repo.getBillingMethod(session.billingMethodId) : null;
    if (saved?.status === "active" && saved.userId === userId) {
      method = saved;
      billingKey = box.open(saved.billingKeyEncrypted, billingKeyAad(userId));
    } else {
      let issued;
      try {
        issued = await toss.issueBillingKey({ authKey, customerKey });
      } catch (error) {
        if (error instanceof TossApiError && error.status >= 400 && error.status < 500 && !isTossCredentialError(error)) {
          const result: CheckoutResult = { outcome: "auth_failed", failure: { code: error.code, message: error.message } };
          await repo.updateSession(session.id, { status: "auth_failed", result });
          return result;
        }
        const result: CheckoutResult = {
          outcome: "auth_failed",
          failure: { code: "PROVIDER_ERROR", message: "카드 등록을 확인하지 못했어요. 잠시 후 다시 시도해 주세요." },
        };
        await repo.updateSession(session.id, { status: "auth_failed", result });
        console.error("[checkout] 빌링키 발급 중 토스 오류", error instanceof TossApiError ? `${error.status} ${error.code}` : error instanceof Error ? error.name : "unknown");
        throw new AppError("billing_provider_error", "결제 서비스에 일시적인 문제가 있어요. 잠시 후 다시 시도해 주세요.", 502);
      }
      billingKey = issued.billingKey;
      method = await repo.insertBillingMethod({
        userId,
        billingKeyEncrypted: box.seal(issued.billingKey, billingKeyAad(userId)),
        cardCompany: issued.cardCompany,
        cardNumberMasked: maskCardNumber(issued.cardNumber ?? issued.card?.number ?? null),
        cardType: issued.card?.cardType ?? null,
      });
      await repo.updateSession(session.id, { billingMethodId: method.id });
    }

    const card = cardSummary(method);
    const subscription = await repo.createIncompleteSubscription(userId, plan.id, method.id);
    if (subscription.provider !== "toss" || subscription.status !== "incomplete") {
      // 발급과 사이에 다른 구독이 활성화됐다(경합). 청구하지 않는다.
      const result: CheckoutResult = { outcome: "auth_failed", failure: { code: "ALREADY_SUBSCRIBED", message: "이미 진행 중인 구독이 있어요." }, card };
      await repo.updateSession(session.id, { status: "auth_failed", result, billingMethodId: method.id });
      return result;
    }
    if (subscription.billingMethodId !== method.id) await repo.attachBillingMethod(subscription.id, method.id);

    const now = clock();
    const period = computeFirstPeriod(now);
    const kind = session.kind === "retry_new_card" ? "retry" : "initial";
    const createdOrder = await createOrderGuarded({
      orderId: generateOrderId(kind),
      userId,
      subscriptionId: subscription.id,
      kind,
      periodStart: now,
      periodEnd: period.periodEnd,
      amount: plan.amount,
      orderName: orderNameFor(plan),
    });
    if ("conflict" in createdOrder) {
      // 다른 요청이 먼저 주문을 만들었다(F3). 새로 청구하지 않고 그 주문을 정리한다.
      const inflight = (await settleInflight(toss, userId)) ?? { outcome: "processing", card };
      await repo.updateSession(session.id, { status: inflight.outcome, result: inflight, billingMethodId: method.id, subscriptionId: subscription.id });
      return inflight;
    }
    if ("alreadyActive" in createdOrder) {
      await repo.updateSession(session.id, { status: createdOrder.alreadyActive.outcome, result: createdOrder.alreadyActive });
      return createdOrder.alreadyActive;
    }
    const order = createdOrder.order;
    state.orderUuid = order.id;
    await repo.updateSession(session.id, { billingMethodId: method.id, subscriptionId: subscription.id, paymentOrderId: order.id });
    return charge(toss, order, billingKey, customerKey, card);
  }

  async function waitForSessionResult(sessionId: string, authKeyHash: string): Promise<CheckoutResult> {
    const deadline = Date.now() + confirmWaitMs;
    while (Date.now() < deadline) {
      await sleep(confirmPollMs);
      const session = await repo.getSession(sessionId);
      if (!session || session.authKeyHash !== authKeyHash) break;
      if (session.status !== "confirming" && session.result) return session.result;
    }
    return { outcome: "processing" };
  }

  return {
    async preview(user, gate) {
      const plan = await requirePlan();
      const toss = tossFactory(gate.config);
      await settleInflight(toss, user.id);
      const inflight = await repo.findInflightOrder(user.id);
      const [subscription, profile] = await Promise.all([repo.getInProgressSubscription(user.id), repo.getProfile(user.id)]);
      const now = clock();
      const period = computeFirstPeriod(now);

      let blocker: CheckoutBlocker | null = null;
      if (subscription?.provider === "apple") blocker = "other_provider";
      else if (subscription && subscription.status !== "incomplete") blocker = "already_subscribed";
      else if (!profile?.ageDeclaration) blocker = "age_declaration_required";
      else if (profile.ageDeclaration === "minor_under_19") {
        const approved = await guardianRepo.findApproved(user.id, { planId: plan.id, amount: plan.amount, interval: plan.interval });
        if (!approved) {
          const pending = await guardianRepo.findPending(user.id);
          blocker = pending && pending.tokenExpiresAt.getTime() > now.getTime() ? "guardian_pending" : "guardian_consent_required";
        }
      }

      let retry: CheckoutPreviewOpen["retry"] = null;
      if (subscription?.provider === "toss" && subscription.status === "incomplete" && subscription.billingMethodId) {
        const method = await repo.getBillingMethod(subscription.billingMethodId);
        if (method?.status === "active") {
          retry = {
            available: inflight === null,
            card: cardSummary(method),
            lastFailureMessage: await repo.getLastFailureMessage(subscription.id),
            consentRequired: !(await hasReusableConsent(user.id, gate, plan)),
          };
        }
      }

      return {
        available: true,
        blocker,
        ageDeclaration: profile?.ageDeclaration ?? null,
        plan: { id: plan.id, name: plan.name, amount: plan.amount, interval: plan.interval },
        todayAmount: plan.amount,
        nextBillingDate: formatKstDate(period.nextBillingDate),
        anchorDay: period.anchorDay,
        termsVersion: gate.settings.paidTermsVersion,
        refundPolicyVersion: gate.settings.refundPolicyVersion,
        refundNotice: gate.settings.refundNotice,
        refundPolicyUrl: gate.settings.refundPolicyUrl,
        freeAccessNotice: await freeAccessNotice(user),
        retry,
        otherProvider: subscription?.provider === "apple" ? "apple" : null,
      };
    },

    async start(user, gate, input, meta) {
      if (input.planId !== PLAN_ID) throw new AppError("validation_error", "요청 형식이 올바르지 않습니다.", 400);
      const plan = await requirePlan();
      const eligibility = await assertEligible(user.id, plan, true);
      const toss = tossFactory(gate.config);
      const settled = await settleInflight(toss, user.id);
      if (settled) {
        if (settled.outcome === "succeeded") throw new AppError("already_subscribed", "이미 Basic을 구독하고 있어요.", 409);
        if (settled.outcome === "processing") throw new AppError("conflict", INFLIGHT_MESSAGE, 409);
      }
      const now = clock();
      const profile = eligibility.profile;
      if (!profile?.ageDeclaration || !profile.ageDeclaredAt) {
        throw new AppError("age_declaration_required", "만 19세 이상인지 먼저 알려 주세요.", 409);
      }
      const consentId = await repo.insertConsent({
        userId: user.id,
        consentedAt: now,
        termsVersion: gate.settings.paidTermsVersion,
        refundPolicyVersion: gate.settings.refundPolicyVersion,
        shownAmount: plan.amount,
        shownInterval: plan.interval,
        shownNextBillingDate: input.shownNextBillingDate,
        ip: meta.ip,
        userAgent: meta.userAgent,
        ageDeclaration: profile.ageDeclaration,
        ageDeclaredAt: profile.ageDeclaredAt,
        guardianConsentId: eligibility.guardianConsentId,
      });
      const customerKey = await repo.ensureCustomerKey(user.id);
      const kind = eligibility.subscription?.status === "incomplete" ? "retry_new_card" : "initial";

      let created: Awaited<ReturnType<BillingCheckoutRepository["createSession"]>> = { conflict: true };
      for (let attempt = 0; attempt < 2 && "conflict" in created; attempt += 1) {
        await repo.expireStaleSessions(user.id, now);
        await repo.supersedeStartedSessions(user.id);
        created = await repo.createSession({ userId: user.id, consentId, kind, expiresAt: new Date(now.getTime() + SESSION_TTL_MS) });
      }
      if ("conflict" in created) throw new AppError("conflict", "결제를 진행하고 있어요. 잠시 후 다시 시도해 주세요.", 409);

      const checkoutId = created.session.id;
      const origin = gate.config.webOrigin;
      return {
        checkoutId,
        customerKey,
        clientKey: gate.config.clientKey,
        successUrl: `${origin}/billing/checkout/success?checkoutId=${encodeURIComponent(checkoutId)}`,
        failUrl: `${origin}/billing/checkout/fail?checkoutId=${encodeURIComponent(checkoutId)}`,
      };
    },

    async confirm(user, gate, input) {
      const session = await repo.getSession(input.checkoutId);
      if (!session || session.userId !== user.id) throw new AppError("checkout_session_invalid", SESSION_INVALID_MESSAGE, 409);
      const authKeyHash = sha256Hex(input.authKey);
      const toss = tossFactory(gate.config);

      // §1.3-4: 같은 authKey 재방문(새로고침·중복 복귀·웹 폴링) — 토스에 다시 청구하지 않는다.
      if (session.authKeyHash === authKeyHash) {
        if (TERMINAL_SESSION_STATUSES.has(session.status) && session.result) return session.result;
        if (session.status === "processing") return settleSessionOrder(toss, user.id, session.id);
        if (session.status === "confirming") {
          if (clock().getTime() - session.updatedAt.getTime() >= STALE_CONFIRMING_MS) {
            // 고착(처리하던 요청이 죽었거나 멈춤) → 검사를 다시 한 뒤 CAS로 하나만 인수한다.
            const ctx = await prepareConfirm(user.id, input.customerKey);
            const taken = await repo.takeOverStaleSession(session.id, user.id, authKeyHash, new Date(clock().getTime() - STALE_CONFIRMING_MS));
            if (taken) {
              console.warn(`[checkout] 멈춘 결제 세션을 이어서 처리합니다(session ${maskForLog(taken.id)})`);
              return runClaimed(toss, gate, user.id, taken, input.authKey, ctx);
            }
          }
          const waited = await waitForSessionResult(session.id, authKeyHash);
          if (waited.outcome !== "processing") return waited;
          // 이 세션의 주문이 응답 유실(unknown) 상태면 조회로 정리한다(막 만든 pending은 건드리지 않음, 재청구 없음).
          return settleSessionOrder(toss, user.id, session.id);
        }
      }
      if (session.status !== "started" || session.expiresAt.getTime() <= clock().getTime()) {
        throw new AppError("checkout_session_invalid", SESSION_INVALID_MESSAGE, 409);
      }

      const ctx = await prepareConfirm(user.id, input.customerKey);

      // §1.3-3 세션 CAS. 진 요청은 이긴 요청의 결과를 기다린다.
      const claimed = await repo.claimSession(session.id, user.id, authKeyHash, clock());
      if (!claimed) {
        const current = await repo.getSession(session.id);
        if (current?.authKeyHash === authKeyHash) {
          if (current.result && current.status !== "confirming") return current.result;
          return waitForSessionResult(session.id, authKeyHash);
        }
        throw new AppError("checkout_session_invalid", SESSION_INVALID_MESSAGE, 409);
      }
      return runClaimed(toss, gate, user.id, claimed, input.authKey, ctx);
    },

    async retry(user, gate, meta, agreed) {
      const plan = await requirePlan();
      const eligibility = await assertEligible(user.id, plan, true);
      const subscription = eligibility.subscription;
      if (subscription?.provider !== "toss" || subscription.status !== "incomplete" || !subscription.billingMethodId) {
        throw new AppError("conflict", "다시 결제할 구독이 없어요.", 409);
      }
      const method = await repo.getBillingMethod(subscription.billingMethodId);
      if (method?.status !== "active") throw new AppError("conflict", "등록된 카드가 없어요. 카드를 다시 등록해 주세요.", 409);
      const toss = tossFactory(gate.config);
      const settled = await settleInflight(toss, user.id);
      if (settled && settled.outcome !== "payment_failed") return settled;

      const profile = await repo.getProfile(user.id);
      if (!profile?.ageDeclaration || !profile.ageDeclaredAt || !profile.customerKey) {
        throw new AppError("conflict", "다시 결제할 수 없어요. 카드를 다시 등록해 주세요.", 409);
      }
      const now = clock();
      const period = computeFirstPeriod(now);
      if (!agreed && !(await hasReusableConsent(user.id, gate, plan))) {
        throw new AppError("validation_error", "결제 조건에 다시 동의해 주세요.", 400, { consentRequired: true });
      }
      if (agreed) {
        await repo.insertConsent({
          userId: user.id,
          consentedAt: now,
          termsVersion: gate.settings.paidTermsVersion,
          refundPolicyVersion: gate.settings.refundPolicyVersion,
          shownAmount: plan.amount,
          shownInterval: plan.interval,
          shownNextBillingDate: formatKstDate(period.nextBillingDate),
          ip: meta.ip,
          userAgent: meta.userAgent,
          ageDeclaration: profile.ageDeclaration,
          ageDeclaredAt: profile.ageDeclaredAt,
          guardianConsentId: eligibility.guardianConsentId,
        });
      }
      const billingKey = createSecretBox(gate.config.encryptionKey).open(method.billingKeyEncrypted, billingKeyAad(user.id));
      const createdOrder = await createOrderGuarded({
        orderId: generateOrderId("retry"),
        userId: user.id,
        subscriptionId: subscription.id,
        kind: "retry",
        periodStart: now,
        periodEnd: period.periodEnd,
        amount: plan.amount,
        orderName: orderNameFor(plan),
      });
      const card = cardSummary(method);
      if ("conflict" in createdOrder) {
        const inflight = await settleInflight(toss, user.id);
        if (inflight) return inflight;
        throw new AppError("conflict", INFLIGHT_MESSAGE, 409);
      }
      if ("alreadyActive" in createdOrder) return createdOrder.alreadyActive;
      return charge(toss, createdOrder.order, billingKey, profile.customerKey, card);
    },
  };
}
