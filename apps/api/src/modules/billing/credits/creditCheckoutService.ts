import { randomBytes } from "node:crypto";
import type { Request } from "express";
import type {
  CreditBalanceSummary,
  CreditCheckoutAbortRequest,
  CreditCheckoutAbortResponse,
  CreditCheckoutBlocker,
  CreditCheckoutConfirmRequest,
  CreditCheckoutPreviewOpen,
  CreditCheckoutResult,
  CreditCheckoutStartRequest,
  CreditCheckoutStartResponse,
  CreditConditionsChangedDetails,
  CreditOrderStatusResponse,
} from "shared-types";
import { CONSENT_CUTOVER_AT, findConsentDocument, TERMS_V1_2_DOCUMENT_VERSION } from "validation";
import type { BillingCheckoutRepository } from "../../../infrastructure/persistence/billingCheckoutRepository";
import type { CreditOrderRecord, CreditOrderRepository } from "../../../infrastructure/persistence/creditOrderRepository";
import type { CreditPackRecord, CreditRepository } from "../../../infrastructure/persistence/creditRepository";
import {
  isDefinitiveChargeFailure,
  isTossCredentialError,
  TossApiError,
  TossNetworkError,
  type TossPayment,
} from "../../../infrastructure/payments/toss/tossClient";
import { confirmIdempotencyKey, type TossPaymentClient, type TossPaymentClientFactory } from "../../../infrastructure/payments/toss/tossPaymentClient";
import { AppError } from "../../../shared/errors/AppError";
import type { AuthenticatedUser } from "../../../shared/types/auth-user";
import { NOOP_BILLING_CONSENT_RECORDER, type BillingConsentRecorder } from "../billingConsentEvents";
import type { CreditGuardianConsents } from "./creditGuardianConsents";
import { evaluateCheckoutSettings, type CheckoutSettings, type OpenCheckoutSettings } from "../checkoutAvailability";
import type { EntitlementService } from "../getEntitlement";
import { maskForLog } from "../maskers";
import type { MinorPaymentPolicy } from "../minorPaymentPolicy";
import { billingAlert } from "../opsAlert";
import type { CreditPaymentConfig, CreditPaymentConfigResult, CreditPaymentClosedReason } from "./creditPaymentConfig";
import type { CreditSettings } from "./creditSettings";
import { CREDIT_PAYMENT_FAILED_MESSAGE, CREDIT_STALE_CONFIRMING_MS, isPaidLike, type CreditSettlement, type CreditSettleResult } from "./creditSettlement";

/**
 * 선불 크레딧 충전 결제(C2, L1 §6B.6, docs/API_SPEC.md "선불 크레딧 C2"). 토스 일반결제(결제창 → `/v1/payments/confirm`).
 *
 * 열림(기본 닫힘): `credits_enabled` + 약관 v1.2 시행(Basic과 같은 `checkout_opens_at`·약관·환불 버전) + `credit_refund_notice` +
 * 일반결제 키(`creditPaymentConfig`). 하나라도 없으면 preview는 `{ available: false }`, 나머지는 `403 credits_disabled`.
 *
 * 이중 지급 방지:
 * 1. 주문 생성은 사용자별 advisory 잠금(RPC `credit_order_create`) — 승인 중 주문이 있으면 새로 만들지 않는다.
 * 2. 승인은 `pending → confirming` CAS(RPC `credit_order_begin_confirm`)를 이긴 요청 하나만 토스를 부른다. 진 요청은 잠시 기다렸다 같은 결과.
 * 3. 토스 승인 Idempotency-Key = `cf_{orderId}`. 응답 유실(타임아웃·5xx·409·429·처리됐을 수 있음)은 unknown → orderId 조회로만 확정(다시 승인 안 함).
 * 4. 지급은 RPC `credit_order_apply_paid` 한 번(주문 paid + lot + 원장, 멱등).
 * 금액(`amount`)이 주문과 다르면 400이고 토스를 부르지 않는다. 금액·크레딧은 항상 `credit_packs`(요청 본문 값은 비교에만 쓴다).
 *
 * 만 19세 미만(L1 §6B.8, 2026-12-25): 정책(`minorPaymentPolicy` credits)이 닫혀 있으면 `403 guardian_consent_required`
 * (`details.reason = "guardian_verification_unavailable"`). 열려 있으면 충전 1건마다 본인확인을 거친 보호자 동의가 필요하다 —
 * start가 조건이 같은 동의를 주문에 묶고, 승인 직전 RPC `credit_order_begin_confirm`이 잠금 안에서 다시 확인하고 사용 처리한다.
 * 그사이 철회됐으면 주문을 닫고 토스를 부르지 않는다.
 */

export type CreditClosedReason = "credits_disabled" | "terms_not_open" | "refund_notice_missing" | "settings_unavailable" | CreditPaymentClosedReason;

export interface OpenCreditGate {
  open: true;
  /** 토스 심사 계정용 테스트 모드로 열렸다(`CREDITS_REVIEW_USER_IDS`). 일반 회원에게는 항상 false. */
  review: boolean;
  config: CreditPaymentConfig;
  settings: CreditSettings;
  checkout: OpenCheckoutSettings;
  refundNotice: string;
  pricingVersion: string;
}

export type CreditGate = OpenCreditGate | { open: false; reason: CreditClosedReason };

export interface CreditGateService {
  /** userId: 요청한 사용자. 심사 계정 판정에만 쓴다. */
  check(userId: string): Promise<CreditGate>;
}

/** 심사 모드에서 DB 값이 비어 있을 때 쓰는 기본값(약관 v1.2, L1 §7.3 D-C5 기본 문구). */
export const REVIEW_TERMS_VERSION = "v1.2";
export const DEFAULT_CREDIT_REFUND_NOTICE = "충전일부터 7일 안에 하나도 쓰지 않았다면 전액 환불돼요. 그 뒤에도 충전일부터 1년 안에는 남은 유상 크레딧을 수수료 없이 환불받을 수 있어요.";

/** 차감 조건 버전: 문제당 차감액·1크레딧 단가. 바뀌면 화면에 보여 준 값과 달라져 start가 409를 낸다(POLICY §3). */
export function creditPricingVersion(settings: Pick<CreditSettings, "creditsPerProblem" | "wonPerCredit">): string {
  return `cpp${settings.creditsPerProblem}-wpc${settings.wonPerCredit}`;
}

export interface CreditGateDeps {
  paymentConfig: CreditPaymentConfigResult;
  credits: Pick<CreditRepository, "getCreditSettings">;
  orders: Pick<CreditOrderRepository, "getRefundNotice">;
  loadCheckoutSettings: () => Promise<CheckoutSettings | null>;
  clock: () => Date;
  /** 토스 가맹 심사 계정(`CREDITS_REVIEW_USER_IDS`). 테스트 키일 때만 이 계정들에게 연다. */
  reviewUserIds?: readonly string[];
}

function nonEmpty(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
}

/**
 * 충전 열림 판정. 일반 회원: `credits_enabled` + 약관 시행 + 환불 요약 + 일반결제 키가 모두 있어야 열린다.
 * 심사 계정(테스트 키일 때만): 위 조건 중 DB 쪽(`credits_enabled`·약관 시행 시각·환불 요약)이 없어도 연다. 빈 값은 약관 v1.2 기본값으로 채운다.
 * 테스트 키는 실제로 청구하지 않으므로, 이 예외는 목록에 있는 계정에만 적용되고 라이브 키에서는 꺼진다.
 */
export function createCreditGate({ paymentConfig, credits, orders, loadCheckoutSettings, clock, reviewUserIds = [] }: CreditGateDeps): CreditGateService {
  const reviewers = new Set(reviewUserIds);
  return {
    async check(userId) {
      // env(키) 쪽이 닫혀 있으면 DB를 읽지 않는다.
      if (!paymentConfig.ok) return { open: false, reason: paymentConfig.reason };
      const isReviewer = paymentConfig.config.mode === "test" && reviewers.has(userId);
      try {
        const settings = await credits.getCreditSettings();
        const now = clock();
        const rawCheckout = await loadCheckoutSettings();
        const checkout = evaluateCheckoutSettings(now, rawCheckout);
        const refundNotice = await orders.getRefundNotice();
        const pricingVersion = creditPricingVersion(settings);
        if (settings.enabled && checkout.ok && refundNotice) {
          return { open: true, review: false, config: paymentConfig.config, settings, checkout: checkout.settings, refundNotice, pricingVersion };
        }
        if (isReviewer) {
          const paidTermsVersion = nonEmpty(rawCheckout?.paidTermsVersion) ?? REVIEW_TERMS_VERSION;
          const reviewCheckout = checkout.ok
            ? checkout.settings
            : {
                checkoutOpensAt: now,
                paidTermsVersion,
                refundPolicyVersion: nonEmpty(rawCheckout?.refundPolicyVersion) ?? paidTermsVersion,
                refundNotice: nonEmpty(rawCheckout?.refundNotice) ?? DEFAULT_CREDIT_REFUND_NOTICE,
                refundPolicyUrl: nonEmpty(rawCheckout?.refundPolicyUrl),
              };
          console.info(`[creditCheckout] 심사 계정에 테스트 모드로 충전을 엽니다(user ${maskForLog(userId)})`);
          return {
            open: true,
            review: true,
            config: paymentConfig.config,
            settings,
            checkout: reviewCheckout,
            refundNotice: refundNotice ?? DEFAULT_CREDIT_REFUND_NOTICE,
            pricingVersion,
          };
        }
        if (!settings.enabled) return { open: false, reason: "credits_disabled" };
        if (!checkout.ok) return { open: false, reason: "terms_not_open" };
        return { open: false, reason: "refund_notice_missing" };
      } catch (error) {
        console.error("[creditCheckout] 충전 열림 판정 실패 — 닫힘으로 봅니다", error instanceof Error ? error.message : "unknown");
        return { open: false, reason: "settings_unavailable" };
      }
    },
  };
}

const gates = new WeakMap<Request, OpenCreditGate>();

export function setRequestCreditGate(req: Request, gate: OpenCreditGate): void {
  gates.set(req, gate);
}

export function requireCreditGate(req: Request): OpenCreditGate {
  const gate = gates.get(req);
  if (!gate) throw creditsDisabledError();
  return gate;
}

export function creditsDisabledError(): AppError {
  return new AppError("credits_disabled", "지금은 크레딧을 충전할 수 없어요.", 403);
}

/** 결제 전 필수 고지(초안 — 최종 문구는 오너·법무 확인, POLICY §2.2 차감 순서와 같은 뜻). 순서 그대로 표시한다. */
export const CREDIT_CHECKOUT_NOTICES: readonly string[] = [
  "먼저 충전한 크레딧부터 써요. 한 번 충전한 크레딧 안에서는 유상 크레딧을 먼저, 그 충전의 보너스 크레딧을 다음에 써요.",
  "크레딧은 충전한 날부터 1년 동안 쓸 수 있어요. 1년이 지나면 그 충전에서 남은 크레딧은 사라지고 환불도 받을 수 없어요.",
  "보너스 크레딧은 현금으로 환불되지 않아요.",
  "만 19세 미만이면 보호자 동의가 있어야 충전할 수 있어요.",
];
/** Basic·체험·무료 운영 중일 때만(D-C7). 초안. */
export const CREDIT_NO_CHARGE_NOTICE = "Basic·체험·무료 운영 중에는 크레딧이 차감되지 않아요. 끝난 뒤 남은 크레딧을 이어서 써요.";
export const DEFAULT_CREDIT_REFUND_POLICY_URL = "/terms-v1.2.html#refund";
export const CREDIT_SUCCESS_PATH = "/billing/credits/success";
export const CREDIT_FAIL_PATH = "/billing/credits/fail";
export const CREDIT_CONFIRM_WAIT_MS = 10_000;
export const CREDIT_CONFIRM_POLL_MS = 1_000;

const CREDIT_PURCHASE_DOCUMENT = findConsentDocument("credit_purchase", TERMS_V1_2_DOCUMENT_VERSION);
const CONSENT_CUTOVER_MS = Date.parse(CONSENT_CUTOVER_AT);
/** 토스 응답 중 "이미 승인됐을 수 있음" — 조회로 확정한다. */
const CONFIRM_MAYBE_DONE: ReadonlySet<string> = new Set(["ALREADY_PROCESSED_PAYMENT"]);

/** `cr_` + 32hex(35자). 주문마다 고유. */
export function generateCreditOrderId(): string {
  return `cr_${randomBytes(16).toString("hex")}`;
}

export function creditOrderName(pack: Pick<CreditPackRecord, "name">): string {
  return `수풀잉 ${pack.name}`;
}

export interface CreditCheckoutDeps {
  credits: Pick<CreditRepository, "getBalanceDetail" | "listActivePacks">;
  orders: CreditOrderRepository;
  profiles: Pick<BillingCheckoutRepository, "getProfile" | "ensureCustomerKey">;
  entitlement: EntitlementService;
  paymentFactory: TossPaymentClientFactory;
  settlement: CreditSettlement;
  minorPayment: MinorPaymentPolicy;
  guardianConsents: CreditGuardianConsents;
  consentEvents?: BillingConsentRecorder;
  clock: () => Date;
  sleep?: (ms: number) => Promise<void>;
  confirmWaitMs?: number;
  confirmPollMs?: number;
}

export interface CreditCheckoutService {
  preview(user: AuthenticatedUser, gate: OpenCreditGate): Promise<CreditCheckoutPreviewOpen>;
  start(user: AuthenticatedUser, gate: OpenCreditGate, input: CreditCheckoutStartRequest): Promise<CreditCheckoutStartResponse>;
  confirm(user: AuthenticatedUser, gate: OpenCreditGate, input: CreditCheckoutConfirmRequest): Promise<CreditCheckoutResult>;
  abort(user: AuthenticatedUser, input: CreditCheckoutAbortRequest): Promise<CreditCheckoutAbortResponse>;
  getOrder(user: AuthenticatedUser, gate: OpenCreditGate, orderId: string): Promise<CreditOrderStatusResponse>;
}

function problemsFor(totalCredits: number, creditsPerProblem: number): number {
  return creditsPerProblem > 0 ? Math.floor(totalCredits / creditsPerProblem) : 0;
}

function orderNotFound(): AppError {
  return new AppError("credit_order_not_found", "충전 주문을 찾지 못했어요.", 404);
}

export function createCreditCheckoutService(deps: CreditCheckoutDeps): CreditCheckoutService {
  const { credits, orders, profiles, entitlement, paymentFactory, settlement, minorPayment, guardianConsents, clock } = deps;
  const consentEvents = deps.consentEvents ?? NOOP_BILLING_CONSENT_RECORDER;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const confirmWaitMs = deps.confirmWaitMs ?? CREDIT_CONFIRM_WAIT_MS;
  const confirmPollMs = deps.confirmPollMs ?? CREDIT_CONFIRM_POLL_MS;

  async function balanceOf(userId: string): Promise<CreditBalanceSummary> {
    const detail = await credits.getBalanceDetail(userId);
    return { balance: detail.balance, paidBalance: detail.paid, bonusBalance: detail.bonus };
  }

  function notPayable(status: CreditOrderRecord["status"], reason?: string): AppError {
    return new AppError("credit_order_not_payable", "이 충전 주문은 결제할 수 없어요. 충전을 처음부터 다시 진행해 주세요.", 409, { status, ...(reason ? { reason } : {}) });
  }

  /** confirm 결과. 지급 뒤 환불된 주문(canceled·partial_canceled)은 succeeded가 아니다 — 409 credit_order_not_payable. */
  async function resultFor(order: CreditOrderRecord): Promise<CreditCheckoutResult> {
    if (order.status === "canceled" || order.status === "partial_canceled") throw notPayable(order.status);
    if (order.status === "paid") {
      return {
        outcome: "succeeded",
        order: { orderId: order.orderId, amount: order.amount, credits: order.paidCredits, bonusCredits: order.bonusCredits },
        balance: order.userId ? await balanceOf(order.userId) : { balance: 0, paidBalance: 0, bonusBalance: 0 },
      };
    }
    if (order.status === "failed" || order.status === "expired") {
      return { outcome: "payment_failed", failure: { code: order.failureCode ?? "PAYMENT_FAILED", message: order.failureMessage ?? CREDIT_PAYMENT_FAILED_MESSAGE } };
    }
    return { outcome: "processing" };
  }

  async function fromSettle(result: CreditSettleResult): Promise<CreditCheckoutResult> {
    if (result.type === "failed") return { outcome: "payment_failed", failure: result.failure };
    return resultFor(result.order);
  }

  function guardianConsentRequired(): AppError {
    return new AppError("guardian_consent_required", "이 충전에 쓸 수 있는 보호자 동의가 없어요. 보호자에게 동의를 요청해 주세요.", 403);
  }

  async function noChargeNotice(user: AuthenticatedUser): Promise<string | null> {
    try {
      const { decision } = await entitlement.getEntitlement(user);
      return decision.state === "basic_active" || decision.state === "open_promo" || decision.state === "trial" ? CREDIT_NO_CHARGE_NOTICE : null;
    } catch (error) {
      console.error("[creditCheckout] 이용 권한 조회 실패 — 미차감 안내를 생략합니다", error instanceof Error ? error.message : "unknown");
      return null;
    }
  }

  async function recordConsent(userId: string, order: CreditOrderRecord): Promise<void> {
    if (clock().getTime() < CONSENT_CUTOVER_MS) return;
    await consentEvents.record(
      {
        subjectUserId: userId,
        actorType: "self",
        consentType: "credit_purchase",
        documentVersion: TERMS_V1_2_DOCUMENT_VERSION,
        documentRef: CREDIT_PURCHASE_DOCUMENT?.ref ?? null,
        scope: { orderId: order.orderId, packId: order.packId, amount: order.amount, credits: order.paidCredits, bonusCredits: order.bonusCredits },
        action: "agree",
        linkedOrderId: order.orderId,
        retentionClass: CREDIT_PURCHASE_DOCUMENT?.retentionClass ?? "transaction_5y",
        idempotencyKey: `credit:${order.orderId}`,
      },
      { userId, step: "credit_checkout_start" },
    );
  }

  /** 다른 요청이 승인 중(confirming)이면 잠시 기다렸다 결과를 본다. 오래 멈춘 confirming·unknown은 조회로만 정리한다. */
  async function waitOrSettle(toss: TossPaymentClient, order: CreditOrderRecord): Promise<CreditCheckoutResult> {
    let current = order;
    const deadline = clock().getTime() + confirmWaitMs;
    for (;;) {
      if (current.status !== "confirming") break;
      const startedAt = (current.confirmStartedAt ?? current.updatedAt).getTime();
      if (clock().getTime() - startedAt > CREDIT_STALE_CONFIRMING_MS) {
        await orders.markUnknown(current.orderId, "STALE_CONFIRMING");
        return fromSettle(await settlement.lookup(toss, { ...current, status: "unknown" }));
      }
      if (clock().getTime() >= deadline) return { outcome: "processing" };
      await sleep(confirmPollMs);
      const reloaded = await orders.getOrder(current.orderId);
      if (!reloaded) return { outcome: "processing" };
      current = reloaded;
    }
    if (current.status === "unknown") return fromSettle(await settlement.lookup(toss, current));
    return resultFor(current);
  }

  async function runConfirm(toss: TossPaymentClient, order: CreditOrderRecord, paymentKey: string): Promise<CreditCheckoutResult> {
    let payment: TossPayment;
    try {
      payment = await toss.confirmPayment({
        paymentKey,
        orderId: order.orderId,
        amount: order.amount,
        idempotencyKey: order.idempotencyKey || confirmIdempotencyKey(order.orderId),
      });
    } catch (error) {
      if (error instanceof TossApiError) {
        if (isTossCredentialError(error)) {
          await orders.markFailed(order.orderId, error.code, "결제 서비스 설정 오류", ["confirming"]);
          console.error(`[creditCheckout] 토스 일반결제 키 오류(${error.status} ${error.code}) — 결제는 일어나지 않았습니다`);
          throw new AppError("billing_provider_error", "결제 서비스에 일시적인 문제가 있어요. 잠시 후 다시 시도해 주세요.", 502);
        }
        if (error.code === "NOT_FOUND_PAYMENT_SESSION" || (isDefinitiveChargeFailure(error) && !CONFIRM_MAYBE_DONE.has(error.code))) {
          const marked = await orders.markFailed(order.orderId, error.code, error.message, ["confirming"]);
          if (marked.outcome !== "not_found" && marked.order.status === "failed") {
            return { outcome: "payment_failed", failure: { code: error.code, message: error.message } };
          }
          return marked.outcome === "not_found" ? { outcome: "processing" } : resultFor(marked.order);
        }
      } else if (!(error instanceof TossNetworkError)) {
        // 예상 밖 오류: 토스에 닿았을 수 있다 — 다시 승인하지 않도록 unknown으로 두고 던진다(tick이 조회로 정리).
        try {
          await orders.markUnknown(order.orderId, "INTERNAL");
        } catch (markError) {
          console.error(`[creditCheckout] unknown 표시 실패(order ${order.orderId})`, markError instanceof Error ? markError.message : "unknown");
        }
        throw error;
      }
      // 응답 유실·처리 중·5xx: 결제됐는지 모른다 → unknown, 조회 1회(다시 승인하지 않는다).
      const code = error instanceof TossApiError ? error.code : error instanceof TossNetworkError ? error.kind : "unknown";
      const marked = await orders.markUnknown(order.orderId, code);
      const current = marked.outcome === "not_found" ? order : marked.order;
      return fromSettle(await settlement.lookup(toss, current));
    }
    try {
      return await fromSettle(await settlement.applyPayment(order, payment, toss));
    } catch (error) {
      // 승인은 됐는데 지급 RPC가 실패했다 — unknown으로 두면 tick이 조회해 지급한다(지급은 1회).
      try {
        await orders.markUnknown(order.orderId, "APPLY_FAILED");
      } catch {
        // 무시: confirming 고착은 2분 뒤 조회로 정리된다.
      }
      billingAlert("paid_unapplied", { orderId: order.orderId, code: "apply_failed", detail: "충전 승인 뒤 지급 RPC 실패 — tick이 조회로 다시 지급" });
      throw error;
    }
  }

  return {
    async preview(user, gate) {
      const [balance, packs, profile, inflight, notice] = await Promise.all([
        balanceOf(user.id),
        credits.listActivePacks(),
        profiles.getProfile(user.id),
        orders.findInflightOrder(user.id),
        // 심사 계정은 무료 운영 중에도 차감된다(getEntitlement `creditReview`) — "차감되지 않아요" 안내는 사실과 달라 뺀다.
        gate.review ? Promise.resolve(null) : noChargeNotice(user),
      ]);
      const age = profile?.ageDeclaredAt ? profile.ageDeclaration : null;
      const minor = age === "minor_under_19";
      const guardian = minor && minorPayment.isMinorPaymentOpen() ? await guardianConsents.current(user.id, packs, gate.pricingVersion) : null;
      let blocker: CreditCheckoutBlocker | null = null;
      if (!age) blocker = "age_declaration_required";
      else if (minor && !guardian) blocker = "guardian_verification_unavailable";
      else if (inflight) blocker = "credit_payment_in_progress";
      else if (guardian?.status === "pending") blocker = "guardian_pending";
      else if (guardian && guardian.approvals.length === 0) blocker = "guardian_consent_required";
      const { creditsPerProblem, wonPerCredit } = gate.settings;
      return {
        available: true,
        blocker,
        ageDeclaration: age,
        guardian,
        minorPurchaseOpen: minorPayment.isMinorPaymentOpen(),
        balance: { ...balance, problems: problemsFor(balance.balance, creditsPerProblem) },
        creditsPerProblem,
        wonPerCredit,
        packs: packs.map((pack) => {
          const totalCredits = pack.credits + pack.bonusCredits;
          return {
            id: pack.id,
            name: pack.name,
            amount: pack.amount,
            credits: pack.credits,
            bonusCredits: pack.bonusCredits,
            totalCredits,
            problems: problemsFor(totalCredits, creditsPerProblem),
          };
        }),
        notices: [...CREDIT_CHECKOUT_NOTICES],
        creditRefundNotice: gate.refundNotice,
        refundPolicyUrl: gate.checkout.refundPolicyUrl ?? DEFAULT_CREDIT_REFUND_POLICY_URL,
        noChargeNotice: notice,
        termsVersion: gate.checkout.paidTermsVersion,
        refundPolicyVersion: gate.checkout.refundPolicyVersion,
        pricingVersion: gate.pricingVersion,
      };
    },

    async start(user, gate, input) {
      const pack = (await credits.listActivePacks()).find((p) => p.id === input.packId);
      if (!pack) throw new AppError("credit_pack_not_found", "충전권을 찾지 못했어요.", 404);
      const profile = await profiles.getProfile(user.id);
      if (!profile?.ageDeclaration || !profile.ageDeclaredAt) {
        throw new AppError("age_declaration_required", "만 19세 이상인지 먼저 알려 주세요.", 409);
      }
      minorPayment.assertMinorPaymentOpen(profile.ageDeclaration);
      const current: CreditConditionsChangedDetails = {
        packId: pack.id,
        amount: pack.amount,
        credits: pack.credits + pack.bonusCredits,
        creditsPerProblem: gate.settings.creditsPerProblem,
        termsVersion: gate.checkout.paidTermsVersion,
        pricingVersion: gate.pricingVersion,
      };
      if (
        input.shownAmount !== current.amount ||
        input.shownCredits !== current.credits ||
        input.shownCreditsPerProblem !== current.creditsPerProblem ||
        input.shownTermsVersion !== current.termsVersion ||
        input.shownPricingVersion !== current.pricingVersion
      ) {
        throw new AppError("credit_conditions_changed", "충전 조건이 바뀌었어요. 바뀐 내용을 확인한 뒤 다시 결제해 주세요.", 409, current);
      }
      const guardianConsent = profile.ageDeclaration === "minor_under_19" ? await guardianConsents.findUsable(user.id, pack, gate.pricingVersion) : null;
      if (profile.ageDeclaration === "minor_under_19" && !guardianConsent) throw guardianConsentRequired();
      const customerKey = profile.customerKey ?? (await profiles.ensureCustomerKey(user.id));
      const created = await orders.createOrder({
        userId: user.id,
        packId: pack.id,
        orderId: generateCreditOrderId(),
        tossMode: gate.config.mode,
        pricingVersion: gate.pricingVersion,
        termsVersion: gate.checkout.paidTermsVersion,
        refundPolicyVersion: gate.checkout.refundPolicyVersion,
        shownAmount: input.shownAmount,
        shownCredits: input.shownCredits,
        shownCreditsPerProblem: input.shownCreditsPerProblem,
        ageDeclaration: profile.ageDeclaration,
        guardianConsentId: guardianConsent?.id ?? null,
        consentedAt: clock(),
      });
      if (created.outcome === "pack_not_found") throw new AppError("credit_pack_not_found", "충전권을 찾지 못했어요.", 404);
      if (created.outcome === "guardian_consent_invalid") throw guardianConsentRequired();
      if (created.outcome === "conditions_changed") {
        // 위 검사와 주문 생성 사이에 충전권이 바뀌었다(잠금 안 재검사).
        throw new AppError("credit_conditions_changed", "충전 조건이 바뀌었어요. 바뀐 내용을 확인한 뒤 다시 결제해 주세요.", 409, current);
      }
      if (created.outcome === "in_progress") {
        throw new AppError("conflict", "승인 중인 충전 결제가 있어요. 결과가 나온 뒤 다시 시도해 주세요.", 409, { reason: "credit_payment_in_progress" });
      }
      await recordConsent(user.id, created.order);
      const origin = gate.config.webOrigin;
      return {
        orderId: created.order.orderId,
        amount: created.order.amount,
        orderName: creditOrderName(pack),
        customerKey,
        clientKey: gate.config.clientKey,
        successUrl: `${origin}${CREDIT_SUCCESS_PATH}`,
        failUrl: `${origin}${CREDIT_FAIL_PATH}?creditOrderId=${encodeURIComponent(created.order.orderId)}`,
      };
    },

    async confirm(user, gate, { orderId, paymentKey, amount }) {
      const order = await orders.getOrder(orderId);
      if (!order || order.userId !== user.id) throw orderNotFound();
      if (amount !== order.amount) {
        console.warn(`[creditCheckout] 승인 금액 불일치로 거부했습니다(order ${order.orderId}, user ${maskForLog(user.id)}) — 토스 호출 없음`);
        throw new AppError("credit_amount_mismatch", "결제 금액이 주문과 달라요. 충전을 처음부터 다시 진행해 주세요.", 400);
      }
      // 이미 지급됐으면(연타·새로고침·중복 복귀) 토스를 다시 부르지 않는다. 환불된 주문은 409.
      if (isPaidLike(order)) return resultFor(order);
      if (order.status === "failed" || order.status === "expired") throw notPayable(order.status);
      // 주문을 만든 키 모드와 지금 키 모드가 다르면(테스트 → 라이브 전환) 그 결제는 지금 키로 승인할 수 없다.
      if (order.tossMode !== gate.config.mode) {
        if (order.status === "pending") await orders.markFailed(order.orderId, "TOSS_MODE_CHANGED", "결제 설정이 바뀌어 이 주문은 결제할 수 없어요.", ["pending"]);
        throw notPayable(order.status, "toss_mode_changed");
      }
      const profile = await profiles.getProfile(user.id);
      minorPayment.assertMinorPaymentOpen(profile?.ageDeclaration);
      // 성인으로 만든 주문을 미성년 신고 뒤에 결제하려는 경우 — 동의가 묶이지 않은 주문은 승인하지 않는다.
      if (profile?.ageDeclaration === "minor_under_19" && order.guardianConsentId === null) throw guardianConsentRequired();
      const toss = paymentFactory(gate.config.secretKey);
      if (order.status !== "pending") return waitOrSettle(toss, order);
      // paymentKey는 승인 전에는 저장하지 않는다(고유 열을 사용자 입력이 차지하지 않게) — apply_paid가 토스 응답 값으로 저장한다.
      const claimed = await orders.beginConfirm(order.orderId);
      if (claimed.outcome === "not_found") throw orderNotFound();
      if (claimed.outcome === "guardian_consent_invalid") {
        console.warn(`[creditCheckout] 보호자 동의가 유효하지 않아 승인하지 않았습니다(order ${order.orderId}) — 토스 호출 없음`);
        throw guardianConsentRequired();
      }
      if (claimed.outcome !== "claimed") {
        if (isPaidLike(claimed.order)) return resultFor(claimed.order);
        if (claimed.order.status === "failed" || claimed.order.status === "expired") throw notPayable(claimed.order.status);
        return waitOrSettle(toss, claimed.order);
      }
      return runConfirm(toss, claimed.order, paymentKey);
    },

    async abort(user, { creditOrderId, orderId, code, message }) {
      if (orderId !== undefined && orderId !== creditOrderId) throw new AppError("validation_error", "요청 형식이 올바르지 않습니다.", 400);
      const order = await orders.getOrder(creditOrderId);
      if (!order || order.userId !== user.id) throw orderNotFound();
      if (order.status !== "pending") return { orderId: order.orderId, status: order.status };
      const marked = await orders.markFailed(order.orderId, code ?? "PAY_PROCESS_CANCELED", message ?? "결제를 취소했어요.", ["pending"]);
      return { orderId: order.orderId, status: marked.outcome === "not_found" ? order.status : marked.order.status };
    },

    async getOrder(user, gate, orderId) {
      let order = await orders.getOrder(orderId);
      if (!order || order.userId !== user.id) throw orderNotFound();
      const stale = order.status === "confirming" && clock().getTime() - (order.confirmStartedAt ?? order.updatedAt).getTime() > CREDIT_STALE_CONFIRMING_MS;
      if (order.status === "unknown" || stale) {
        try {
          const toss = paymentFactory(gate.config.secretKey);
          if (stale) await orders.markUnknown(order.orderId, "STALE_CONFIRMING");
          order = (await settlement.lookup(toss, { ...order, status: "unknown" })).order;
        } catch (error) {
          console.error(`[creditCheckout] 주문 조회 중 토스 확인 실패(order ${order.orderId})`, error instanceof Error ? error.message : "unknown");
        }
      }
      const base = { orderId: order.orderId, status: order.status, amount: order.amount, credits: order.paidCredits, bonusCredits: order.bonusCredits };
      // 환불된 주문(canceled·partial_canceled)은 outcome 없이 status로만 알린다(succeeded로 보이지 않게). 잔액은 준다.
      if (order.status === "canceled" || order.status === "partial_canceled") {
        return { ...base, ...(order.userId ? { balance: await balanceOf(order.userId) } : {}) };
      }
      const result = await resultFor(order);
      return { ...base, outcome: result.outcome, ...(result.outcome === "succeeded" ? { balance: result.balance } : {}) };
    },
  };
}
