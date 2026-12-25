import type { AppleEligibilityResponse, ApplePurchaseStartRequest, ApplePurchaseStartResponse } from "shared-types";
import type { AppleBillingRepository } from "../../../infrastructure/persistence/appleBillingRepository";
import type { BillingCheckoutRepository, BillingProfile } from "../../../infrastructure/persistence/billingCheckoutRepository";
import type { GuardianConsentRepository } from "../../../infrastructure/persistence/guardianConsentRepository";
import type { AppleConfigResult } from "../../../infrastructure/payments/apple/appleConfig";
import { AppError } from "../../../shared/errors/AppError";
import type { AuthenticatedUser } from "../../../shared/types/auth-user";
import { NOOP_BILLING_CONSENT_RECORDER, paidSubscriptionConsentEvent, type BillingConsentRecorder } from "../billingConsentEvents";
import { evaluateCheckoutSettings, type CheckoutSettings } from "../checkoutAvailability";
import type { ExpiryService } from "../expiryService";
import type { MinorPaymentPolicy } from "../minorPaymentPolicy";
import { requireAppleConfig } from "./appleErrors";
import { PLAN_ID } from "./appleSync";

/**
 * Apple 구매 자격 확인·결제 전 고지 동의(계획 §4.1·§4.2, L1 §6A.1·§6A.2). 검사 순서:
 * 1 env 설정 → 2 DB `apple_iap_enabled` → 3 약관 게이트(checkout_opens_at·약관 버전, 토스 키와 무관) → 4 상품 id →
 * 5 진행 중 구독(토스 active류 409 other_provider / 토스 incomplete+진행 중 주문 409 conflict / Apple 409 already_subscribed) →
 * 6 연령 신고 → 7 미성년 보호자 동의.
 * DA-1: `APPLE_SANDBOX_ALLOWED_USER_IDS` 사용자(심사·데모 계정)는 2·3을 건너뛴다(약관 버전 값은 있어야 한다). 이 사용자의
 * 거래도 Sandbox일 때만 권한이 생긴다(Production은 원래 규칙). 금액 필드는 "보여 준 값" 기록이고 청구액이 아니다.
 */

export interface AppleEligibilityDeps {
  config: AppleConfigResult;
  appleRepo: AppleBillingRepository;
  repo: BillingCheckoutRepository;
  guardianRepo: GuardianConsentRepository;
  expiry: ExpiryService;
  loadSettings: () => Promise<CheckoutSettings | null>;
  clock: () => Date;
  /** 정책 2026-12 P1b: 구매 동의의 `consent_events` 기록(12/30부터). 생략하면 남기지 않는다. */
  consentEvents?: BillingConsentRecorder;
  /** 만 19세 미만 Basic 결제 열림 정책(약관 v1.2 제6조의8 제2항). 닫혀 있으면 미성년 Apple 구매 자격은 동의가 있어도 403. */
  minorPayment: MinorPaymentPolicy;
}

export interface AppleEligibilityService {
  check(user: AuthenticatedUser): Promise<AppleEligibilityResponse>;
  purchaseStart(user: AuthenticatedUser, input: ApplePurchaseStartRequest): Promise<ApplePurchaseStartResponse>;
}

const DISABLED = () => new AppError("apple_iap_disabled", "지금은 App Store 결제를 사용할 수 없어요.", 403);
const UNAVAILABLE = () => new AppError("billing_unavailable", "지금은 구독을 신청할 수 없어요.", 403);

function nonEmpty(value: string | null | undefined): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

interface Evaluated {
  productId: string;
  termsVersion: string;
  refundPolicyVersion: string;
  profile: BillingProfile & { ageDeclaration: NonNullable<BillingProfile["ageDeclaration"]>; ageDeclaredAt: Date };
  guardianConsentId: string | null;
  appAccountToken: string;
}

export function createAppleEligibilityService(deps: AppleEligibilityDeps): AppleEligibilityService {
  const { appleRepo, repo, guardianRepo, expiry, loadSettings, clock } = deps;

  async function settingsOrNull(): Promise<CheckoutSettings | null> {
    try {
      return await loadSettings();
    } catch (error) {
      console.error("[apple-eligibility] 결제 설정 조회 실패 — 닫힘으로 봅니다", error instanceof Error ? error.message : "unknown");
      return null;
    }
  }

  async function evaluate(user: AuthenticatedUser): Promise<Evaluated> {
    const config = requireAppleConfig(deps.config);
    const allowlisted = config.sandboxAllowedUserIds.has(user.id);
    if (!allowlisted && !(await appleRepo.getAppleIapEnabled())) throw DISABLED();
    const settings = await settingsOrNull();
    let termsVersion: string;
    let refundPolicyVersion: string;
    if (allowlisted) {
      const terms = nonEmpty(settings?.paidTermsVersion);
      const refund = nonEmpty(settings?.refundPolicyVersion);
      if (!terms || !refund) throw UNAVAILABLE();
      termsVersion = terms;
      refundPolicyVersion = refund;
    } else {
      const evaluated = evaluateCheckoutSettings(clock(), settings);
      if (!evaluated.ok) throw UNAVAILABLE();
      termsVersion = evaluated.settings.paidTermsVersion;
      refundPolicyVersion = evaluated.settings.refundPolicyVersion;
    }
    const productId = await appleRepo.getAppleProductId(PLAN_ID);
    if (!productId) {
      console.warn("[apple-eligibility] plans.apple_product_id가 비어 있어 Apple 구매를 닫습니다(docs/DEPLOYMENT.md Apple 3A).");
      throw DISABLED();
    }

    try {
      await expiry.expireForUser(user.id);
    } catch (error) {
      console.error("[apple-eligibility] 지연 만료 처리 실패 — 요청은 계속합니다", error instanceof Error ? error.message : "unknown");
    }
    const subscription = await repo.getInProgressSubscription(user.id);
    if (subscription?.provider === "toss" && subscription.status !== "incomplete") {
      throw new AppError("subscription_exists_other_provider", "웹에서 결제한 구독이 이용 중이에요.", 409);
    }
    if (subscription?.provider === "toss" && (await repo.findInflightOrder(user.id))) {
      throw new AppError("conflict", "웹 결제를 처리하고 있어요. 잠시 후 다시 시도해 주세요.", 409);
    }
    if (subscription?.provider === "apple") throw new AppError("already_subscribed", "이미 Basic을 구독하고 있어요.", 409);

    const profile = await repo.getProfile(user.id);
    if (!profile?.ageDeclaration || !profile.ageDeclaredAt) {
      throw new AppError("age_declaration_required", "만 19세 이상인지 먼저 알려 주세요.", 409);
    }
    let guardianConsentId: string | null = null;
    if (profile.ageDeclaration === "minor_under_19") {
      deps.minorPayment.assertMinorPaymentOpen(profile.ageDeclaration);
      // Q23 기본안: App Store 가격 등급이 27,000원과 같으면 토스와 같은 조건의 동의를 재사용한다(A11).
      const plan = await repo.getPlan(PLAN_ID);
      const approved = plan
        ? await guardianRepo.findApproved(user.id, {
            planId: plan.id,
            amount: plan.amount,
            interval: plan.interval,
            requireIdentity: deps.minorPayment.requiresGuardianIdentity(),
          })
        : null;
      if (!approved) throw new AppError("guardian_consent_required", "보호자 동의가 필요해요.", 403);
      guardianConsentId = approved.id;
    }
    const appAccountToken = await repo.ensureCustomerKey(user.id);
    return {
      productId,
      termsVersion,
      refundPolicyVersion,
      profile: { ...profile, ageDeclaration: profile.ageDeclaration, ageDeclaredAt: profile.ageDeclaredAt },
      guardianConsentId,
      appAccountToken,
    };
  }

  return {
    async check(user) {
      const e = await evaluate(user);
      return {
        productId: e.productId,
        appAccountToken: e.appAccountToken,
        termsVersion: e.termsVersion,
        refundPolicyVersion: e.refundPolicyVersion,
        shownInterval: "month",
        guardian: e.profile.ageDeclaration === "minor_under_19" ? { status: "approved" } : null,
      };
    },

    async purchaseStart(user, input) {
      const e = await evaluate(user);
      if (input.productId !== e.productId) throw new AppError("validation_error", "요청 형식이 올바르지 않습니다.", 400);
      const consentId = await appleRepo.insertAppleConsent({
        userId: user.id,
        consentedAt: clock(),
        termsVersion: e.termsVersion,
        refundPolicyVersion: e.refundPolicyVersion,
        shownAmount: input.shownAmount,
        shownDisplayPrice: input.displayPrice,
        shownInterval: "month",
        appleProductId: e.productId,
        ageDeclaration: e.profile.ageDeclaration,
        ageDeclaredAt: e.profile.ageDeclaredAt,
        guardianConsentId: e.guardianConsentId,
      });
      // 실패해도 구매 시작은 진행한다(`billingConsentEvents` 실패 정책).
      await (deps.consentEvents ?? NOOP_BILLING_CONSENT_RECORDER).record(
        paidSubscriptionConsentEvent({ userId: user.id, subscriptionConsentId: consentId, shownAmount: input.shownAmount, interval: "month", provider: "apple" }),
        { userId: user.id, step: "apple_purchase_start" },
      );
      return { consentId, appAccountToken: e.appAccountToken, productId: e.productId };
    },
  };
}
