/**
 * 테스트 전용 메모리 결제 저장소. **실제 Supabase에 연결하지 않는다.**
 * `20261124000000_billing_phase1_schema.sql` + `20261201000000_billing_phase2_schema.sql`의 제약과 RPC 의미를 흉내 낸다:
 * - subscriptions_one_open_per_user, payment_orders_one_inflight_per_user(F3), payment_orders (subscription_id, period_start) unique,
 *   billing_checkout_sessions_one_open_per_user, auth_key_hash unique, guardian_consents_one_pending_per_user → 23505
 * - billing_apply_initial_payment / billing_mark_payment_failed / billing_guardian_decide / billing_guardian_revoke
 * 1단계 판정용 `BillingRepository`도 같은 데이터로 제공한다(status·canUseAi 확인용).
 * 모든 메서드는 한 번 이상 await를 거쳐 실제 비동기 경합(동시 요청)을 흉내 낸다.
 */
import type { AgeDeclaration, SubscriptionStatus } from "shared-types";
import type { BillingSettings } from "../modules/billing/billingSettings";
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
  GuardianConsentRecord,
  GuardianConsentRepository,
  StudentInfo,
} from "../infrastructure/persistence/guardianConsentRepository";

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
}

interface GuardianRow extends GuardianConsentRecord {
  revokeTokenHash: string | null;
  decidedIp: string | null;
}

class UniqueViolation extends Error {
  readonly code = "23505";
}

const OPEN_SUB: readonly SubscriptionStatus[] = ["incomplete", "active", "cancel_scheduled", "past_due"];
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
  return `${prefix.padEnd(8, "0").slice(0, 8)}-0000-4000-8000-${hex}`;
}

export function createInMemoryBillingStore(options: InMemoryBillingOptions) {
  const { clock } = options;
  const plans: PlanRecord[] = [options.plan ?? { id: "basic_monthly", name: "Basic", currency: "KRW", amount: 27000, interval: "month", isActive: true }];
  const profiles = new Map<string, ProfileRow>();
  const students = new Map<string, StudentInfo>();
  const subscriptions: SubscriptionRow[] = [];
  const methods: BillingMethodRecord[] = [];
  const orders: PaymentOrderRecord[] = [];
  const attempts: AttemptRow[] = [];
  const consents: ConsentRow[] = [];
  const sessions: CheckoutSessionRecord[] = [];
  const guardians: GuardianRow[] = [];
  let checkoutSettings = options.checkoutSettings;
  /** 다음 1회 호출을 실패시키는 장애 주입(테스트용). */
  const failNext = { createIncompleteSubscription: false, applyInitialPayment: false, updateSession: false };
  let settingsReads = 0;

  function openSubOf(userId: string): SubscriptionRow | undefined {
    return subscriptions.find((s) => s.userId === userId && OPEN_SUB.includes(s.status));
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
      const row: BillingMethodRecord = { id: nextId("bm"), status: "active", ...input };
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
        orders.some((o) => o.subscriptionId === input.subscriptionId && o.periodStart.getTime() === input.periodStart.getTime()) ||
        orders.some((o) => o.orderId === input.orderId);
      if (conflict) return { conflict: true };
      const row: PaymentOrderRecord = { id: nextId("po"), status: "pending", createdAt: clock(), ...input };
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
        ip: input.ip,
        userAgent: input.userAgent,
        ageDeclaration: input.ageDeclaration,
        guardianConsentId: input.guardianConsentId,
      };
      consents.push(row);
      return row.id;
    },
    async getLatestConsent(userId) {
      await tick();
      const row = [...consents].reverse().find((c) => c.userId === userId);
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

  const guardianRepo: GuardianConsentRepository = {
    async getLatest(userId) {
      await tick();
      const rows = guardians.filter((g) => g.userId === userId);
      const row = rows[rows.length - 1];
      return row ? clone(row) : null;
    },
    async findPending(userId) {
      await tick();
      const row = guardians.find((g) => g.userId === userId && g.status === "pending");
      return row ? clone(row) : null;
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
            g.shownInterval === condition.interval,
        );
      return row ? clone(row) : null;
    },
    async insertPending(input) {
      await tick();
      if (guardians.some((g) => g.userId === input.userId && g.status === "pending")) return { conflict: true };
      const row: GuardianRow = {
        ...input,
        status: "pending",
        decidedAt: null,
        revokedAt: null,
        lastSentAt: null,
        nameAttempts: 0,
        revokeTokenHash: null,
        decidedIp: null,
      };
      guardians.push(row);
      return { record: clone(row) };
    },
    async updatePending(id, patch) {
      await tick();
      const row = guardians.find((g) => g.id === id && g.status === "pending");
      if (!row) return null;
      Object.assign(row, { ...patch, nameAttempts: 0 });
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
      if (row) row.status = "expired";
    },
    async findByTokenHash(tokenHash) {
      await tick();
      const row = guardians.find((g) => g.tokenHash === tokenHash);
      return row ? clone(row) : null;
    },
    async findByRevokeHash(revokeHash) {
      await tick();
      const row = guardians.find((g) => g.revokeTokenHash === revokeHash);
      return row ? clone(row) : null;
    },
    async recordNameMismatch(id, maxAttempts) {
      await tick();
      // RPC와 같이 원자적 증가(읽기·쓰기 사이에 await 없음).
      const row = guardians.find((g) => g.id === id && g.status === "pending");
      if (!row) return null;
      row.nameAttempts += 1;
      if (row.nameAttempts >= maxAttempts) row.status = "expired";
      return row.nameAttempts;
    },
    async decide(input) {
      await tick();
      const row = guardians.find((g) => g.tokenHash === input.tokenHash);
      if (!row || row.status !== "pending" || row.tokenExpiresAt.getTime() <= clock().getTime()) {
        return { applied: false, status: row?.status ?? null };
      }
      row.status = input.decision === "approve" ? "approved" : "declined";
      row.decidedAt = clock();
      row.decidedIp = input.ip;
      row.revokeTokenHash = input.decision === "approve" ? input.revokeHash : null;
      return { applied: true, status: row.status };
    },
    async revoke(revokeHash) {
      await tick();
      const row = guardians.find((g) => g.revokeTokenHash === revokeHash);
      if (!row || row.status !== "approved") {
        return { applied: false, status: row?.status ?? null, provider: null, subscriptionStatus: null, currentPeriodEnd: null };
      }
      row.status = "revoked";
      row.revokedAt = clock();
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
  };

  return {
    repo,
    guardianRepo,
    entitlementRepo,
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
      if (OPEN_SUB.includes(row.status) && openSubOf(row.userId)) throw new UniqueViolation("subscriptions_one_open_per_user");
      const full: SubscriptionRow = {
        id: nextId("sub"),
        planId: "basic_monthly",
        billingMethodId: null,
        currentPeriodEnd: null,
        billingAnchorDay: null,
        currentPeriodStart: null,
        nextBillingAt: null,
        cancelRequestedAt: null,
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
    /** 행을 직접 바꾼다(시나리오 준비용, 제약 검사 없음). */
    patchOrder(id: string, patch: Partial<PaymentOrderRecord>): void {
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
