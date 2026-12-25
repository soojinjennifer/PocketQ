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
import type { BillingOpsRepository } from "../../infrastructure/persistence/billingOpsRepository";
import type { TossClientFactory } from "../../infrastructure/payments/toss/resolveTossClient";
import {
  TossApiError,
  deleteBillingKeyWithRetry,
  isTossCredentialError,
  isTossRetryLater,
  type TossClient,
} from "../../infrastructure/payments/toss/tossClient";
import { AppError } from "../../shared/errors/AppError";
import type { AuthenticatedUser } from "../../shared/types/auth-user";
import type { OpenCheckoutGate } from "./billingContext";
import { NOOP_BILLING_CONSENT_RECORDER, paidSubscriptionConsentEvent, type BillingConsentRecorder } from "./billingConsentEvents";
import { billingDateForPeriodEnd as billingDateForPeriodEndLocal, computeFirstPeriod, formatKstDate } from "./billingPeriod";
import type { EntitlementService } from "./getEntitlement";
import { formatKstMonthDay } from "./kstTime";
import { maskCardNumber, maskForLog } from "./maskers";
import type { MinorPaymentPolicy } from "./minorPaymentPolicy";
import { billingAlert } from "./opsAlert";
import { createPaymentSettlement, INFLIGHT_NOT_FOUND_GRACE_MS, NOT_FOUND_FAILURE_MESSAGE, type SettleOutcome } from "./paymentSettlement";
import { nextPeriodEnd } from "./renewalRules";
import { createBillingKeyFingerprinter } from "./billingKeyFingerprint";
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
export { INFLIGHT_NOT_FOUND_GRACE_MS };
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

export interface CheckoutServiceDeps {
  repo: BillingCheckoutRepository;
  /** 3단계 운영 저장소(갱신 규칙 반영·past_due 재결제·지연 만료). */
  ops: BillingOpsRepository;
  /** preview·start·retry 전에 호출(지연 만료, G6). 실패해도 요청은 계속한다. */
  beforeUserAction?: (userId: string) => Promise<void>;
  guardianRepo: GuardianConsentRepository;
  entitlement: EntitlementService;
  tossFactory: TossClientFactory;
  clock: () => Date;
  sleep?: (ms: number) => Promise<void>;
  confirmWaitMs?: number;
  confirmPollMs?: number;
  /** 정책 2026-12 P1b: 결제 동의의 `consent_events` 기록(12/30부터). 생략하면 남기지 않는다. */
  consentEvents?: BillingConsentRecorder;
  /** 만 19세 미만 Basic 결제 열림 정책(약관 v1.2 제6조의8 제2항). 닫혀 있으면 미성년은 동의가 있어도 시작할 수 없다. */
  minorPayment: MinorPaymentPolicy;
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
  start(user: AuthenticatedUser, gate: OpenCheckoutGate, input: CheckoutStartInput): Promise<CheckoutStartResponse>;
  confirm(user: AuthenticatedUser, gate: OpenCheckoutGate, input: CheckoutConfirmInput): Promise<CheckoutResult>;
  /** agreed: 이번 요청에 정기결제·약관 동의 두 개를 함께 보냈는지. 없으면 24시간 안의 같은 조건 동의를 재사용한다(Q-O7). */
  retry(user: AuthenticatedUser, gate: OpenCheckoutGate, agreed: boolean): Promise<CheckoutResult>;
}

function cardSummary(method: BillingMethodRecord | null): BillingCardSummary {
  return { company: method?.cardCompany ?? null, numberMasked: method?.cardNumberMasked ?? null };
}

function orderNameFor(plan: PlanRecord): string {
  return `수풀잉 ${plan.name} 1개월`;
}

/** 정책 2026-12 §5: 체험 중에는 구독 신청(카드 등록·결제)을 받지 않는다. */
const FREE_ACCESS_ACTIVE_MESSAGE = "무료 체험이 끝난 뒤 구독할 수 있어요. 체험 기간에는 카드 등록이나 결제 없이 이용하세요.";
const SESSION_INVALID_MESSAGE = "결제 정보를 찾지 못했어요. 구독 신청을 처음부터 다시 진행해 주세요.";
const INFLIGHT_MESSAGE = "이전 결제를 확인하고 있어요. 잠시 후 다시 시도해 주세요.";
/** 같은 authKey 재발급이 거절됐을 때(G5-②): authKey는 일회용이라 카드 등록창을 다시 열어야 한다. */
const REISSUE_FAILED_MESSAGE = "카드 등록이 완료되지 않았어요. 카드를 다시 등록해 주세요.";

export function createCheckoutService(deps: CheckoutServiceDeps): CheckoutService {
  const { repo, guardianRepo, entitlement, tossFactory, clock, ops, minorPayment } = deps;
  const settlement = createPaymentSettlement({ repo, ops, clock });
  const consentEvents = deps.consentEvents ?? NOOP_BILLING_CONSENT_RECORDER;

  /** 결제 동의 1건을 `consent_events`에도 남긴다(실패해도 결제는 진행 — `billingConsentEvents` 참고). */
  async function recordPaidConsent(userId: string, subscriptionConsentId: string, plan: PlanRecord, step: string): Promise<void> {
    await consentEvents.record(
      paidSubscriptionConsentEvent({ userId, subscriptionConsentId, shownAmount: plan.amount, interval: plan.interval, provider: "toss" }),
      { userId, step },
    );
  }

  async function lazyExpire(userId: string): Promise<void> {
    if (!deps.beforeUserAction) return;
    try {
      await deps.beforeUserAction(userId);
    } catch (error) {
      console.error("[checkout] 지연 만료 처리 실패 — 요청은 계속합니다", error instanceof Error ? error.message : "unknown");
    }
  }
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

  // ── 결제 결과 반영(공통 paymentSettlement → 화면 결과·세션) ──────────────

  /** 정산 결과를 화면 결과로 바꾸고 주문에 연결된 세션을 맞춘다(2단계 settleSuccess/settleFailure의 세션 처리). */
  async function toCheckoutResult(order: PaymentOrderRecord, outcome: SettleOutcome, card: BillingCardSummary): Promise<CheckoutResult> {
    switch (outcome.type) {
      case "paid": {
        let result: CheckoutResult | null = null;
        if (outcome.firstPeriod && !outcome.duplicate) {
          result = {
            outcome: "succeeded",
            subscription: {
              currentPeriodEnd: outcome.firstPeriod.periodEnd.toISOString(),
              nextBillingDate: formatKstDate(outcome.firstPeriod.nextBillingDate),
            },
            card,
          };
        } else {
          result = await settlement.resultForPaidOrder(order);
        }
        if (!result) return markProcessing(order, card);
        await repo.updateSessionsForOrder(order.id, { status: "succeeded", result });
        return result;
      }
      case "paid_unapplied": {
        console.error(`[checkout] 토스는 승인(DONE)인데 주문 상태가 ${outcome.orderStatus ?? "없음"}입니다(order ${order.orderId}) — 운영 확인 필요`);
        billingAlert("paid_unapplied", { orderId: order.orderId, code: outcome.orderStatus });
        return markProcessing(order, card);
      }
      case "already_paid": {
        const session = await settlement.resultForPaidOrder(order);
        if (session) return session;
        return markProcessing(order, card);
      }
      case "failed": {
        const result: CheckoutResult = { outcome: "payment_failed", failure: outcome.failure, card };
        await repo.updateSessionsForOrder(order.id, { status: "payment_failed", result });
        if (outcome.credential) throw new AppError("billing_provider_error", "결제 서비스에 일시적인 문제가 있어요. 잠시 후 다시 시도해 주세요.", 502);
        return result;
      }
      case "unresolved":
        return markProcessing(order, card);
    }
  }

  async function markProcessing(order: PaymentOrderRecord, card: BillingCardSummary): Promise<CheckoutResult> {
    const result: CheckoutResult = { outcome: "processing", card };
    await repo.updateSessionsForOrder(order.id, { status: "processing", result });
    return result;
  }

  /** 응답을 못 받은(또는 아직 정리 안 된) 주문을 토스에 조회해 정리한다. 조회 전 재청구는 하지 않는다. */
  async function resolveByLookup(toss: TossClient, order: PaymentOrderRecord, attemptId: string | null, card: BillingCardSummary): Promise<CheckoutResult> {
    return toCheckoutResult(order, await settlement.lookup(toss, order, attemptId), card);
  }

  /** 빌링 결제 1회. Idempotency-Key = orderId. */
  async function charge(
    toss: TossClient,
    order: PaymentOrderRecord,
    billingKey: string,
    customerKey: string,
    card: BillingCardSummary,
  ): Promise<CheckoutResult> {
    return toCheckoutResult(order, await settlement.charge(toss, order, billingKey, customerKey), card);
  }

  async function findResultForOrder(order: Pick<PaymentOrderRecord, "userId">): Promise<CheckoutResult | null> {
    return settlement.resultForPaidOrder(order);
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
      // 약관 v1.2 제6조의8 제2항: 보호자 본인확인 절차 전에는 동의 조회보다 먼저 막는다(승인 동의가 있어도 403).
      minorPayment.assertMinorPaymentOpen(profile.ageDeclaration);
      // 2026-12-24 D5: 새 결제는 보호자 본인확인을 거친 승인 동의만 인정한다(본인확인 전 예전 동의 불가). 정기 갱신은 SQL RPC 기준 그대로.
      const approved = await guardianRepo.findApproved(userId, {
        planId: plan.id,
        amount: plan.amount,
        interval: plan.interval,
        requireIdentity: minorPayment.requiresGuardianIdentity(),
      });
      if (!approved) throw new AppError("guardian_consent_required", "보호자 동의가 필요해요.", 403);
      guardianConsentId = approved.id;
    }
    return { subscription, profile, guardianConsentId };
  }

  /**
   * 무료 체험·무료 운영 기간이 남아 있으면 그 끝(정책 2026-12 §5 "체험 중 구독"): 체험을 유지하도록 안내하고 카드 등록·첫 결제를 하지 않는다
   * (이전의 "체험 포기 후 즉시 결제"를 폐기). 판정 조회 실패는 null(막지 않음 — 기존 소멸 고지와 같은 흡수).
   */
  async function activeFreeAccessEnd(user: AuthenticatedUser): Promise<Date | null> {
    try {
      const { decision, now } = await entitlement.getEntitlement(user);
      const end = decision.freeAccessEnd;
      const active = (decision.state === "open_promo" || decision.state === "trial") && end !== null && end.getTime() > now.getTime();
      return active ? end : null;
    } catch (error) {
      console.error("[checkout] 무료 이용 기간 조회 실패 — 체험 중 구독 차단을 건너뜁니다", error instanceof Error ? error.message : "unknown");
      return null;
    }
  }

  async function assertNoActiveFreeAccess(user: AuthenticatedUser): Promise<void> {
    const end = await activeFreeAccessEnd(user);
    if (end) {
      throw new AppError("free_access_active", FREE_ACCESS_ACTIVE_MESSAGE, 409, { freeAccessEndAt: end.toISOString() });
    }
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

  /**
   * 세션에 연결된 주문이 이미 끝났으면(paid·duplicate·failed) 그 결과로 세션을 고친다(G4 ②: 세션 processing 고착).
   * 고쳤으면 결과를, 주문이 진행 중이거나 없으면 null을 돌려준다.
   */
  async function repairSessionFromOrder(session: CheckoutSessionRecord): Promise<CheckoutResult | null> {
    if (!session.paymentOrderId) return null;
    const order = await repo.getOrder(session.paymentOrderId);
    if (!order) return null;
    const card = cardSummary(session.billingMethodId ? await repo.getBillingMethod(session.billingMethodId) : null);
    if (order.status === "paid" || order.status === "duplicate") {
      const result = await findResultForOrder(order);
      if (!result) return null;
      await repo.updateSession(session.id, { status: "succeeded", result });
      return result;
    }
    if (order.status === "failed") {
      const result: CheckoutResult = { outcome: "payment_failed", failure: { code: "PAYMENT_FAILED", message: NOT_FOUND_FAILURE_MESSAGE }, card };
      await repo.updateSession(session.id, { status: "payment_failed", result });
      return result;
    }
    return null;
  }

  /** processing·confirming 세션을 다시 확인할 때: 진행 중 주문을 조회로 정리하고 세션 결과를 돌려준다. */
  async function settleSessionOrder(toss: TossClient, userId: string, sessionId: string): Promise<CheckoutResult> {
    const current = await repo.getSession(sessionId);
    if (current) {
      const repaired = await repairSessionFromOrder(current);
      if (repaired) return repaired;
    }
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
    reissue: boolean,
  ): Promise<CheckoutResult> {
    const state: { orderUuid: string | null } = { orderUuid: session.paymentOrderId };
    try {
      return await processClaimed(toss, gate, userId, session, authKey, ctx, state, reissue);
    } catch (error) {
      // AppError(이미 구독·토스 키 오류 등)는 세션 상태를 이미 정리한 뒤 던진 것이다 — 덮어쓰지 않는다.
      if (error instanceof AppError) throw error;
      try {
        if (state.orderUuid) {
          // G4 ①: RPC가 성공해 주문이 이미 끝났는데(paid·failed) 그 뒤 세션 갱신만 실패했으면 processing으로 덮지 않고 결과로 고친다.
          // 세션-주문 연결(paymentOrderId)도 함께 쓴다 — 연결 갱신이 실패했던 경우(QA LOW ②)에도 다음 확인이 주문을 찾는다.
          const order = await repo.getOrder(state.orderUuid);
          const repaired = order ? await repairSessionFromOrder({ ...session, paymentOrderId: state.orderUuid }) : null;
          if (repaired) {
            await repo.updateSession(session.id, { paymentOrderId: state.orderUuid });
          } else {
            await repo.markOrderUnknown(state.orderUuid, null);
            await repo.updateSession(session.id, { status: "processing", result: { outcome: "processing" }, paymentOrderId: state.orderUuid });
          }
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

  async function deleteOrphanBillingKey(toss: TossClient, billingKey: string, userId: string): Promise<void> {
    // 404 NOT_FOUND_BILLING은 이미 지워진 것(성공), 그 밖의 실패는 1초 뒤 1회 재시도 후 알림(3-2a T5-b/c).
    const deleted = await deleteBillingKeyWithRetry(toss, billingKey, sleep);
    if (deleted.ok) {
      console.warn(`[checkout] 저장하지 못한 빌링키를 토스에서 삭제했습니다${deleted.notFound ? "(이미 없음)" : ""}(user ${maskForLog(userId)})`);
    } else {
      billingAlert("orphan_billing_key", { userId, code: deleted.code });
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
    reissue: boolean,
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
        // 409·429(처리 중·과다 요청)는 카드 문제가 아니다 → 아래 PROVIDER_ERROR(502, 잠시 후 재시도)로 보낸다(3-2a T3-f).
        if (error instanceof TossApiError && error.status >= 400 && error.status < 500 && !isTossCredentialError(error) && !isTossRetryLater(error)) {
          // G5 ②: authKey는 일회용이다. 같은 authKey로 다시 발급하다 거절되면 카드 등록창부터 다시 하도록 안내한다.
          const result: CheckoutResult = { outcome: "auth_failed", failure: { code: error.code, message: reissue ? REISSUE_FAILED_MESSAGE : error.message } };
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
      try {
        method = await repo.insertBillingMethod({
          userId,
          billingKeyEncrypted: box.seal(issued.billingKey, billingKeyAad(userId)),
          cardCompany: issued.cardCompany,
          cardNumberMasked: maskCardNumber(issued.cardNumber ?? issued.card?.number ?? null),
          cardType: issued.card?.cardType ?? null,
          // 3-2 §2: BILLING_DELETED 웹훅으로 이 카드를 찾을 지문.
          billingKeyFingerprint: createBillingKeyFingerprinter(gate.config.encryptionKey)(issued.billingKey),
        });
      } catch (error) {
        // G5 ③: 발급한 빌링키를 저장하지 못했다 — 같은 authKey로는 다시 발급할 수 없으므로 고아 빌링키를 한 번 지운다.
        await deleteOrphanBillingKey(toss, issued.billingKey, userId);
        throw error;
      }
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

  /**
   * past_due 재결제(계획 §2.4 retry 확장, L1 §5.1 "기간이 끝나기 전에 성공하면 원래 기간에 이어서, 기준일 유지").
   * 주문: kind retry, 기간 [current_period_end, 다음 period_end), orderId 무작위(pq_r_ — 실패한 갱신 주문과 겹치지 않게).
   * 같은 기간의 실패한 갱신 주문은 G2 부분 고유 인덱스가 막지 않는다. 저장된 카드로 청구한다(카드를 바꾸려면 카드 변경 먼저).
   */
  async function retryPastDue(user: AuthenticatedUser, gate: OpenCheckoutGate, agreed: boolean, plan: PlanRecord): Promise<CheckoutResult> {
    const toss = tossFactory(gate.config);
    const settled = await settleInflight(toss, user.id);
    if (settled && settled.outcome !== "payment_failed") return settled;

    const subscription = await ops.getLatestSubscription(user.id);
    if (subscription?.provider !== "toss" || subscription.status !== "past_due" || !subscription.currentPeriodEnd || !subscription.billingAnchorDay) {
      throw new AppError("conflict", "다시 결제할 구독이 없어요.", 409);
    }
    const now = clock();
    if (now.getTime() >= subscription.currentPeriodEnd.getTime()) {
      throw new AppError("period_ended", "이용 기간이 끝났어요. 구독을 새로 신청해 주세요.", 409);
    }
    const profile = await repo.getProfile(user.id);
    if (!profile?.ageDeclaration || !profile.ageDeclaredAt || !profile.customerKey) {
      throw new AppError("conflict", "다시 결제할 수 없어요. 카드를 다시 등록해 주세요.", 409);
    }
    let guardianConsentId: string | null = null;
    if (profile.ageDeclaration === "minor_under_19") {
      // 약관 v1.2 제6조의8 제2항: past_due 재결제도 새 결제라 본인확인 절차 전에는 막는다(동의 조회보다 먼저).
      minorPayment.assertMinorPaymentOpen(profile.ageDeclaration);
      // past_due 재결제도 새 결제로 본다(위와 같다, D5).
      const approved = await guardianRepo.findApproved(user.id, {
        planId: plan.id,
        amount: plan.amount,
        interval: plan.interval,
        requireIdentity: minorPayment.requiresGuardianIdentity(),
      });
      if (!approved) throw new AppError("guardian_consent_required", "보호자 동의가 필요해요.", 403);
      guardianConsentId = approved.id;
    }
    const method = subscription.billingMethodId ? await repo.getBillingMethod(subscription.billingMethodId) : null;
    if (method?.status !== "active") throw new AppError("conflict", "등록된 카드가 없어요. 카드를 먼저 변경해 주세요.", 409);

    const periodStart = subscription.currentPeriodEnd;
    const periodEnd = nextPeriodEnd(periodStart, subscription.billingAnchorDay);
    if (!agreed && !(await hasReusableConsent(user.id, gate, plan))) {
      throw new AppError("validation_error", "결제 조건에 다시 동의해 주세요.", 400, { consentRequired: true });
    }
    if (agreed) {
      const consentId = await repo.insertConsent({
        userId: user.id,
        consentedAt: now,
        termsVersion: gate.settings.paidTermsVersion,
        refundPolicyVersion: gate.settings.refundPolicyVersion,
        shownAmount: plan.amount,
        shownInterval: plan.interval,
        shownNextBillingDate: formatKstDate(billingDateForPeriodEndLocal(periodEnd)),
        ageDeclaration: profile.ageDeclaration,
        ageDeclaredAt: profile.ageDeclaredAt,
        guardianConsentId,
      });
      await recordPaidConsent(user.id, consentId, plan, "retry_past_due");
    }
    const billingKey = createSecretBox(gate.config.encryptionKey).open(method.billingKeyEncrypted, billingKeyAad(user.id));
    const card = cardSummary(method);
    const created = await repo.createOrder({
      orderId: generateOrderId("retry"),
      userId: user.id,
      subscriptionId: subscription.id,
      kind: "retry",
      periodStart,
      periodEnd,
      amount: plan.amount,
      orderName: orderNameFor(plan),
    });
    if ("conflict" in created) {
      const inflight = await settleInflight(toss, user.id);
      if (inflight) return inflight;
      // 같은 기간에 이미 효력 있는 주문(paid)이 있다 → 이미 결제됐다.
      const paid = await settlement.resultForPaidOrder({ userId: user.id });
      if (paid) return paid;
      throw new AppError("conflict", INFLIGHT_MESSAGE, 409);
    }
    // 주문을 만든 뒤 구독이 그대로 past_due·같은 기간인지 다시 본다(그사이 해지·갱신 반영이 있었으면 청구하지 않는다).
    const recheck = await ops.getSubscription(subscription.id);
    if (recheck?.status !== "past_due" || recheck.currentPeriodEnd?.getTime() !== periodStart.getTime()) {
      await repo.markPaymentFailed({ orderUuid: created.order.id, attemptId: null, errorCode: "SUBSCRIPTION_CHANGED", errorMessage: "구독 상태가 바뀌었어요.", rawResponse: null });
      throw new AppError("conflict", "구독 상태가 바뀌었어요. 화면을 새로 고쳐 주세요.", 409);
    }
    return charge(toss, created.order, billingKey, profile.customerKey, card);
  }

  return {
    async preview(user, gate) {
      await lazyExpire(user.id);
      const plan = await requirePlan();
      const toss = tossFactory(gate.config);
      await settleInflight(toss, user.id);
      const inflight = await repo.findInflightOrder(user.id);
      const [subscription, profile] = await Promise.all([repo.getInProgressSubscription(user.id), repo.getProfile(user.id)]);
      const now = clock();
      const period = computeFirstPeriod(now);

      async function guardianBlocker(): Promise<CheckoutBlocker | null> {
        // 약관 v1.2 제6조의8 제2항: 보호자 본인확인 절차 전에는 승인 동의가 있어도 결제를 시작할 수 없다(동의 조회보다 먼저).
        if (!minorPayment.isMinorPaymentOpen()) return "guardian_verification_unavailable";
        const approved = await guardianRepo.findApproved(user.id, {
          planId: plan.id,
          amount: plan.amount,
          interval: plan.interval,
          requireIdentity: minorPayment.requiresGuardianIdentity(),
        });
        if (approved) return null;
        const pending = await guardianRepo.findPending(user.id);
        return pending && pending.tokenExpiresAt.getTime() > now.getTime() ? "guardian_pending" : "guardian_consent_required";
      }

      async function appleGuardianBlocker(): Promise<CheckoutBlocker | null> {
        if (minorPayment.isMinorPaymentOpen()) return guardianBlocker();
        const approved = await guardianRepo.findApproved(user.id, { planId: plan.id, amount: plan.amount, interval: plan.interval });
        return approved ? null : "guardian_verification_unavailable";
      }

      let blocker: CheckoutBlocker | null = null;
      if (subscription?.provider === "apple") {
        // 3A DA7-5: 미성년 Apple 구독자가 승인된 보호자 동의가 없으면 보호자 단계가 other_provider보다 먼저다(L1 :503).
        // 정책이 닫혀 있으면 승인 동의가 없는 경우에만 guardian_verification_unavailable(이미 동의받은 Apple 구독자는 other_provider 그대로).
        blocker = (profile?.ageDeclaration === "minor_under_19" ? await appleGuardianBlocker() : null) ?? "other_provider";
      } else if (subscription && subscription.status !== "incomplete") blocker = "already_subscribed";
      else if (await activeFreeAccessEnd(user)) blocker = "free_access_active";
      else if (!profile?.ageDeclaration) blocker = "age_declaration_required";
      else if (profile.ageDeclaration === "minor_under_19") blocker = await guardianBlocker();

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
        otherProvider: subscription?.provider === "apple" ? { provider: "apple", status: subscription.status } : null,
      };
    },

    async start(user, gate, input) {
      if (input.planId !== PLAN_ID) throw new AppError("validation_error", "요청 형식이 올바르지 않습니다.", 400);
      await lazyExpire(user.id);
      const plan = await requirePlan();
      const eligibility = await assertEligible(user.id, plan, true);
      await assertNoActiveFreeAccess(user);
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
        ageDeclaration: profile.ageDeclaration,
        ageDeclaredAt: profile.ageDeclaredAt,
        guardianConsentId: eligibility.guardianConsentId,
      });
      await recordPaidConsent(user.id, consentId, plan, "checkout_start");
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
              return runClaimed(toss, gate, user.id, taken, input.authKey, ctx, true);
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
      return runClaimed(toss, gate, user.id, claimed, input.authKey, ctx, session.authKeyHash === authKeyHash);
    },

    async retry(user, gate, agreed) {
      await lazyExpire(user.id);
      const plan = await requirePlan();
      const current = await repo.getInProgressSubscription(user.id);
      if (current?.provider === "toss" && current.status === "past_due") return retryPastDue(user, gate, agreed, plan);
      const eligibility = await assertEligible(user.id, plan, true);
      const subscription = eligibility.subscription;
      if (subscription?.provider !== "toss" || subscription.status !== "incomplete" || !subscription.billingMethodId) {
        throw new AppError("conflict", "다시 결제할 구독이 없어요.", 409);
      }
      await assertNoActiveFreeAccess(user);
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
        const consentId = await repo.insertConsent({
          userId: user.id,
          consentedAt: now,
          termsVersion: gate.settings.paidTermsVersion,
          refundPolicyVersion: gate.settings.refundPolicyVersion,
          shownAmount: plan.amount,
          shownInterval: plan.interval,
          shownNextBillingDate: formatKstDate(period.nextBillingDate),
          ageDeclaration: profile.ageDeclaration,
          ageDeclaredAt: profile.ageDeclaredAt,
          guardianConsentId: eligibility.guardianConsentId,
        });
        await recordPaidConsent(user.id, consentId, plan, "retry_incomplete");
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
