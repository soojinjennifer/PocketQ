/**
 * 테스트 전용 메모리 결제 저장소. **실제 Supabase에 연결하지 않는다.**
 * `20261124000000_billing_phase1_schema.sql` + `20261201000000_billing_phase2_schema.sql`의 제약과 RPC 의미를 흉내 낸다:
 * - subscriptions_one_open_per_user, payment_orders_one_inflight_per_user(F3), payment_orders (subscription_id, period_start) unique,
 *   billing_checkout_sessions_one_open_per_user, auth_key_hash unique, guardian_consents_one_pending_per_user → 23505
 * - billing_apply_initial_payment / billing_mark_payment_failed / billing_guardian_decide / billing_guardian_revoke
 * 1단계 판정용 `BillingRepository`도 같은 데이터로 제공한다(status·canUseAi 확인용).
 * 3단계(`20261208000000_billing_phase3_schema.sql`): G2 부분 고유 인덱스(failed·duplicate 제외), payment_refunds_one_open_per_order,
 * RPC 13개(claim·갱신 반영·복구·해지·해지 취소·만료·카드 교체·환불·lease)를 `opsRepo`로 흉내 낸다. RPC 본문은 await 없이 한 번에 실행해
 * 행 잠금(트랜잭션) 의미를 지킨다. `inject(메서드, k)`로 저장소 메서드 k번째 호출 1회 예외를 주입한다(R4·§7.2 ⑨).
 * 모든 메서드는 한 번 이상 await를 거쳐 실제 비동기 경합(동시 요청)을 흉내 낸다.
 * 3-2(`20270105000000_billing_phase3_2.sql`): toss_webhook_events(dedupe_key unique), billing_methods.billing_key_fingerprint(부분 unique),
 * payment_refunds 재전송 컬럼, billing_reconcile_reports, subscriptions.overdue_alerted_for와 RPC 9개를 같은 의미로 흉내 낸다.
 */
import type { AgeDeclaration, SubscriptionStatus } from "shared-types";
import type { BillingSettings } from "../modules/billing/billingSettings";
import { isRevokePastPeriod, REVOKE_DOWNGRADED_CODE } from "../modules/billing/refundRules";
import { computeCycleRefund } from "../modules/billing/basicRefundRules";
import { kstParts } from "../modules/billing/kstTime";
import type { BasicRefundRepository, TerminateResult } from "../infrastructure/persistence/basicRefundRepository";
import type { CheckoutSettings } from "../modules/billing/checkoutAvailability";
import type { BillingRepository } from "../infrastructure/persistence/billingRepository";
import type {
  BillingCheckoutRepository,
  BillingMethodRecord,
  CheckoutSessionRecord,
  PaymentOrderRecord,
  PlanRecord,
  SubscriptionRecord,
} from "../infrastructure/persistence/billingCheckoutRepository";
import type {
  BillingOpsRepository,
  CancelSource,
  ManagedSubscription,
  OpsSettings,
  OrderDetail,
  RefundEntitlementAction,
  RefundStatus,
  ReconcileReportRow,
  RenewalPrediction,
  TossWebhookStatus,
} from "../infrastructure/persistence/billingOpsRepository";
import { TOSS_WEBHOOK_MAX_ATTEMPTS } from "../infrastructure/persistence/billingOpsRepository";
import type {
  GuardianConsentRecord,
  GuardianConsentRepository,
  StudentInfo,
} from "../infrastructure/persistence/guardianConsentRepository";
import type {
  AppleBillingRepository,
  AppleBoundVia,
  AppleEntitlementNote,
  AppleTransactionInput,
  ApplySnapshotResult,
  StoredNotification,
} from "../infrastructure/persistence/appleBillingRepository";
import type { AppleEnvironment } from "../infrastructure/payments/apple/applePorts";

interface ProfileRow {
  id: string;
  trialEndsAt: Date | null;
  ageDeclaration: AgeDeclaration | null;
  ageDeclaredAt: Date | null;
  customerKey: string | null;
}

interface SubscriptionRow extends SubscriptionRecord {
  billingAnchorDay: number | null;
  currentPeriodStart: Date | null;
  nextBillingAt: Date | null;
  cancelRequestedAt: Date | null;
  cancelSource: CancelSource | null;
  lastRenewalFailedAt: Date | null;
  refundedAt: Date | null;
  createdAt: Date;
  updatedAt?: Date;
  /** 3-2 renewal_overdue를 보낸 결제일(KST). */
  overdueAlertedFor?: string | null;
  // 3A Apple 컬럼(토스 행은 비어 있다)
  appleOriginalTransactionId?: string | null;
  appleProductId?: string | null;
  appleEnvironment?: AppleEnvironment | null;
  appleAutoRenew?: boolean | null;
  appleSyncedSignedAt?: Date | null;
  appleStatusCode?: number | null;
  appleGraceExpiresAt?: Date | null;
  appleLastTransactionId?: string | null;
  attention?: string | null;
}

interface AppleBindingRow {
  originalTransactionId: string;
  userId: string | null;
  appAccountToken: string | null;
  environment: AppleEnvironment;
  boundVia: AppleBoundVia;
  boundAt: Date;
}

interface AppleTransactionRow extends AppleTransactionInput {
  id: string;
  userId: string | null;
  subscriptionId: string | null;
  environment: AppleEnvironment;
  entitlementNote: AppleEntitlementNote | null;
  createdAt: Date;
  updatedAt: Date;
}

interface AppleNotificationRow extends StoredNotification {
  signedDate: Date;
  receivedAt: Date;
  processedAt: Date | null;
  lastError: string | null;
  nextAttemptAt: Date | null;
  lockedUntil: Date | null;
  outcome: string | null;
}

interface OrderRow extends OrderDetail {
  lastCheckedAt: Date | null;
  recheckUntil: Date | null;
  lastFullCheckAt?: Date | null;
  /** 20270203000000: 회차 첫 유료 이용 시각. */
  firstPaidUseAt?: Date | null;
}

/** 20270203000000 basic_terminations. */
interface TerminationRow {
  id: string;
  userId: string;
  subscriptionId: string;
  idempotencyKey: string;
  requestedAt: Date;
  totalAmount: number;
  basis: "full_unused" | "prorated";
  remainingSeconds: number;
  cycleEnd: Date | null;
}

interface MethodRow extends BillingMethodRecord {
  billingKeyFingerprint?: string | null;
  deletedAt?: Date | null;
  createdAt?: Date;
}

interface WebhookRow {
  id: string;
  dedupeKey: string;
  eventId: string | null;
  eventType: string | null;
  eventCreatedAt: Date | null;
  fingerprint: string | null;
  status: TossWebhookStatus;
  outcome: string | null;
  attempts: number;
  retriedCount: number | null;
  lastError: string | null;
  nextAttemptAt: Date | null;
  payload: Record<string, unknown>;
  receivedAt: Date;
  processedAt: Date | null;
}

interface RefundRow {
  id: string;
  paymentOrderId: string;
  amount: number;
  reason: string;
  requestedBy: string;
  entitlementAction: RefundEntitlementAction;
  idempotencyKey: string;
  status: RefundStatus;
  transactionKey: string | null;
  errorCode: string | null;
  createdAt: Date;
  resendCount?: number;
  nextCheckAt?: Date | null;
  lastTossCode?: string | null;
  lastTossStatus?: number | null;
  sameErrorCount?: number;
  terminationId?: string | null;
}

interface LeaseRow {
  name: string;
  holder: string | null;
  lockedUntil: Date | null;
  lastStartedAt?: Date | null;
  lastFinishedAt: Date | null;
  lastResult: Record<string, unknown> | null;
}

interface AttemptRow {
  id: string;
  paymentOrderId: string;
  idempotencyKey: string;
  status: "requested" | "done" | "failed" | "unknown";
  paymentKey: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  rawResponse: unknown;
  requestedAt: Date;
}

interface ConsentRow {
  id: string;
  consentedAt: Date;
  userId: string;
  termsVersion: string;
  refundPolicyVersion: string;
  shownAmount: number;
  shownInterval: string;
  shownNextBillingDate: string | null;
  ip: string | null;
  userAgent: string | null;
  ageDeclaration: AgeDeclaration;
  guardianConsentId: string | null;
  provider?: "toss" | "apple";
  shownDisplayPrice?: string | null;
  appleProductId?: string | null;
}

/** 충전 주문 저장소가 보호자 동의를 확인·사용하는 통로(SQL에서는 같은 DB). */
export interface CreditGuardianHooks {
  usable(
    consentId: string,
    order: { userId: string | null; packId: string; amount: number; paidCredits: number; bonusCredits: number; pricingVersion: string },
  ): boolean;
  consume(consentId: string, orderUuid: string): void;
  release(consentId: string, orderUuid: string): void;
}

interface GuardianRow extends GuardianConsentRecord {
  revokeTokenHash: string | null;
  decidedIp: string | null;
}

const IDENTITY_CLEARED = {
  identityVerificationId: null,
  identityVerificationIssuedAt: null,
  identityVerifiedAt: null,
  identityVerificationMethod: null,
} as const;

class UniqueViolation extends Error {
  readonly code = "23505";
}

const OPEN_SUB: readonly SubscriptionStatus[] = ["incomplete", "active", "cancel_scheduled", "past_due"];
const DAY_MS = 24 * 60 * 60 * 1000;
const RECHECK_CODES = new Set(["NOT_FOUND_PAYMENT", "ALREADY_SUBSCRIBED"]);
const PAID_LIKE = new Set(["paid", "partial_canceled", "canceled"]);

function newOrderRow(base: PaymentOrderRecord): OrderRow {
  return {
    ...base,
    paymentKey: null,
    receiptUrl: null,
    approvedAmount: null,
    canceledAmount: 0,
    paidAt: null,
    attention: null,
    lastCheckedAt: null,
    recheckUntil: null,
  };
}

function managed(row: SubscriptionRow): ManagedSubscription {
  return {
    id: row.id,
    userId: row.userId,
    planId: row.planId,
    provider: row.provider,
    status: row.status,
    billingMethodId: row.billingMethodId,
    billingAnchorDay: row.billingAnchorDay,
    currentPeriodStart: row.currentPeriodStart,
    currentPeriodEnd: row.currentPeriodEnd,
    nextBillingAt: row.nextBillingAt,
    cancelRequestedAt: row.cancelRequestedAt,
    cancelSource: row.cancelSource,
    lastRenewalFailedAt: row.lastRenewalFailedAt,
    createdAt: row.createdAt,
    appleAutoRenew: row.appleAutoRenew ?? null,
    appleEnvironment: row.appleEnvironment ?? null,
  };
}
const ENTITLING: readonly SubscriptionStatus[] = ["active", "cancel_scheduled", "past_due"];

function tick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

export interface InMemoryBillingOptions {
  clock: () => Date;
  settings: BillingSettings;
  checkoutSettings: CheckoutSettings | null;
  plan?: PlanRecord;
}

let idSeq = 0;
function nextId(prefix: string): string {
  idSeq += 1;
  const hex = idSeq.toString(16).padStart(12, "0");
  // uuid 형식(16진수)을 지킨다 — 갱신 orderId(renewalOrderId)·결제내역 커서가 uuid hex를 요구한다.
  const tag = [...prefix].map((c) => c.charCodeAt(0).toString(16)).join("").padEnd(8, "0").slice(0, 8);
  return `${tag}-0000-4000-8000-${hex}`;
}

export function createInMemoryBillingStore(options: InMemoryBillingOptions) {
  const { clock } = options;
  const plans: PlanRecord[] = [options.plan ?? { id: "basic_monthly", name: "Basic", currency: "KRW", amount: 27000, interval: "month", isActive: true }];
  const profiles = new Map<string, ProfileRow>();
  const students = new Map<string, StudentInfo>();
  const subscriptions: SubscriptionRow[] = [];
  const methods: MethodRow[] = [];
  const webhooks: WebhookRow[] = [];
  const reports = new Map<string, ReconcileReportRow>();
  const orders: OrderRow[] = [];
  const refunds: RefundRow[] = [];
  const leases = new Map<string, LeaseRow>();
  let opsSettings: OpsSettings | null = { renewalsEnabled: true, renewalDryRun: false };
  const attempts: AttemptRow[] = [];
  const consents: ConsentRow[] = [];
  const sessions: CheckoutSessionRecord[] = [];
  const guardians: GuardianRow[] = [];
  /** `deleteUser`로 지운 회원(가짜 auth.users 삭제). 보호자 동의는 행을 남기고 공개 링크에서만 없는 것으로 본다. */
  const deletedUsers = new Set<string>();
  let checkoutSettings = options.checkoutSettings;
  /** 다음 1회 호출을 실패시키는 장애 주입(테스트용). */
  const failNext = { createIncompleteSubscription: false, applyInitialPayment: false, updateSession: false };
  let settingsReads = 0;

  function openSubOf(userId: string): SubscriptionRow | undefined {
    return subscriptions.find((s) => s.userId === userId && OPEN_SUB.includes(s.status));
  }

  /** G2 부분 고유 인덱스: 같은 (구독, 기간 시작)의 효력 있는 주문(failed·duplicate 제외). */
  function effectiveForPeriod(subscriptionId: string, periodStart: Date, exceptId?: string): OrderRow | undefined {
    return orders.find(
      (o) => o.subscriptionId === subscriptionId && o.periodStart.getTime() === periodStart.getTime() && o.status !== "failed" && o.status !== "duplicate" && o.id !== exceptId,
    );
  }

  function guardianApproved(userId: string, planId: string, amount: number): boolean {
    const plan = plans.find((p) => p.id === planId);
    return guardians.some((g) => g.userId === userId && g.status === "approved" && g.shownPlanId === planId && g.shownAmount === amount && g.shownInterval === plan?.interval);
  }

  function updateAttempt(orderId: string, attemptId: string | null, patch: Partial<AttemptRow>): void {
    const attempt = attempts.find((a) => a.id === attemptId && a.paymentOrderId === orderId);
    if (attempt) Object.assign(attempt, clone(patch));
  }

  function markDuplicate(order: OrderRow, input: { paymentKey: string | null; approvedAt: Date; receiptUrl: string | null; amount: number | null }): void {
    order.status = "duplicate";
    order.paidAt = input.approvedAt;
    order.paymentKey = input.paymentKey ?? order.paymentKey;
    order.receiptUrl = input.receiptUrl ?? order.receiptUrl;
    order.approvedAmount = input.amount ?? order.approvedAmount;
    order.attention = "duplicate_paid";
    order.lastCheckedAt = clock();
  }

  /** billing_apply_renewal_payment 본문(await 없음 = 한 트랜잭션). */
  function applyRenewalSync(
    order: OrderRow,
    input: { paymentKey: string | null; approvedAt: Date; receiptUrl: string | null; amount: number | null; attemptId: string | null; rawResponse: unknown },
  ) {
    const sub = subscriptions.find((x) => x.id === order.subscriptionId);
    let duplicate =
      orders.some((o) => o.subscriptionId === order.subscriptionId && o.periodStart.getTime() === order.periodStart.getTime() && o.id !== order.id && PAID_LIKE.has(o.status)) ||
      (sub?.status === "expired" && subscriptions.some((x) => x.userId === sub.userId && x.id !== sub.id && OPEN_SUB.includes(x.status))) ||
      sub?.status === "refunded";
    if (!duplicate && effectiveForPeriod(order.subscriptionId, order.periodStart, order.id)) duplicate = true;
    updateAttempt(order.id, input.attemptId, { status: "done", paymentKey: input.paymentKey, rawResponse: input.rawResponse, errorCode: null, errorMessage: null });
    if (duplicate) {
      markDuplicate(order, input);
      return { applied: true, orderStatus: "duplicate" as const, duplicate: true, subscriptionExtended: false, subscriptionStatus: sub?.status ?? null };
    }
    order.status = "paid";
    order.paidAt = input.approvedAt;
    order.paymentKey = input.paymentKey ?? order.paymentKey;
    order.receiptUrl = input.receiptUrl ?? order.receiptUrl;
    order.approvedAmount = input.amount ?? order.approvedAmount;
    order.lastCheckedAt = clock();
    order.attention = null;
    let extended = false;
    if (sub?.provider === "toss" && sub.currentPeriodEnd?.getTime() === order.periodStart.getTime()) {
      if (sub.status === "cancel_scheduled") {
        sub.currentPeriodStart = order.periodStart;
        sub.currentPeriodEnd = order.periodEnd;
        sub.nextBillingAt = null;
        sub.lastRenewalFailedAt = null;
        extended = true;
      } else if (sub.status === "active" || sub.status === "past_due" || sub.status === "expired") {
        sub.status = "active";
        sub.currentPeriodStart = order.periodStart;
        sub.currentPeriodEnd = order.periodEnd;
        sub.nextBillingAt = new Date(order.periodEnd.getTime() - DAY_MS);
        sub.lastRenewalFailedAt = null;
        sub.cancelRequestedAt = null;
        sub.cancelSource = null;
        extended = true;
      }
    }
    if (!extended) order.attention = "period_mismatch";
    return { applied: true, orderStatus: "paid" as const, duplicate: false, subscriptionExtended: extended, subscriptionStatus: sub?.status ?? null };
  }

  const repo: BillingCheckoutRepository = {
    async getCheckoutSettings() {
      await tick();
      settingsReads += 1;
      return checkoutSettings ? clone(checkoutSettings) : null;
    },
    async getPlan(planId) {
      await tick();
      const plan = plans.find((p) => p.id === planId);
      return plan ? clone(plan) : null;
    },
    async getProfile(userId) {
      await tick();
      const row = profiles.get(userId);
      return row ? { ageDeclaration: row.ageDeclaration, ageDeclaredAt: row.ageDeclaredAt, customerKey: row.customerKey } : null;
    },
    async setAgeDeclaration(userId, declaration, declaredAt) {
      await tick();
      const row = profiles.get(userId);
      if (!row) return null;
      row.ageDeclaration = declaration;
      row.ageDeclaredAt = declaredAt;
      return { ageDeclaration: row.ageDeclaration, ageDeclaredAt: row.ageDeclaredAt, customerKey: row.customerKey };
    },
    async ensureCustomerKey(userId) {
      await tick();
      const row = profiles.get(userId);
      if (!row) throw new Error("profiles 행 없음");
      row.customerKey ??= crypto.randomUUID();
      return row.customerKey;
    },
    async getInProgressSubscription(userId) {
      await tick();
      const row = openSubOf(userId);
      return row ? clone(row) : null;
    },
    async createIncompleteSubscription(userId, planId, billingMethodId) {
      await tick();
      if (failNext.createIncompleteSubscription) {
        failNext.createIncompleteSubscription = false;
        throw new Error("injected createIncompleteSubscription failure");
      }
      const existing = openSubOf(userId);
      if (existing) return clone(existing);
      const row: SubscriptionRow = {
        id: nextId("sub"),
        userId,
        planId,
        provider: "toss",
        status: "incomplete",
        billingMethodId,
        currentPeriodEnd: null,
        billingAnchorDay: null,
        currentPeriodStart: null,
        nextBillingAt: null,
        cancelRequestedAt: null,
        cancelSource: null,
        lastRenewalFailedAt: null,
        refundedAt: null,
        createdAt: clock(),
      };
      subscriptions.push(row);
      return clone(row);
    },
    async attachBillingMethod(subscriptionId, billingMethodId) {
      await tick();
      const row = subscriptions.find((s) => s.id === subscriptionId && s.status === "incomplete");
      if (row) row.billingMethodId = billingMethodId;
    },
    async getBillingMethod(id) {
      await tick();
      const row = methods.find((m) => m.id === id);
      return row ? clone(row) : null;
    },
    async insertBillingMethod(input) {
      await tick();
      const row: MethodRow = { id: nextId("bm"), status: "active", ...input, billingKeyFingerprint: input.billingKeyFingerprint ?? null, createdAt: clock() };
      if (row.billingKeyFingerprint && methods.some((m) => m.billingKeyFingerprint === row.billingKeyFingerprint)) throw new UniqueViolation("billing_methods_fingerprint_key");
      methods.push(row);
      for (const other of methods) if (other.userId === input.userId && other.status === "active" && other.id !== row.id) other.status = "replaced";
      return clone(row);
    },
    async getOrder(orderUuid) {
      await tick();
      const row = orders.find((o) => o.id === orderUuid);
      return row ? clone(row) : null;
    },
    async findInflightOrder(userId) {
      await tick();
      const row = orders.find((o) => o.userId === userId && (o.status === "pending" || o.status === "unknown"));
      return row ? clone(row) : null;
    },
    async createOrder(input) {
      await tick();
      const conflict =
        orders.some((o) => o.userId === input.userId && (o.status === "pending" || o.status === "unknown")) ||
        effectiveForPeriod(input.subscriptionId, input.periodStart) !== undefined ||
        orders.some((o) => o.orderId === input.orderId);
      if (conflict) return { conflict: true };
      const row: OrderRow = newOrderRow({ id: nextId("po"), status: "pending", createdAt: clock(), ...input });
      orders.push(row);
      return { order: clone(row) };
    },
    async insertAttempt(paymentOrderUuid, idempotencyKey) {
      await tick();
      const row: AttemptRow = {
        id: nextId("pa"),
        paymentOrderId: paymentOrderUuid,
        idempotencyKey,
        status: "requested",
        paymentKey: null,
        errorCode: null,
        errorMessage: null,
        rawResponse: null,
        requestedAt: clock(),
      };
      attempts.push(row);
      return row.id;
    },
    async markOrderUnknown(orderUuid, attemptId) {
      await tick();
      const order = orders.find((o) => o.id === orderUuid && o.status === "pending");
      if (order) order.status = "unknown";
      const attempt = attempts.find((a) => a.id === attemptId && a.status === "requested");
      if (attempt) attempt.status = "unknown";
    },
    async getLastFailureMessage(subscriptionId) {
      await tick();
      const failed = orders.filter((o) => o.subscriptionId === subscriptionId && o.status === "failed");
      const last = failed[failed.length - 1];
      if (!last) return null;
      const attempt = [...attempts].reverse().find((a) => a.paymentOrderId === last.id && a.status === "failed");
      return attempt?.errorMessage ?? null;
    },
    async applyInitialPayment(input) {
      await tick();
      if (failNext.applyInitialPayment) {
        failNext.applyInitialPayment = false;
        throw new Error("injected applyInitialPayment failure");
      }
      const order = orders.find((o) => o.id === input.orderUuid);
      if (!order || (order.status !== "pending" && order.status !== "unknown")) {
        return { applied: false, orderStatus: order?.status ?? null, subscriptionActivated: false };
      }
      order.status = "paid";
      order.periodEnd = input.periodEnd;
      const attempt = attempts.find((a) => a.id === input.attemptId && a.paymentOrderId === order.id);
      if (attempt) {
        attempt.status = "done";
        attempt.paymentKey = input.paymentKey;
        attempt.rawResponse = clone(input.rawResponse);
      }
      const sub = subscriptions.find((s) => s.id === order.subscriptionId && s.provider === "toss" && s.status === "incomplete");
      if (sub) {
        sub.status = "active";
        sub.currentPeriodStart = order.periodStart;
        sub.currentPeriodEnd = input.periodEnd;
        sub.billingAnchorDay = input.anchorDay;
        sub.nextBillingAt = new Date(input.periodEnd.getTime() - 24 * 60 * 60 * 1000);
      }
      for (const session of sessions) {
        if (session.paymentOrderId === order.id && (session.status === "confirming" || session.status === "processing")) session.status = "succeeded";
      }
      return { applied: true, orderStatus: "paid", subscriptionActivated: Boolean(sub) };
    },
    async markPaymentFailed(input) {
      await tick();
      const order = orders.find((o) => o.id === input.orderUuid);
      if (!order || (order.status !== "pending" && order.status !== "unknown")) return { applied: false, orderStatus: order?.status ?? null };
      order.status = "failed";
      order.lastCheckedAt = clock();
      if (RECHECK_CODES.has(input.errorCode)) order.recheckUntil = new Date(order.createdAt.getTime() + DAY_MS);
      const attempt = attempts.find((a) => a.id === input.attemptId && a.paymentOrderId === order.id);
      if (attempt) {
        attempt.status = "failed";
        attempt.errorCode = input.errorCode;
        attempt.errorMessage = input.errorMessage;
        attempt.rawResponse = clone(input.rawResponse);
      }
      for (const session of sessions) {
        if (session.paymentOrderId === order.id && (session.status === "confirming" || session.status === "processing")) session.status = "payment_failed";
      }
      return { applied: true, orderStatus: "failed" };
    },
    async insertConsent(input) {
      await tick();
      if (input.ageDeclaration === "minor_under_19" && !input.guardianConsentId) throw new Error("23514 subscription_consents_minor_guardian_required");
      const row: ConsentRow = {
        id: nextId("sc"),
        consentedAt: input.consentedAt,
        userId: input.userId,
        termsVersion: input.termsVersion,
        refundPolicyVersion: input.refundPolicyVersion,
        shownAmount: input.shownAmount,
        shownInterval: input.shownInterval,
        shownNextBillingDate: input.shownNextBillingDate,
        // 운영 저장소와 같이 IP·브라우저 정보는 null로 넣는다(정책 2026-12 P1b).
        ip: null,
        userAgent: null,
        ageDeclaration: input.ageDeclaration,
        guardianConsentId: input.guardianConsentId,
      };
      consents.push(row);
      return row.id;
    },
    async getLatestConsent(userId) {
      await tick();
      // 실제 저장소와 같이 토스 동의만 본다(Apple 동의가 토스 재결제에 섞이지 않는다).
      const row = [...consents].reverse().find((c) => c.userId === userId && (c.provider ?? "toss") === "toss");
      return row
        ? {
            id: row.id,
            consentedAt: row.consentedAt,
            termsVersion: row.termsVersion,
            refundPolicyVersion: row.refundPolicyVersion,
            shownAmount: row.shownAmount,
            shownInterval: row.shownInterval,
          }
        : null;
    },
    async expireStaleSessions(userId, now) {
      await tick();
      for (const s of sessions) {
        if (s.userId === userId && (s.status === "started" || s.status === "confirming") && s.expiresAt.getTime() < now.getTime()) s.status = "expired";
      }
    },
    async supersedeStartedSessions(userId) {
      await tick();
      for (const s of sessions) if (s.userId === userId && s.status === "started") s.status = "superseded";
    },
    async createSession(input) {
      await tick();
      if (sessions.some((s) => s.userId === input.userId && (s.status === "started" || s.status === "confirming"))) return { conflict: true };
      const row: CheckoutSessionRecord = {
        id: nextId("cs"),
        userId: input.userId,
        consentId: input.consentId,
        kind: input.kind,
        status: "started",
        authKeyHash: null,
        billingMethodId: null,
        subscriptionId: null,
        paymentOrderId: null,
        result: null,
        expiresAt: input.expiresAt,
        createdAt: clock(),
        updatedAt: clock(),
        targetSubscriptionId: null,
      };
      sessions.push(row);
      return { session: clone(row) };
    },
    async createCardChangeSession(input) {
      await tick();
      if (sessions.some((s) => s.userId === input.userId && (s.status === "started" || s.status === "confirming"))) return { conflict: true };
      const row: CheckoutSessionRecord = {
        id: nextId("cs"),
        userId: input.userId,
        consentId: null,
        kind: "card_change",
        status: "started",
        authKeyHash: null,
        billingMethodId: null,
        subscriptionId: null,
        paymentOrderId: null,
        result: null,
        expiresAt: input.expiresAt,
        createdAt: clock(),
        updatedAt: clock(),
        targetSubscriptionId: input.targetSubscriptionId,
      };
      sessions.push(row);
      return { session: clone(row) };
    },
    async getSession(id) {
      await tick();
      const row = sessions.find((s) => s.id === id);
      return row ? clone(row) : null;
    },
    async claimSession(id, userId, authKeyHash, now) {
      await tick();
      if (sessions.some((s) => s.authKeyHash === authKeyHash && s.id !== id)) return null;
      const row = sessions.find((s) => s.id === id && s.userId === userId && s.status === "started" && s.expiresAt.getTime() > now.getTime());
      if (!row) return null;
      row.status = "confirming";
      row.authKeyHash = authKeyHash;
      row.updatedAt = clock();
      return clone(row);
    },
    async takeOverStaleSession(id, userId, authKeyHash, staleBefore) {
      await tick();
      const row = sessions.find(
        (s) => s.id === id && s.userId === userId && s.status === "confirming" && s.authKeyHash === authKeyHash && s.updatedAt.getTime() < staleBefore.getTime(),
      );
      if (!row) return null;
      row.updatedAt = clock();
      return clone(row);
    },
    async updateSession(id, patch) {
      await tick();
      if (failNext.updateSession) {
        failNext.updateSession = false;
        throw new Error("injected updateSession failure");
      }
      const row = sessions.find((s) => s.id === id);
      if (row) Object.assign(row, clone(patch), { updatedAt: clock() });
    },
    async updateSessionsForOrder(orderUuid, patch) {
      await tick();
      for (const row of sessions) if (row.paymentOrderId === orderUuid) Object.assign(row, clone(patch), { updatedAt: clock() });
    },
  };

  /** SQL `credit_guardian_consent_usable`과 같은 조건(승인·본인확인·7일·조건 일치). */
  function creditConsentUsable(
    row: GuardianRow | undefined,
    order: { userId: string | null; packId: string; amount: number; paidCredits: number; bonusCredits: number; pricingVersion: string },
  ): row is GuardianRow {
    return (
      row !== undefined &&
      row.status === "approved" &&
      row.userId === order.userId &&
      row.identityVerifiedAt !== null &&
      row.decidedAt !== null &&
      row.decidedAt.getTime() > clock().getTime() - 7 * 24 * 60 * 60 * 1000 &&
      row.credit?.packId === order.packId &&
      row.credit.amount === order.amount &&
      row.credit.credits === order.paidCredits &&
      row.credit.bonusCredits === order.bonusCredits &&
      row.credit.pricingVersion === order.pricingVersion
    );
  }

  /** 충전 주문 RPC·트리거가 보호자 동의를 확인하고 쓰는 부분(FakeCreditStore가 부른다). */
  const creditGuardianHooks: CreditGuardianHooks = {
    usable: (id, order) => {
      const row = guardians.find((g) => g.id === id);
      return row?.consumedOrderId === null && creditConsentUsable(row, order);
    },
    consume(id, orderUuid) {
      const row = guardians.find((g) => g.id === id);
      if (row && row.consumedOrderId === null) row.consumedOrderId = orderUuid;
    },
    release(id, orderUuid) {
      const row = guardians.find((g) => g.id === id);
      if (row?.consumedOrderId === orderUuid) row.consumedOrderId = null;
    },
  };

  const guardianRepo: GuardianConsentRepository = {
    async getLatest(userId, scope = "subscription") {
      await tick();
      const rows = guardians.filter((g) => g.userId === userId && g.scope === scope);
      const row = rows[rows.length - 1];
      return row ? clone(row) : null;
    },
    async findPending(userId, scope = "subscription") {
      await tick();
      const row = guardians.find((g) => g.userId === userId && g.scope === scope && g.status === "pending");
      return row ? clone(row) : null;
    },
    async listUnusedCreditApprovals(userId, decidedAfter) {
      await tick();
      return guardians
        .filter(
          (g) =>
            g.userId === userId &&
            g.scope === "credit_packs" &&
            g.status === "approved" &&
            g.identityVerifiedAt !== null &&
            g.consumedOrderId === null &&
            g.decidedAt !== null &&
            g.decidedAt.getTime() > decidedAfter.getTime(),
        )
        .reverse()
        .map(clone);
    },
    async findApproved(userId, condition) {
      await tick();
      const row = [...guardians]
        .reverse()
        .find(
          (g) =>
            g.userId === userId &&
            g.status === "approved" &&
            g.shownPlanId === condition.planId &&
            g.shownAmount === condition.amount &&
            g.shownInterval === condition.interval &&
            (condition.requireIdentity !== true || g.identityVerifiedAt !== null),
        );
      return row ? clone(row) : null;
    },
    async insertPending(input) {
      await tick();
      if (guardians.some((g) => g.userId === input.userId && g.scope === input.scope && g.status === "pending")) return { conflict: true };
      const row: GuardianRow = {
        shownPlanId: null,
        shownAmount: input.scope === "credit_packs" ? input.credit.amount : null,
        shownInterval: null,
        credit: null,
        consumedOrderId: null,
        ...input,
        status: "pending",
        decidedAt: null,
        revokedAt: null,
        lastSentAt: null,
        nameAttempts: 0,
        revokeTokenHash: null,
        decidedIp: null,
        ...IDENTITY_CLEARED,
        identityVerificationStartCount: 0,
        identityVerificationStartDay: null,
      };
      guardians.push(row);
      return { record: clone(row) };
    },
    async updatePending(id, patch) {
      await tick();
      const row = guardians.find((g) => g.id === id && g.status === "pending");
      if (!row) return null;
      // DB 트리거 guardian_consents_identity_reset과 같게: 토큰이 바뀌면 본인확인을 비운다(시작 횟수는 유지).
      Object.assign(row, { ...patch, nameAttempts: 0, ...IDENTITY_CLEARED });
      return clone(row);
    },
    async markSent(id, sendCount, sentAt) {
      await tick();
      const row = guardians.find((g) => g.id === id);
      if (row) {
        row.sendCount = sendCount;
        row.lastSentAt = sentAt;
      }
    },
    async markExpired(id) {
      await tick();
      const row = guardians.find((g) => g.id === id && g.status === "pending");
      if (row) Object.assign(row, { status: "expired", ...IDENTITY_CLEARED });
    },
    // 삭제 조건은 SQL에만 있다(supabase/checks/guardian_consent_purge_verify.sql로 확인).
    purgeUnused: () => Promise.resolve(0),
    async findByTokenHash(tokenHash) {
      await tick();
      const row = guardians.find((g) => g.tokenHash === tokenHash && !deletedUsers.has(g.userId));
      return row ? clone(row) : null;
    },
    async findByRevokeHash(revokeHash) {
      await tick();
      const row = guardians.find((g) => g.revokeTokenHash === revokeHash && !deletedUsers.has(g.userId));
      return row ? clone(row) : null;
    },
    async recordNameMismatch(id, maxAttempts) {
      await tick();
      // RPC와 같이 원자적 증가(읽기·쓰기 사이에 await 없음).
      const row = guardians.find((g) => g.id === id && g.status === "pending");
      if (!row) return null;
      row.nameAttempts += 1;
      if (row.nameAttempts >= maxAttempts) Object.assign(row, { status: "expired", ...IDENTITY_CLEARED });
      return row.nameAttempts;
    },
    async decide(input) {
      await tick();
      const row = guardians.find((g) => g.tokenHash === input.tokenHash);
      if (!row || row.status !== "pending" || row.tokenExpiresAt.getTime() <= clock().getTime()) {
        return { applied: false, status: row?.status ?? null };
      }
      if (input.decision === "approve" && input.requireIdentity && row.identityVerifiedAt === null) {
        return { applied: false, status: row.status, identityRequired: true };
      }
      row.status = input.decision === "approve" ? "approved" : "declined";
      row.decidedAt = clock();
      row.decidedIp = null;
      row.revokeTokenHash = input.decision === "approve" ? input.revokeHash : null;
      return { applied: true, status: row.status };
    },
    async issueIdentityVerification(id, identityVerificationId, maxPerDay) {
      await tick();
      // RPC billing_guardian_identity_issue와 같게(읽기·쓰기 사이에 await 없음).
      const row = guardians.find((g) => g.id === id);
      const now = clock();
      if (!row || row.status !== "pending" || row.tokenExpiresAt.getTime() <= now.getTime()) return { applied: false, reason: "not_pending" };
      if (row.identityVerifiedAt !== null) return { applied: false, reason: "already_verified" };
      const kst = kstParts(now);
      const day = `${kst.year}-${String(kst.month).padStart(2, "0")}-${String(kst.day).padStart(2, "0")}`;
      const sameDay = row.identityVerificationStartDay === day;
      if (sameDay && row.identityVerificationStartCount >= maxPerDay) return { applied: false, reason: "rate_limited" };
      if (guardians.some((g) => g.identityVerificationId === identityVerificationId)) throw new UniqueViolation("23505 guardian_consents_identity_verification_id_key");
      row.identityVerificationId = identityVerificationId;
      row.identityVerificationIssuedAt = now;
      row.identityVerificationStartCount = sameDay ? row.identityVerificationStartCount + 1 : 1;
      row.identityVerificationStartDay = day;
      return { applied: true };
    },
    async findByIdentityVerificationId(identityVerificationId) {
      await tick();
      const row = guardians.find((g) => g.identityVerificationId === identityVerificationId && !deletedUsers.has(g.userId));
      return row ? clone(row) : null;
    },
    async markIdentityVerified(input) {
      await tick();
      const row = guardians.find(
        (g) =>
          g.id === input.id &&
          g.identityVerificationId === input.identityVerificationId &&
          g.identityVerifiedAt === null &&
          g.status === "pending" &&
          g.tokenExpiresAt.getTime() > clock().getTime(),
      );
      if (!row) return null;
      row.identityVerifiedAt = clock();
      row.identityVerificationMethod = input.method;
      return row.identityVerifiedAt;
    },
    async revoke(revokeHash) {
      await tick();
      const row = guardians.find((g) => g.revokeTokenHash === revokeHash && !deletedUsers.has(g.userId));
      if (!row || row.status !== "approved") {
        return { applied: false, status: row?.status ?? null, provider: null, subscriptionStatus: null, currentPeriodEnd: null };
      }
      row.status = "revoked";
      row.revokedAt = clock();
      if (row.scope === "credit_packs") {
        return { applied: true, status: "revoked", provider: null, subscriptionStatus: null, currentPeriodEnd: null, creditOrderPaid: row.consumedOrderId !== null };
      }
      const sub = openSubOf(row.userId);
      if (!sub) return { applied: true, status: "revoked", provider: null, subscriptionStatus: null, currentPeriodEnd: null };
      if (sub.provider === "toss") {
        if (sub.status === "active" || sub.status === "past_due") {
          sub.status = "cancel_scheduled";
          sub.cancelRequestedAt = clock();
          sub.nextBillingAt = null;
        } else if (sub.status === "incomplete") {
          sub.status = "expired";
          sub.nextBillingAt = null;
        }
      }
      return { applied: true, status: "revoked", provider: sub.provider, subscriptionStatus: sub.status, currentPeriodEnd: sub.currentPeriodEnd };
    },
    async getStudent(userId) {
      await tick();
      return students.get(userId) ?? null;
    },
  };

  const opsRepo: BillingOpsRepository = {
    async getOpsSettings() {
      await tick();
      return opsSettings ? clone(opsSettings) : null;
    },
    async tryAcquireLease(name, holder, ttlSeconds) {
      await tick();
      const row = leases.get(name) ?? { name, holder: null, lockedUntil: null, lastFinishedAt: null, lastResult: null };
      leases.set(name, row);
      if (row.lockedUntil && row.lockedUntil.getTime() >= clock().getTime()) return false;
      row.lastStartedAt = clock();
      row.holder = holder;
      row.lockedUntil = new Date(clock().getTime() + Math.max(ttlSeconds, 1) * 1000);
      return true;
    },
    async releaseLease(name, holder, result) {
      await tick();
      const row = leases.get(name);
      if (row?.holder !== holder) return;
      row.holder = null;
      row.lockedUntil = null;
      row.lastFinishedAt = clock();
      row.lastResult = clone(result);
    },
    async getLatestSubscription(userId) {
      await tick();
      const open = openSubOf(userId);
      if (open) return managed(clone(open));
      const mine = subscriptions.filter((x) => x.userId === userId);
      const latest = mine[mine.length - 1];
      return latest ? managed(clone(latest)) : null;
    },
    async getSubscription(id) {
      await tick();
      const row = subscriptions.find((x) => x.id === id);
      return row ? managed(clone(row)) : null;
    },
    async listDueRenewals(now, limit) {
      await tick();
      return subscriptions
        .filter(
          (x) =>
            x.provider === "toss" &&
            x.status === "active" &&
            x.nextBillingAt !== null &&
            x.nextBillingAt.getTime() + 3 * 60 * 60 * 1000 <= now.getTime() &&
            x.currentPeriodEnd !== null &&
            now.getTime() < x.currentPeriodEnd.getTime(),
        )
        .slice(0, limit)
        .map((x) => managed(clone(x)));
    },
    async claimRenewal(input) {
      await tick();
      const sub = subscriptions.find((x) => x.id === input.subscriptionId);
      if (!sub) return { outcome: "not_found", orderUuid: null };
      if (sub.provider !== "toss") return { outcome: "not_due", orderUuid: null };
      if (sub.status === "cancel_scheduled") return { outcome: "canceled", orderUuid: null };
      if (sub.status !== "active") return { outcome: "not_due", orderUuid: null };
      const now = input.now.getTime();
      if (!sub.nextBillingAt || !sub.currentPeriodEnd || sub.nextBillingAt.getTime() + 3 * 60 * 60 * 1000 > now || now >= sub.currentPeriodEnd.getTime()) {
        return { outcome: "not_due", orderUuid: null };
      }
      const periodStart = sub.currentPeriodEnd;
      const existing = effectiveForPeriod(sub.id, periodStart);
      if (existing) return { outcome: "existing", orderUuid: existing.id };
      const method = methods.find((m) => m.id === sub.billingMethodId);
      if (method?.status !== "active") {
        sub.status = "past_due";
        sub.lastRenewalFailedAt = input.now;
        return { outcome: "no_card", orderUuid: null };
      }
      if (sub.userId !== null && profiles.get(sub.userId)?.ageDeclaration === "minor_under_19" && !guardianApproved(sub.userId, sub.planId, input.amount)) {
        sub.status = "past_due";
        sub.lastRenewalFailedAt = input.now;
        return { outcome: "guardian_missing", orderUuid: null };
      }
      const previous = orders.filter((o) => o.subscriptionId === sub.id && o.periodStart.getTime() === periodStart.getTime()).length;
      const orderId = previous > 0 ? `${input.orderId}_${previous + 1}` : input.orderId;
      if (orders.some((o) => (o.userId === sub.userId && (o.status === "pending" || o.status === "unknown")) || o.orderId === orderId)) {
        return { outcome: "busy", orderUuid: null };
      }
      const row = newOrderRow({
        id: nextId("po"),
        orderId,
        userId: sub.userId,
        subscriptionId: sub.id,
        kind: "renewal",
        periodStart,
        periodEnd: input.periodEnd,
        amount: input.amount,
        orderName: input.orderName,
        status: "pending",
        createdAt: clock(),
      });
      orders.push(row);
      return { outcome: "claimed", orderUuid: row.id };
    },
    async applyPaidOrder(input) {
      await tick();
      const order = orders.find((o) => o.id === input.orderUuid);
      if (!order) return { applied: false, orderStatus: null, duplicate: false, subscriptionExtended: false, subscriptionStatus: null };
      if (order.status !== "pending" && order.status !== "unknown" && order.status !== "failed") {
        return { applied: false, orderStatus: order.status, duplicate: false, subscriptionExtended: false, subscriptionStatus: null };
      }
      const sub = subscriptions.find((x) => x.id === order.subscriptionId);
      if (order.kind === "renewal" || (order.kind === "retry" && sub?.status !== "incomplete")) return applyRenewalSync(order, input);
      if (sub?.provider === "toss" && sub.status === "incomplete") {
        order.status = "paid";
        order.paidAt = input.approvedAt;
        order.periodEnd = input.periodEnd;
        order.paymentKey = input.paymentKey;
        order.receiptUrl = input.receiptUrl;
        order.approvedAmount = input.amount;
        order.lastCheckedAt = clock();
        sub.status = "active";
        sub.currentPeriodStart = order.periodStart;
        sub.currentPeriodEnd = input.periodEnd;
        sub.billingAnchorDay = input.anchorDay;
        sub.nextBillingAt = new Date(input.periodEnd.getTime() - DAY_MS);
        sub.cancelRequestedAt = null;
        for (const session of sessions) {
          if (session.paymentOrderId === order.id && ["confirming", "processing", "payment_failed"].includes(session.status)) session.status = "succeeded";
        }
        updateAttempt(order.id, input.attemptId, { status: "done", paymentKey: input.paymentKey, rawResponse: input.rawResponse });
        return { applied: true, orderStatus: "paid", duplicate: false, subscriptionExtended: true, subscriptionStatus: "active" };
      }
      markDuplicate(order, input);
      return { applied: true, orderStatus: "duplicate", duplicate: true, subscriptionExtended: false, subscriptionStatus: sub?.status ?? null };
    },
    async markRenewalFailed(input) {
      await tick();
      const order = orders.find((o) => o.id === input.orderUuid);
      if (!order || (order.status !== "pending" && order.status !== "unknown")) return { applied: false, orderStatus: order?.status ?? null, pastDue: false };
      order.status = "failed";
      order.lastCheckedAt = clock();
      if (RECHECK_CODES.has(input.errorCode)) order.recheckUntil = new Date(order.createdAt.getTime() + DAY_MS);
      updateAttempt(order.id, input.attemptId, { status: "failed", errorCode: input.errorCode, errorMessage: input.errorMessage, rawResponse: input.rawResponse });
      const sub = subscriptions.find((x) => x.id === order.subscriptionId);
      let pastDue = false;
      if (sub?.provider === "toss" && sub.status === "active" && sub.currentPeriodEnd?.getTime() === order.periodStart.getTime()) {
        sub.status = "past_due";
        sub.lastRenewalFailedAt = clock();
        pastDue = true;
      }
      return { applied: true, orderStatus: "failed", pastDue };
    },
    async recordPaymentDetails(orderUuid, details) {
      await tick();
      const order = orders.find((o) => o.id === orderUuid);
      if (!order) return;
      if (details.paymentKey) order.paymentKey = details.paymentKey;
      if (details.receiptUrl) order.receiptUrl = details.receiptUrl;
      if (details.approvedAmount !== null) order.approvedAmount = details.approvedAmount;
      order.paidAt ??= clock();
    },
    async cancelSubscription(userId, now) {
      await tick();
      const sub = openSubOf(userId);
      if (!sub) return { outcome: "not_found", currentPeriodEnd: null };
      if (sub.provider === "apple") return { outcome: "managed_by_app_store", currentPeriodEnd: null };
      if (sub.status === "cancel_scheduled") return { outcome: "already", currentPeriodEnd: sub.currentPeriodEnd };
      if (sub.status === "incomplete" || !sub.currentPeriodEnd || now.getTime() >= sub.currentPeriodEnd.getTime()) {
        return { outcome: "not_cancellable", currentPeriodEnd: null };
      }
      sub.status = "cancel_scheduled";
      sub.cancelRequestedAt = now;
      sub.cancelSource = "user";
      sub.nextBillingAt = null;
      return { outcome: "scheduled", currentPeriodEnd: sub.currentPeriodEnd };
    },
    async undoCancel(userId, now) {
      await tick();
      const none = { subscriptionId: null, status: null, currentPeriodEnd: null, nextBillingAt: null, dueNow: false };
      const sub = openSubOf(userId);
      if (!sub) return { outcome: "not_found", ...none };
      if (sub.provider === "apple") return { outcome: "managed_by_app_store", ...none };
      if (sub.status !== "cancel_scheduled") return { outcome: "cancel_not_scheduled", ...none };
      if (!sub.currentPeriodEnd || now.getTime() >= sub.currentPeriodEnd.getTime()) return { outcome: "period_ended", ...none };
      // 3-3 D4(마이그레이션 3-3과 같은 규칙): 관리자 해지 예약은 되돌릴 수 없다.
      if (sub.cancelSource === "admin") return { outcome: "not_undoable", ...none };
      const plan = plans.find((p) => p.id === sub.planId);
      if (profiles.get(userId)?.ageDeclaration === "minor_under_19" && !guardianApproved(userId, sub.planId, plan?.amount ?? -1)) {
        return { outcome: "guardian_missing", ...none };
      }
      const status =
        sub.lastRenewalFailedAt && sub.currentPeriodStart && sub.lastRenewalFailedAt.getTime() >= sub.currentPeriodStart.getTime() ? "past_due" : "active";
      const next = new Date(sub.currentPeriodEnd.getTime() - DAY_MS);
      sub.status = status;
      sub.cancelRequestedAt = null;
      sub.cancelSource = null;
      sub.nextBillingAt = next;
      return {
        outcome: "restored",
        subscriptionId: sub.id,
        status,
        currentPeriodEnd: sub.currentPeriodEnd,
        nextBillingAt: next,
        dueNow: status === "active" && next.getTime() + 3 * 60 * 60 * 1000 <= now.getTime(),
      };
    },
    async expireLapsed(now, limit, userId) {
      await tick();
      const expired: { subscriptionId: string; userId: string | null; previousStatus: SubscriptionStatus }[] = [];
      for (const sub of subscriptions) {
        if (expired.length >= limit) break;
        if (sub.provider !== "toss" || !["active", "cancel_scheduled", "past_due"].includes(sub.status)) continue;
        if (!sub.currentPeriodEnd || sub.currentPeriodEnd.getTime() > now.getTime()) continue;
        if (userId && sub.userId !== userId) continue;
        if (orders.some((o) => o.subscriptionId === sub.id && (o.status === "pending" || o.status === "unknown"))) continue;
        expired.push({ subscriptionId: sub.id, userId: sub.userId, previousStatus: sub.status });
        sub.status = "expired";
        sub.nextBillingAt = null;
      }
      return expired;
    },
    async insertDetachedBillingMethod(input) {
      await tick();
      const row: MethodRow = { id: nextId("bm"), status: "active", ...input, billingKeyFingerprint: input.billingKeyFingerprint ?? null, createdAt: clock() };
      if (row.billingKeyFingerprint && methods.some((m) => m.billingKeyFingerprint === row.billingKeyFingerprint)) throw new UniqueViolation("billing_methods_fingerprint_key");
      methods.push(row);
      return clone(row);
    },
    async replaceCard(sessionId, userId, methodId, result) {
      await tick();
      const session = sessions.find((x) => x.id === sessionId && x.userId === userId && x.kind === "card_change");
      if (!session) return "invalid_session";
      if (session.status === "succeeded") return "already";
      if (session.status !== "confirming" && session.status !== "processing") return "invalid_session";
      const sub = subscriptions.find((x) => x.id === session.targetSubscriptionId && x.userId === userId);
      if (sub?.provider !== "toss" || !["active", "cancel_scheduled", "past_due"].includes(sub.status)) return "subscription_closed";
      if (!methods.some((m) => m.id === methodId && m.userId === userId && m.status === "active")) return "invalid_method";
      for (const m of methods) if (m.userId === userId && m.status === "active" && m.id !== methodId) m.status = "replaced";
      sub.billingMethodId = methodId;
      session.status = "succeeded";
      session.billingMethodId = methodId;
      session.result = clone(result) as CheckoutSessionRecord["result"];
      session.updatedAt = clock();
      return "replaced";
    },
    async getOrderDetail(orderUuid) {
      await tick();
      const row = orders.find((o) => o.id === orderUuid);
      return row ? clone(row) : null;
    },
    async getOrderByOrderId(orderId) {
      await tick();
      const row = orders.find((o) => o.orderId === orderId);
      return row ? clone(row) : null;
    },
    async listOrders(userId, cursor, limit) {
      await tick();
      return orders
        .filter((o) => o.userId === userId && o.status !== "pending" && o.status !== "unknown")
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1))
        .filter((o) => !cursor || o.createdAt.getTime() < cursor.createdAt.getTime() || (o.createdAt.getTime() === cursor.createdAt.getTime() && o.id < cursor.id))
        .slice(0, limit)
        .map((o) => clone(o));
    },
    async getLastFailedAttemptMessage(subscriptionId) {
      await tick();
      const failed = orders.filter((o) => o.subscriptionId === subscriptionId && o.status === "failed");
      const last = failed[failed.length - 1];
      if (!last) return null;
      return [...attempts].reverse().find((a) => a.paymentOrderId === last.id && a.status === "failed")?.errorMessage ?? null;
    },
    async listStaleInflightOrders(createdBefore, limit) {
      await tick();
      return orders
        .filter((o) => (o.status === "pending" || o.status === "unknown") && o.createdAt.getTime() < createdBefore.getTime())
        .slice(0, limit)
        .map((o) => clone(o));
    },
    async listFailedOrdersToRecheck(now, limit) {
      await tick();
      const t = now.getTime();
      return orders
        .filter(
          (o) =>
            o.status === "failed" &&
            o.createdAt.getTime() > t - 7 * DAY_MS &&
            ((o.recheckUntil !== null && o.recheckUntil.getTime() > t) || o.lastCheckedAt === null || o.lastCheckedAt.getTime() < t - DAY_MS),
        )
        .slice(0, limit)
        .map((o) => clone(o));
    },
    async touchOrderChecked(orderUuid, at) {
      await tick();
      const order = orders.find((o) => o.id === orderUuid);
      if (order) order.lastCheckedAt = at;
    },
    async listStuckSessions(updatedBefore, limit) {
      await tick();
      return sessions
        .filter((x) => (x.status === "processing" || x.status === "confirming") && x.paymentOrderId !== null && x.updatedAt.getTime() < updatedBefore.getTime())
        .slice(0, limit)
        .map((x) => clone(x));
    },
    async listDuplicateOrdersToRefund(limit) {
      await tick();
      return orders.filter((o) => o.status === "duplicate" && o.attention === "duplicate_paid").slice(0, limit).map((o) => clone(o));
    },
    async requestRefund(input) {
      await tick();
      const none = { refundId: null, status: null, amount: null, orderUuid: null, createdAt: null };
      const existing = refunds.find((r) => r.idempotencyKey === input.idempotencyKey);
      if (existing) {
        return { outcome: "existing", refundId: existing.id, status: existing.status, amount: existing.amount, orderUuid: existing.paymentOrderId, createdAt: existing.createdAt };
      }
      const order = orders.find((o) => o.id === input.orderUuid);
      if (!order) return { outcome: "not_found", ...none };
      if (order.status !== "paid" && order.status !== "partial_canceled" && order.status !== "duplicate") return { outcome: "not_refundable", ...none };
      // 3-3 D5(마이그레이션 3-3과 같은 규칙): revoke_now는 구독의 현재 기간 주문만.
      const orderSub = subscriptions.find((s) => s.id === order.subscriptionId);
      if (input.action === "revoke_now" && orderSub && isRevokePastPeriod(order, orderSub)) return { outcome: "past_period", ...none };
      if (refunds.some((r) => r.paymentOrderId === order.id && (r.status === "requested" || r.status === "unknown"))) return { outcome: "in_progress", ...none };
      const remaining = (order.approvedAmount ?? order.amount) - order.canceledAmount;
      const amount = input.amount ?? remaining;
      if (amount <= 0 || amount > remaining) return { outcome: "exceeds", ...none };
      const row: RefundRow = {
        id: nextId("rf"),
        paymentOrderId: order.id,
        amount,
        reason: input.reason,
        requestedBy: input.requestedBy,
        entitlementAction: input.action,
        idempotencyKey: input.idempotencyKey,
        status: "requested",
        transactionKey: null,
        errorCode: null,
        createdAt: clock(),
      };
      refunds.push(row);
      return { outcome: "created", refundId: row.id, status: "requested", amount, orderUuid: order.id, createdAt: row.createdAt };
    },
    async listOpenRefunds(createdBefore, limit) {
      await tick();
      return refunds
        .filter((r) => (r.status === "requested" || r.status === "unknown") && r.createdAt.getTime() < createdBefore.getTime())
        .slice(0, limit)
        .map((r) => ({
          id: r.id,
          orderUuid: r.paymentOrderId,
          amount: r.amount,
          reason: r.reason,
          idempotencyKey: r.idempotencyKey,
          status: r.status as "requested" | "unknown",
          requestedBy: r.requestedBy,
          createdAt: r.createdAt,
          resendCount: r.resendCount ?? 0,
          nextCheckAt: r.nextCheckAt ?? null,
          lastTossCode: r.lastTossCode ?? null,
          sameErrorCount: r.sameErrorCount ?? 0,
        }));
    },
    async getOpenRefund(refundId) {
      await tick();
      const r = refunds.find((x) => x.id === refundId && (x.status === "requested" || x.status === "unknown"));
      if (!r) return null;
      return {
        id: r.id,
        orderUuid: r.paymentOrderId,
        amount: r.amount,
        reason: r.reason,
        idempotencyKey: r.idempotencyKey,
        status: r.status as "requested" | "unknown",
        requestedBy: r.requestedBy,
        createdAt: r.createdAt,
        resendCount: r.resendCount ?? 0,
        nextCheckAt: r.nextCheckAt ?? null,
        lastTossCode: r.lastTossCode ?? null,
        sameErrorCount: r.sameErrorCount ?? 0,
      };
    },
    async setOrderAttention(orderUuid, attention) {
      await tick();
      const order = orders.find((o) => o.id === orderUuid);
      if (order) order.attention = attention;
    },
    async applyRefund(input) {
      await tick();
      const refund = refunds.find((r) => r.id === input.refundId);
      if (!refund) return { applied: false, status: null, orderStatus: null, canceledAmount: 0, subscriptionStatus: null, entitlementDowngraded: false };
      const order = orders.find((o) => o.id === refund.paymentOrderId);
      const sub = subscriptions.find((x) => x.id === order?.subscriptionId);
      if (refund.status !== "requested" && refund.status !== "unknown") {
        return { applied: false, status: refund.status, orderStatus: order?.status ?? null, canceledAmount: order?.canceledAmount ?? 0, subscriptionStatus: sub?.status ?? null, entitlementDowngraded: false };
      }
      refund.status = input.status;
      refund.transactionKey = input.transactionKey ?? refund.transactionKey;
      refund.errorCode = input.errorCode;
      let entitlementDowngraded = false;
      if (input.status === "done" && order) {
        const total = order.canceledAmount + refund.amount;
        order.canceledAmount = total;
        if (order.status === "duplicate") {
          if (total >= (order.approvedAmount ?? order.amount)) order.attention = "duplicate_refunded";
        } else {
          order.status = total >= (order.approvedAmount ?? order.amount) ? "canceled" : "partial_canceled";
        }
        // 3-3 D5(마이그레이션 3-3 billing_apply_refund와 같은 규칙): 반영 시점에 주문이 지난 기간이면 revoke_now를 none으로 낮춘다.
        if (sub && refund.entitlementAction === "revoke_now" && isRevokePastPeriod(order, sub)) {
          entitlementDowngraded = true;
          refund.errorCode = REVOKE_DOWNGRADED_CODE;
        } else if (sub && refund.entitlementAction === "revoke_now" && ["active", "cancel_scheduled", "past_due"].includes(sub.status)) {
          sub.status = "refunded";
          sub.refundedAt = clock();
          sub.nextBillingAt = null;
        } else if (sub && refund.entitlementAction === "keep_until_period_end" && (sub.status === "active" || sub.status === "past_due")) {
          sub.status = "cancel_scheduled";
          sub.cancelRequestedAt = clock();
          sub.cancelSource = "admin";
          sub.nextBillingAt = null;
        }
      }
      return { applied: true, status: input.status, orderStatus: order?.status ?? null, canceledAmount: order?.canceledAmount ?? 0, subscriptionStatus: sub?.status ?? null, entitlementDowngraded };
    },
    async findRefundByIdempotencyKey(idempotencyKey) {
      await tick();
      const refund = refunds.find((r) => r.idempotencyKey === idempotencyKey);
      return refund ? { orderUuid: refund.paymentOrderId, status: refund.status } : null;
    },

    // ── 3-2 ──
    async getLease(name) {
      await tick();
      const row = leases.get(name);
      return row ? { lastStartedAt: row.lastStartedAt ?? null, lastFinishedAt: row.lastFinishedAt, lastResult: row.lastResult ? clone(row.lastResult) : null } : null;
    },
    async recordTossWebhook(input) {
      await tick();
      const existing = webhooks.find((w) => w.dedupeKey === input.dedupeKey);
      if (existing) {
        existing.retriedCount = Math.max(existing.retriedCount ?? 0, input.retriedCount ?? 0);
        return { inserted: false, id: existing.id, status: existing.status };
      }
      const row: WebhookRow = {
        id: nextId("wh"),
        dedupeKey: input.dedupeKey,
        eventId: input.eventId,
        eventType: input.eventType,
        eventCreatedAt: input.eventCreatedAt,
        fingerprint: input.fingerprint,
        status: "received",
        outcome: null,
        attempts: 0,
        retriedCount: input.retriedCount,
        lastError: null,
        nextAttemptAt: null,
        payload: clone(input.payload),
        receivedAt: clock(),
        processedAt: null,
      };
      webhooks.push(row);
      return { inserted: true, id: row.id, status: row.status };
    },
    async finishTossWebhook(input) {
      await tick();
      const row = webhooks.find((w) => w.id === input.id);
      if (!row || (row.status !== "received" && row.status !== "failed")) return false;
      row.status = input.status;
      row.outcome = input.outcome;
      row.lastError = input.error;
      row.nextAttemptAt = input.status === "failed" ? input.nextAttemptAt : null;
      row.attempts += 1;
      if (input.status !== "failed") row.processedAt = clock();
      return true;
    },
    async listTossWebhooksToRetry(now, receivedBefore, limit) {
      await tick();
      return webhooks
        .filter(
          (w) =>
            (w.status === "received" || w.status === "failed") &&
            w.eventType === "BILLING_DELETED" &&
            w.fingerprint !== null &&
            w.attempts < TOSS_WEBHOOK_MAX_ATTEMPTS &&
            w.receivedAt.getTime() < receivedBefore.getTime() &&
            (w.nextAttemptAt === null || w.nextAttemptAt.getTime() <= now.getTime()),
        )
        .slice(0, limit)
        .map((w) => ({ id: w.id, eventType: w.eventType, fingerprint: w.fingerprint, attempts: w.attempts, status: w.status }));
    },
    async markMethodDeleted(fingerprint, now) {
      await tick();
      const none = { methodId: null, userId: null, inUse: false, subscriptionId: null, subscriptionStatus: null, previousStatus: null };
      const method = methods.find((m) => m.billingKeyFingerprint === fingerprint);
      if (!method) return { outcome: methods.some((m) => !m.billingKeyFingerprint) ? "pending_backfill" : "not_found", ...none };
      const sub = [...subscriptions].reverse().find((x) => x.billingMethodId === method.id && OPEN_SUB.includes(x.status));
      const base = {
        methodId: method.id,
        userId: method.userId,
        inUse: sub !== undefined,
        subscriptionId: sub?.id ?? null,
        subscriptionStatus: sub?.status ?? null,
        previousStatus: method.status,
      };
      if (method.status === "deleted") return { outcome: "already", ...base };
      method.status = "deleted";
      method.deletedAt ??= now;
      return { outcome: "deleted", ...base };
    },
    async listMethodsWithoutFingerprint(limit) {
      await tick();
      return methods
        .filter((m) => !m.billingKeyFingerprint)
        .slice(0, limit)
        .map((m) => ({ id: m.id, userId: m.userId, billingKeyEncrypted: m.billingKeyEncrypted }));
    },
    async setMethodFingerprint(methodId, fingerprint) {
      await tick();
      const method = methods.find((m) => m.id === methodId);
      if (!method) return "not_found";
      if (method.billingKeyFingerprint) return "already";
      if (methods.some((m) => m.billingKeyFingerprint === fingerprint)) return "conflict";
      method.billingKeyFingerprint = fingerprint;
      return "set";
    },
    async noteRefundResend(input) {
      await tick();
      const refund = refunds.find((r) => r.id === input.refundId);
      if (!refund || (refund.status !== "requested" && refund.status !== "unknown")) return { applied: false, resendCount: refund?.resendCount ?? 0, sameErrorCount: refund?.sameErrorCount ?? 0 };
      refund.resendCount = (refund.resendCount ?? 0) + 1;
      refund.sameErrorCount = input.code === null ? 0 : refund.lastTossCode === input.code ? (refund.sameErrorCount ?? 0) + 1 : 1;
      refund.lastTossCode = input.code;
      refund.lastTossStatus = input.httpStatus;
      refund.nextCheckAt = input.nextCheckAt;
      return { applied: true, resendCount: refund.resendCount, sameErrorCount: refund.sameErrorCount };
    },
    async syncExternalCancel(orderUuid, cancels) {
      await tick();
      const empty = { externalCreated: 0, lateMatched: 0, lateMatchedRefundIds: [] as string[] };
      const order = orders.find((o) => o.id === orderUuid);
      if (!order) return { applied: false, reason: "not_found", ...empty, orderStatus: null, canceledAmount: 0 };
      const state = { applied: false, orderStatus: order.status, canceledAmount: order.canceledAmount };
      if (!["paid", "partial_canceled", "canceled", "duplicate"].includes(order.status)) return { ...state, reason: "not_paid", ...empty };
      if (refunds.some((r) => r.paymentOrderId === order.id && (r.status === "requested" || r.status === "unknown"))) return { ...state, reason: "in_progress", ...empty };
      const cap = order.approvedAmount ?? order.amount;
      const tossTotal = cancels.reduce((sum, c) => sum + c.amount, 0);
      let gap = Math.min(tossTotal, cap) - order.canceledAmount;
      if (gap <= 0) return { ...state, reason: "no_gap", ...empty };
      let canceled = order.canceledAmount;
      const result = { externalCreated: 0, lateMatched: 0, lateMatchedRefundIds: [] as string[] };
      const sorted = [...cancels].sort((a, b) => (a.canceledAt ?? "\uffff").localeCompare(b.canceledAt ?? "\uffff"));
      for (const cancel of sorted) {
        if (cancel.amount <= 0 || cancel.amount > gap) continue;
        if (refunds.some((r) => r.paymentOrderId === order.id && r.status === "done" && (r.transactionKey === cancel.transactionKey || r.idempotencyKey === `ext_${cancel.transactionKey}`))) continue;
        const late = refunds
          .filter((r) => r.paymentOrderId === order.id && r.status === "failed" && r.amount === cancel.amount && ["UNRESOLVED_RELEASED", "UNRESOLVED_EXPIRED", "REPLAY_SERVER_ERROR"].includes(r.errorCode ?? ""))
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0];
        if (late) {
          late.status = "done";
          late.transactionKey = cancel.transactionKey;
          late.errorCode = "LATE_REFUND_MATCHED";
          result.lateMatched += 1;
          result.lateMatchedRefundIds.push(late.id);
        } else {
          if (refunds.some((r) => r.idempotencyKey === `ext_${cancel.transactionKey}`)) continue;
          refunds.push({
            id: nextId("rf"),
            paymentOrderId: order.id,
            amount: cancel.amount,
            reason: "토스 외부 취소 반영(일일 대조)",
            requestedBy: "external:toss",
            entitlementAction: "none",
            idempotencyKey: `ext_${cancel.transactionKey}`,
            status: "done",
            transactionKey: cancel.transactionKey,
            errorCode: null,
            createdAt: clock(),
          });
          result.externalCreated += 1;
        }
        gap -= cancel.amount;
        canceled += cancel.amount;
      }
      const applied = result.externalCreated + result.lateMatched > 0;
      if (applied) {
        order.canceledAmount = canceled;
        if (order.status === "duplicate") {
          if (canceled >= cap) order.attention = "duplicate_refunded";
        } else {
          order.status = canceled >= cap ? "canceled" : "partial_canceled";
        }
      }
      return { applied, reason: null, ...result, orderStatus: order.status, canceledAmount: order.canceledAmount };
    },
    async saveReconcileReport(input) {
      await tick();
      const existing = reports.get(input.runDate);
      if (!existing) {
        reports.set(input.runDate, {
          runDate: input.runDate,
          windowStart: input.windowStart,
          windowEnd: input.windowEnd,
          tossTransactions: input.tossTransactions,
          ordersCompared: input.ordersCompared,
          mismatches: input.mismatches,
          autoFixed: input.autoFixed,
          partial: input.partial,
          runs: 1,
          details: clone(input.details),
          updatedAt: clock(),
        });
        return;
      }
      existing.windowStart = existing.windowStart && existing.windowStart < input.windowStart ? existing.windowStart : input.windowStart;
      existing.windowEnd = existing.windowEnd && existing.windowEnd > input.windowEnd ? existing.windowEnd : input.windowEnd;
      existing.tossTransactions += input.tossTransactions;
      existing.ordersCompared += input.ordersCompared;
      existing.mismatches += input.mismatches;
      existing.autoFixed += input.autoFixed;
      existing.partial = input.partial;
      existing.runs += 1;
      existing.details = [...existing.details, ...clone(input.details)].slice(-200);
      existing.updatedAt = clock();
    },
    async listReconcileReports(fromDay, toDay) {
      await tick();
      return [...reports.values()]
        .filter((r) => r.runDate >= fromDay && r.runDate <= toDay)
        .sort((a, b) => (a.runDate < b.runDate ? 1 : -1))
        .map((r) => clone(r));
    },
    async listOrdersCreatedBetween(start, end, limit) {
      await tick();
      return orders
        .filter((o) => o.createdAt.getTime() >= start.getTime() && o.createdAt.getTime() < end.getTime())
        .slice(0, limit)
        .map((o) => ({ ...clone(o), lastFullCheckAt: o.lastFullCheckAt ?? null }));
    },
    async getOrdersByOrderIds(orderIds) {
      await tick();
      return orders.filter((o) => orderIds.includes(o.orderId)).map((o) => ({ ...clone(o), lastFullCheckAt: o.lastFullCheckAt ?? null }));
    },
    async listRefundsForOrders(orderUuids) {
      await tick();
      return refunds.filter((r) => orderUuids.includes(r.paymentOrderId)).map((r) => ({ orderUuid: r.paymentOrderId, amount: r.amount, status: r.status }));
    },
    async touchOrderFullCheck(orderUuid, at) {
      await tick();
      const order = orders.find((o) => o.id === orderUuid);
      if (order) order.lastFullCheckAt = at;
    },
    async listRenewalPreview(from, to, limit) {
      await tick();
      const out = subscriptions
        .filter((x) => x.provider === "toss" && x.status === "active" && x.nextBillingAt !== null)
        .map((x) => ({ sub: x, attemptAt: new Date((x.nextBillingAt ?? new Date(0)).getTime() + 3 * 60 * 60 * 1000) }))
        .filter(({ attemptAt }) => attemptAt.getTime() >= from.getTime() && attemptAt.getTime() < to.getTime())
        .sort((a, b) => a.attemptAt.getTime() - b.attemptAt.getTime())
        .slice(0, limit);
      return out.map(({ sub, attemptAt }) => {
        const plan = plans.find((p) => p.id === sub.planId);
        const method = methods.find((m) => m.id === sub.billingMethodId);
        let predicted: RenewalPrediction = "ok";
        if (sub.currentPeriodEnd && effectiveForPeriod(sub.id, sub.currentPeriodEnd)) predicted = "already_ordered";
        else if (method?.status !== "active") predicted = "no_card";
        else if (sub.userId !== null && profiles.get(sub.userId)?.ageDeclaration === "minor_under_19" && !guardianApproved(sub.userId, sub.planId, plan?.amount ?? -1)) predicted = "guardian_missing";
        else if (orders.some((o) => o.userId === sub.userId && (o.status === "pending" || o.status === "unknown"))) predicted = "inflight";
        return {
          subscriptionId: sub.id,
          userId: sub.userId,
          nextBillingAt: sub.nextBillingAt,
          attemptAt,
          currentPeriodEnd: sub.currentPeriodEnd,
          planId: sub.planId,
          amount: plan?.amount ?? null,
          predicted,
        };
      });
    },
    async claimOverdueAlerts(now, limit) {
      await tick();
      const out: { subscriptionId: string; userId: string | null; billingDate: string | null; orderStatus: OrderRow["status"] | null }[] = [];
      for (const sub of subscriptions) {
        if (out.length >= limit) break;
        if (sub.provider !== "toss" || sub.status !== "active" || !sub.nextBillingAt || !sub.currentPeriodEnd) continue;
        if (sub.nextBillingAt.getTime() + 12 * 60 * 60 * 1000 > now.getTime() || now.getTime() >= sub.currentPeriodEnd.getTime()) continue;
        const billingDate = new Date(sub.nextBillingAt.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
        if (sub.overdueAlertedFor === billingDate) continue;
        sub.overdueAlertedFor = billingDate;
        const periodOrders = orders.filter((o) => o.subscriptionId === sub.id && sub.currentPeriodEnd && o.periodStart.getTime() === sub.currentPeriodEnd.getTime());
        out.push({ subscriptionId: sub.id, userId: sub.userId, billingDate, orderStatus: periodOrders.at(-1)?.status ?? null });
      }
      return out;
    },
  };

  // ── 3A Apple(20261215000000_billing_phase3a_apple.sql 흉내) ─────────────────────────────
  const appleBindings = new Map<string, AppleBindingRow>();
  const appleTxs: AppleTransactionRow[] = [];
  const appleNotifs: AppleNotificationRow[] = [];
  const appleState = { iapEnabled: true, productId: null as string | null };

  function upsertAppleTx(tx: AppleTransactionInput, owner: string | null, subscriptionId: string | null, note: AppleEntitlementNote | null, keepOwnerFields: boolean, environment: AppleEnvironment): void {
    const existing = appleTxs.find((t) => t.transactionId === tx.transactionId);
    if (!existing) {
      appleTxs.push({ ...clone(tx), id: nextId("atx"), userId: owner, subscriptionId, environment, entitlementNote: note, createdAt: clock(), updatedAt: clock() });
      return;
    }
    // 호출자가 소유자가 아니면(owned_by_other_user) 소유자 거래 행을 바꾸지 않는다(SQL과 같다).
    if (keepOwnerFields || existing.signedDate.getTime() > tx.signedDate.getTime()) return;
    existing.status = tx.status;
    existing.expiresDate = tx.expiresDate;
    existing.revocationDate = tx.revocationDate;
    existing.revocationReason = tx.revocationReason;
    existing.rawPayload = clone(tx.rawPayload);
    existing.signedDate = tx.signedDate;
    existing.price = tx.price ?? existing.price;
    existing.currency = tx.currency ?? existing.currency;
    existing.updatedAt = clock();
    existing.entitlementNote = note;
    existing.subscriptionId = subscriptionId ?? existing.subscriptionId;
  }

  const appleRepo: AppleBillingRepository = {
    async getAppleIapEnabled() {
      await tick();
      return appleState.iapEnabled;
    },
    async getAppleProductId() {
      await tick();
      return appleState.productId;
    },
    async getBinding(otid) {
      await tick();
      const row = appleBindings.get(otid);
      return row ? { originalTransactionId: row.originalTransactionId, userId: row.userId, environment: row.environment } : null;
    },
    async findUserByCustomerKey(customerKey) {
      await tick();
      return [...profiles.values()].find((p) => p.customerKey === customerKey)?.id ?? null;
    },
    async applySnapshot(input) {
      await tick();
      // ── 이 아래는 await 없이 한 번에 실행한다(RPC 한 트랜잭션) ──
      const snap = input.snapshot;
      const otid = input.originalTransactionId;
      let end = snap.periodEnd;
      if (snap.periodStart && end && end.getTime() <= snap.periodStart.getTime()) end = new Date(snap.periodStart.getTime() + 1);
      if (!appleBindings.has(otid)) {
        appleBindings.set(otid, { originalTransactionId: otid, userId: input.userId, appAccountToken: input.appAccountToken, environment: input.environment, boundVia: input.boundVia, boundAt: clock() });
      }
      const binding = appleBindings.get(otid);
      if (!binding || binding.environment !== input.environment) throw new Error("apple binding environment mismatch");
      let outcome: ApplySnapshotResult["outcome"] = "applied";
      if (binding.userId === null || binding.userId !== input.userId) outcome = "owned_by_other_user";
      else if (!input.allowEntitlement) outcome = "sandbox_not_allowed";
      const owner = outcome === "owned_by_other_user" ? null : input.userId;
      let sub: SubscriptionRow | undefined;
      let prev: SubscriptionStatus | null = null;
      if (outcome === "applied") {
        sub = subscriptions.find((x) => x.appleOriginalTransactionId === otid);
        if (sub) {
          prev = sub.status;
          if (sub.appleSyncedSignedAt && snap.signedAt.getTime() < sub.appleSyncedSignedAt.getTime()) {
            outcome = "stale";
          } else if (OPEN_SUB.includes(snap.status) && !OPEN_SUB.includes(sub.status) && subscriptions.some((x) => x.userId === sub?.userId && x.id !== sub.id && OPEN_SUB.includes(x.status))) {
            sub.attention = "other_provider_conflict";
            outcome = "other_provider_conflict";
          } else {
            const now = input.now;
            sub.cancelRequestedAt = snap.status === "cancel_scheduled" && sub.status !== "cancel_scheduled" ? now : snap.status === "active" ? null : sub.cancelRequestedAt;
            sub.cancelSource = snap.status === "cancel_scheduled" ? "app_store" : snap.status === "active" ? null : sub.cancelSource;
            sub.refundedAt = snap.status === "refunded" && sub.status !== "refunded" ? now : snap.status !== "refunded" ? null : sub.refundedAt;
            sub.status = snap.status;
            sub.currentPeriodStart = snap.periodStart ?? sub.currentPeriodStart;
            sub.currentPeriodEnd = end ?? sub.currentPeriodEnd;
            sub.appleAutoRenew = snap.autoRenew;
            sub.appleStatusCode = snap.statusCode;
            sub.appleGraceExpiresAt = snap.graceExpiresAt;
            sub.appleEnvironment = input.environment;
            sub.appleProductId = input.productId;
            sub.appleLastTransactionId = snap.lastTransactionId;
            sub.appleSyncedSignedAt = snap.signedAt;
            if (sub.attention === "other_provider_conflict") sub.attention = null;
            sub.updatedAt = clock();
          }
        } else {
          if (OPEN_SUB.includes(snap.status)) {
            const open = openSubOf(input.userId);
            if (open) {
              if (open.provider === "toss" && open.status === "incomplete") {
                const inflight = orders.some((o) => o.userId === input.userId && (o.status === "pending" || o.status === "unknown"));
                if (!inflight) {
                  open.status = "expired";
                  open.updatedAt = clock();
                } else outcome = "other_provider_conflict";
              } else if (open.provider === "toss") outcome = "other_provider_conflict";
              else outcome = "other_apple_subscription";
            }
          }
          if (outcome === "applied") {
            sub = {
              id: nextId("sub"),
              userId: input.userId,
              planId: "basic_monthly",
              provider: "apple",
              status: snap.status,
              billingMethodId: null,
              currentPeriodEnd: end,
              billingAnchorDay: null,
              currentPeriodStart: snap.periodStart,
              nextBillingAt: null,
              cancelRequestedAt: snap.status === "cancel_scheduled" ? input.now : null,
              cancelSource: snap.status === "cancel_scheduled" ? "app_store" : null,
              lastRenewalFailedAt: null,
              refundedAt: snap.status === "refunded" ? input.now : null,
              createdAt: clock(),
              updatedAt: clock(),
              appleOriginalTransactionId: otid,
              appleProductId: input.productId,
              appleEnvironment: input.environment,
              appleAutoRenew: snap.autoRenew,
              appleSyncedSignedAt: snap.signedAt,
              appleStatusCode: snap.statusCode,
              appleGraceExpiresAt: snap.graceExpiresAt,
              appleLastTransactionId: snap.lastTransactionId,
              attention: null,
            };
            subscriptions.push(sub);
          }
        }
      }
      const note: AppleEntitlementNote | null = outcome === "applied" || outcome === "stale" ? null : outcome;
      const linkedSub = sub && note === null ? sub.id : null;
      for (const tx of input.transactions) {
        if (tx.originalTransactionId !== otid) throw new Error("apple transaction belongs to another original transaction");
        upsertAppleTx(tx, owner, linkedSub, note, outcome === "owned_by_other_user", input.environment);
      }
      if (outcome === "applied" && sub) {
        for (const t of appleTxs) {
          if (t.originalTransactionId === otid && (t.subscriptionId === null || t.entitlementNote !== null) && t.entitlementNote !== "owned_by_other_user") {
            t.subscriptionId = sub.id;
            t.entitlementNote = null;
          }
        }
      }
      return clone({
        outcome,
        subscriptionId: sub?.id ?? null,
        previousStatus: prev,
        status: sub?.status ?? null,
        currentPeriodEnd: sub?.currentPeriodEnd ?? null,
        attention: sub?.attention ?? null,
      });
    },
    async setSubscriptionAttention(subscriptionId, attention) {
      await tick();
      const row = subscriptions.find((x) => x.id === subscriptionId && x.provider === "apple");
      if (row) row.attention = attention;
    },
    async recordNotification(input) {
      await tick();
      const existing = appleNotifs.find((n) => n.notificationUUID === input.notificationUUID);
      if (existing) return { inserted: false, id: existing.id, status: existing.status };
      const row: AppleNotificationRow = {
        id: nextId("an"),
        notificationUUID: input.notificationUUID,
        notificationType: input.notificationType,
        subtype: input.subtype,
        originalTransactionId: input.originalTransactionId,
        environment: input.environment,
        status: "received",
        attempts: 0,
        source: input.source,
        payload: clone(input.payload),
        signedDate: input.signedDate,
        receivedAt: clock(),
        processedAt: null,
        lastError: null,
        nextAttemptAt: null,
        lockedUntil: null,
        outcome: null,
      };
      appleNotifs.push(row);
      return { inserted: true, id: row.id, status: row.status };
    },
    async claimNotification(id, now, ttlSeconds, maxAttempts) {
      await tick();
      const row = appleNotifs.find((n) => n.id === id);
      if (!row) return false;
      const lockExpired = row.status === "processing" && row.lockedUntil !== null && row.lockedUntil.getTime() < now.getTime();
      if (lockExpired && row.attempts >= maxAttempts) {
        row.status = "failed";
        row.lockedUntil = null;
        row.lastError ??= "lock_expired";
        return false;
      }
      const due = (row.status === "received" || row.status === "failed") && (row.nextAttemptAt === null || row.nextAttemptAt.getTime() <= now.getTime());
      if (row.attempts >= maxAttempts || !(due || lockExpired)) return false;
      row.status = "processing";
      row.attempts += 1;
      row.lockedUntil = new Date(now.getTime() + Math.max(ttlSeconds, 1) * 1000);
      return true;
    },
    async finishNotification(input) {
      await tick();
      const row = appleNotifs.find((n) => n.id === input.id && n.status === "processing");
      if (!row) return false;
      row.status = input.status;
      row.outcome = input.outcome;
      row.lastError = input.error;
      row.nextAttemptAt = input.nextAttemptAt;
      row.lockedUntil = null;
      if (input.status === "processed" || input.status === "ignored") row.processedAt = clock();
      if (input.releaseAttempt) row.attempts = Math.max(row.attempts - 1, 0);
      return true;
    },
    async getNotification(id) {
      await tick();
      const row = appleNotifs.find((n) => n.id === id);
      return row ? clone(row) : null;
    },
    async listNotificationsToProcess(now, limit) {
      await tick();
      return clone(
        appleNotifs
          .filter(
            (n) =>
              ((n.status === "received" || n.status === "failed") && (n.nextAttemptAt === null || n.nextAttemptAt.getTime() <= now.getTime())) ||
              (n.status === "processing" && n.lockedUntil !== null && n.lockedUntil.getTime() < now.getTime()),
          )
          .slice(0, limit),
      );
    },
    async listSubscriptionsToReconcile(expiredSince, limit) {
      await tick();
      return subscriptions
        .filter((x) => x.provider === "apple" && (ENTITLING.includes(x.status) || (x.updatedAt ?? x.createdAt).getTime() >= expiredSince.getTime()))
        .slice(0, limit)
        .flatMap((x) => (x.appleOriginalTransactionId && x.appleEnvironment ? [{ originalTransactionId: x.appleOriginalTransactionId, userId: x.userId, environment: x.appleEnvironment }] : []));
    },
    async listBindingsWithoutSubscription(limit) {
      await tick();
      return [...appleBindings.values()]
        .filter((b) => b.userId !== null && !subscriptions.some((x) => x.appleOriginalTransactionId === b.originalTransactionId))
        .slice(0, limit)
        .map((b) => ({ originalTransactionId: b.originalTransactionId, userId: b.userId, environment: b.environment }));
    },
    async listAppleTransactions(userId, cursor, limit) {
      await tick();
      return appleTxs
        .filter((t) => t.userId === userId && t.purchaseDate !== null)
        .filter((t) => {
          if (!cursor || !t.purchaseDate) return true;
          const at = t.purchaseDate.getTime();
          return at < cursor.sortAt.getTime() || (at === cursor.sortAt.getTime() && t.id < cursor.id);
        })
        .sort((a, b) => (b.purchaseDate?.getTime() ?? 0) - (a.purchaseDate?.getTime() ?? 0) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
        .slice(0, limit)
        .map((t) => ({ id: t.id, transactionId: t.transactionId, purchaseDate: t.purchaseDate, expiresDate: t.expiresDate, price: t.price, currency: t.currency, status: t.status, createdAt: t.createdAt }));
    },
    async insertAppleConsent(input) {
      await tick();
      if (input.ageDeclaration === "minor_under_19" && !input.guardianConsentId) throw new Error("23514 subscription_consents_minor_guardian_required");
      const row: ConsentRow = {
        id: nextId("sc"),
        consentedAt: input.consentedAt,
        userId: input.userId,
        termsVersion: input.termsVersion,
        refundPolicyVersion: input.refundPolicyVersion,
        shownAmount: input.shownAmount,
        shownInterval: input.shownInterval,
        shownNextBillingDate: null,
        // 운영 저장소와 같이 IP·브라우저 정보는 null로 넣는다(정책 2026-12 P1b).
        ip: null,
        userAgent: null,
        ageDeclaration: input.ageDeclaration,
        guardianConsentId: input.guardianConsentId,
        provider: "apple",
        shownDisplayPrice: input.shownDisplayPrice,
        appleProductId: input.appleProductId,
      };
      consents.push(row);
      return row.id;
    },
    async getLease(name) {
      await tick();
      const row = leases.get(name);
      return row ? { lastFinishedAt: row.lastFinishedAt, lastResult: row.lastResult ? clone(row.lastResult) : null } : null;
    },
  };

  // ── 20270203000000 Basic 즉시 중도해지·환불(RPC billing_user_terminate_and_refund·billing_record_first_paid_use와 같은 의미) ──
  const terminations: TerminationRow[] = [];
  function terminationView(term: TerminationRow, outcome: TerminateResult["outcome"]): TerminateResult {
    return {
      outcome,
      terminationId: term.id,
      requestedAt: term.requestedAt,
      totalAmount: term.totalAmount,
      basis: term.basis,
      remainingSeconds: term.remainingSeconds,
      cycleEnd: term.cycleEnd,
      subscriptionStatus: subscriptions.find((x) => x.id === term.subscriptionId)?.status ?? null,
      refunds: refunds
        .filter((r) => r.terminationId === term.id)
        .map((r) => ({ refundId: r.id, orderUuid: r.paymentOrderId, amount: r.amount, status: r.status, idempotencyKey: r.idempotencyKey, reason: r.reason, createdAt: r.createdAt })),
    };
  }
  const EMPTY_TERMINATION = { terminationId: null, requestedAt: null, totalAmount: 0, basis: null, remainingSeconds: 0, cycleEnd: null, subscriptionStatus: null, refunds: [] };
  function openCyclesOf(subscriptionId: string, now: Date): OrderRow[] {
    return orders
      .filter((o) => o.subscriptionId === subscriptionId && (o.status === "paid" || o.status === "partial_canceled") && o.periodEnd.getTime() > now.getTime())
      .sort((a, b) => a.periodStart.getTime() - b.periodStart.getTime());
  }
  const basicRefundRepo: BasicRefundRepository = {
    async listRefundCycles(subscriptionId, now) {
      await tick();
      return openCyclesOf(subscriptionId, now).map((o) => ({
        orderUuid: o.id,
        orderId: o.orderId,
        periodStart: o.periodStart,
        periodEnd: o.periodEnd,
        paidAt: o.paidAt,
        paidAmount: o.approvedAmount ?? o.amount,
        canceledAmount: o.canceledAmount,
        firstPaidUseAt: o.firstPaidUseAt ?? null,
      }));
    },
    async terminateAndRefund(userId, now, idempotencyKey) {
      await tick();
      if (idempotencyKey.length < 8 || idempotencyKey.length > 200) throw new Error("invalid idempotency key");
      const byKey = terminations.find((t) => t.idempotencyKey === idempotencyKey);
      if (byKey) return byKey.userId === userId ? terminationView(byKey, "existing") : { outcome: "key_conflict", ...EMPTY_TERMINATION };
      const sub = openSubOf(userId);
      if (!sub) {
        const latest = subscriptions.filter((x) => x.userId === userId).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
        const done = latest?.status === "refunded" && latest.cancelSource === "user_refund" ? terminations.find((t) => t.subscriptionId === latest.id) : undefined;
        return done ? terminationView(done, "already") : { outcome: "not_found", ...EMPTY_TERMINATION };
      }
      if (sub.provider !== "toss") return { outcome: "managed_by_app_store", ...EMPTY_TERMINATION };
      if (sub.status === "incomplete" || !sub.currentPeriodEnd || now.getTime() >= sub.currentPeriodEnd.getTime()) return { outcome: "not_cancellable", ...EMPTY_TERMINATION };
      const cycles = openCyclesOf(sub.id, now);
      if (cycles.length === 0) return { outcome: "no_paid_cycle", ...EMPTY_TERMINATION };
      const cycleIds = new Set(orders.filter((o) => o.subscriptionId === sub.id).map((o) => o.id));
      if (refunds.some((r) => cycleIds.has(r.paymentOrderId) && (r.status === "requested" || r.status === "unknown"))) return { outcome: "refund_in_progress", ...EMPTY_TERMINATION };
      const term: TerminationRow = { id: nextId("bt"), userId, subscriptionId: sub.id, idempotencyKey, requestedAt: now, totalAmount: 0, basis: "full_unused", remainingSeconds: 0, cycleEnd: null };
      terminations.push(term);
      for (const order of cycles) {
        const calc = computeCycleRefund(
          { periodStart: order.periodStart, periodEnd: order.periodEnd, paidAt: order.paidAt, paidAmount: order.approvedAmount ?? order.amount, canceledAmount: order.canceledAmount, firstPaidUseAt: order.firstPaidUseAt ?? null },
          now,
        );
        if (calc.basis === "prorated") term.basis = "prorated";
        term.remainingSeconds += calc.remainingSeconds;
        if (!term.cycleEnd || order.periodEnd > term.cycleEnd) term.cycleEnd = order.periodEnd;
        if (calc.amount > 0) {
          refunds.push({
            id: nextId("rf"),
            paymentOrderId: order.id,
            amount: calc.amount,
            reason: calc.basis === "full_unused" ? "7일 미사용 전액 환불(즉시 중도해지)" : "즉시 중도해지 잔여기간 환불",
            requestedBy: `user:${userId}`,
            entitlementAction: "none",
            idempotencyKey: `ur_${term.id}_${order.orderId}`,
            status: "requested",
            transactionKey: null,
            errorCode: null,
            createdAt: clock(),
            terminationId: term.id,
          });
          term.totalAmount += calc.amount;
        }
      }
      sub.status = "refunded";
      sub.refundedAt = now;
      sub.cancelRequestedAt = now;
      sub.cancelSource = "user_refund";
      sub.nextBillingAt = null;
      return terminationView(term, "created");
    },
    async recordFirstPaidUse(userId, now) {
      await tick();
      const subIds = new Set(subscriptions.filter((x) => x.userId === userId && x.provider === "toss" && ENTITLING.includes(x.status)).map((x) => x.id));
      const order = orders
        .filter((o) => subIds.has(o.subscriptionId) && (o.status === "paid" || o.status === "partial_canceled") && o.periodStart.getTime() <= now.getTime() && o.periodEnd.getTime() > now.getTime())
        .sort((a, b) => b.periodStart.getTime() - a.periodStart.getTime())[0];
      if (!order) return { recorded: false, periodEnd: null };
      const recorded = !order.firstPaidUseAt;
      if (recorded) order.firstPaidUseAt = now;
      return { recorded, periodEnd: order.periodEnd };
    },
  };

  /** 저장소 메서드 k번째 호출에서 1회 예외(QA inject 레시피, 계획 §7.2 ⑨·R4). */
  const injections = new Map<string, number>();
  const callCounts = new Map<string, number>();
  function instrument<T extends object>(target: T): T {
    for (const key of Object.keys(target)) {
      const original: unknown = (target as Record<string, unknown>)[key];
      if (typeof original !== "function") continue;
      (target as Record<string, unknown>)[key] = function (this: unknown, ...args: unknown[]): unknown {
        const count = (callCounts.get(key) ?? 0) + 1;
        callCounts.set(key, count);
        const nth = injections.get(key);
        if (nth !== undefined && count >= nth) {
          injections.delete(key);
          return Promise.reject(new Error(`injected ${key} failure`));
        }
        return (original as (...a: unknown[]) => unknown).apply(this ?? target, args);
      };
    }
    return target;
  }
  instrument(repo);
  instrument(opsRepo);
  instrument(appleRepo);
  instrument(basicRefundRepo);

  const entitlementRepo: BillingRepository = {
    getSettings: () => Promise.resolve(options.settings),
    async getTrialEndsAt(userId) {
      await tick();
      return profiles.get(userId)?.trialEndsAt ?? null;
    },
    async getOpenSubscriptions(userId) {
      await tick();
      return subscriptions
        .filter((s) => s.userId === userId && ENTITLING.includes(s.status))
        .map((s) => ({ provider: s.provider, status: s.status, currentPeriodEnd: s.currentPeriodEnd }));
    },
    async getLastPaidSubscription(userId) {
      await tick();
      let last: SubscriptionRow | null = null;
      for (const s of subscriptions) {
        if (s.userId !== userId || s.status === "incomplete" || !s.currentPeriodEnd) continue;
        if (!last?.currentPeriodEnd || s.currentPeriodEnd.getTime() > last.currentPeriodEnd.getTime()) last = s;
      }
      if (!last) return null;
      return {
        provider: last.provider,
        status: last.status,
        currentPeriodStart: last.currentPeriodStart,
        currentPeriodEnd: last.currentPeriodEnd,
        cancelSource: last.cancelSource,
        lastRenewalFailedAt: last.lastRenewalFailedAt,
        refundedAt: last.refundedAt,
        appleAutoRenew: last.appleAutoRenew ?? null,
      };
    },
  };

  return {
    repo,
    opsRepo,
    guardianRepo,
    creditGuardianHooks,
    entitlementRepo,
    appleRepo,
    basicRefundRepo,
    terminations: () => clone(terminations),
    /** 3A: DB 스위치 apple_iap_enabled(하네스 기본 열림)·plans.apple_product_id. */
    setAppleIapEnabled(value: boolean): void {
      appleState.iapEnabled = value;
    },
    setAppleProductId(value: string | null): void {
      appleState.productId = value;
    },
    appleBindings: () => clone([...appleBindings.values()]),
    appleTransactions: () => clone(appleTxs),
    appleNotifications: () => clone(appleNotifs),
    patchAppleBinding(otid: string, patch: Partial<AppleBindingRow>): void {
      const row = appleBindings.get(otid);
      if (row) Object.assign(row, patch);
    },
    patchAppleNotification(id: string, patch: Partial<AppleNotificationRow>): void {
      const row = appleNotifs.find((n) => n.id === id);
      if (row) Object.assign(row, patch);
    },
    patchSubscription(id: string, patch: Partial<SubscriptionRow>): void {
      const row = subscriptions.find((x) => x.id === id);
      if (row) Object.assign(row, patch);
    },
    /** 메서드 이름의 다음 k번째(1부터) 호출 1회를 실패시킨다. */
    inject(method: string, nth = 1): void {
      injections.set(method, (callCounts.get(method) ?? 0) + nth);
    },
    clearInjections(): void {
      injections.clear();
    },
    setOpsSettings(next: OpsSettings | null): void {
      opsSettings = next;
    },
    refunds: () => clone(refunds),
    webhooks: () => clone(webhooks),
    reports: () => clone([...reports.values()]),
    patchMethod(id: string, patch: Partial<MethodRow>): void {
      const row = methods.find((m) => m.id === id);
      if (row) Object.assign(row, patch);
    },
    patchWebhook(id: string, patch: Partial<WebhookRow>): void {
      const row = webhooks.find((w) => w.id === id);
      if (row) Object.assign(row, patch);
    },
    patchRefund(id: string, patch: Partial<RefundRow>): void {
      const row = refunds.find((r) => r.id === id);
      if (row) Object.assign(row, patch);
    },
    patchLease(name: string, patch: Partial<LeaseRow>): void {
      const row = leases.get(name) ?? { name, holder: null, lockedUntil: null, lastFinishedAt: null, lastResult: null };
      Object.assign(row, patch);
      leases.set(name, row);
    },
    leases: () => clone([...leases.values()]),
    addUser(userId: string, init: Partial<Omit<ProfileRow, "id">> & { nickname?: string | null; email?: string | null } = {}): void {
      profiles.set(userId, {
        id: userId,
        trialEndsAt: init.trialEndsAt ?? null,
        ageDeclaration: init.ageDeclaration ?? null,
        ageDeclaredAt: init.ageDeclaredAt ?? null,
        customerKey: init.customerKey ?? null,
      });
      students.set(userId, { nickname: init.nickname ?? null, email: init.email ?? null });
    },
    addSubscription(row: Partial<SubscriptionRow> & Pick<SubscriptionRow, "userId" | "provider" | "status">): SubscriptionRow {
      if (OPEN_SUB.includes(row.status) && row.userId !== null && openSubOf(row.userId)) throw new UniqueViolation("subscriptions_one_open_per_user");
      const full: SubscriptionRow = {
        id: nextId("sub"),
        planId: "basic_monthly",
        billingMethodId: null,
        currentPeriodEnd: null,
        billingAnchorDay: null,
        currentPeriodStart: null,
        nextBillingAt: null,
        cancelRequestedAt: null,
        cancelSource: null,
        lastRenewalFailedAt: null,
        refundedAt: null,
        createdAt: clock(),
        ...row,
      };
      subscriptions.push(full);
      return full;
    },
    failNext,
    setCheckoutSettings(next: CheckoutSettings | null): void {
      checkoutSettings = next;
    },
    get settingsReads(): number {
      return settingsReads;
    },
    profile: (userId: string) => clone(profiles.get(userId) ?? null),
    subscriptions: () => clone(subscriptions),
    methods: () => clone(methods),
    orders: () => clone(orders),
    attempts: () => clone(attempts),
    consents: () => clone(consents),
    sessions: () => clone(sessions),
    guardians: () => clone(guardians),
    /**
     * 회원 탈퇴(auth.users 삭제) 흉내: FK `on delete set null`처럼 구독·주문·카드·결제 세션의 userId를 null로, profiles는 cascade로 지운다.
     * 환불·주문 기록은 그대로 남는다(법정 보관). 보호자 동의는 공개 링크에서 없는 것으로 본다(운영 저장소 findOne과 같다).
     */
    deleteUser(userId: string): void {
      deletedUsers.add(userId);
      for (const row of subscriptions) if (row.userId === userId) row.userId = null;
      for (const row of orders) if (row.userId === userId) row.userId = null;
      for (const row of methods) if (row.userId === userId) row.userId = null;
      for (const row of sessions) if (row.userId === userId) row.userId = null;
      profiles.delete(userId);
      students.delete(userId);
    },
    /** 행을 직접 바꾼다(시나리오 준비용, 제약 검사 없음). */
    patchOrder(id: string, patch: Partial<OrderRow>): void {
      const row = orders.find((o) => o.id === id);
      if (row) Object.assign(row, patch);
    },
    patchSession(id: string, patch: Partial<CheckoutSessionRecord>): void {
      const row = sessions.find((s) => s.id === id);
      if (row) Object.assign(row, patch);
    },
    patchGuardian(id: string, patch: Partial<GuardianRow>): void {
      const row = guardians.find((g) => g.id === id);
      if (row) Object.assign(row, patch);
    },
  };
}

export type InMemoryBillingStore = ReturnType<typeof createInMemoryBillingStore>;
