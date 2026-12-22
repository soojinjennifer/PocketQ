import type { BillingRepository } from "../../infrastructure/persistence/billingRepository";
import { billingRepository } from "../../infrastructure/persistence/billingRepository";
import { creditRepository, type CreditRepository } from "../../infrastructure/persistence/creditRepository";
import { env } from "../../config/env";
import { creditPaymentConfigFromEnv } from "./credits/creditPaymentConfig";
import type { CreditSettings } from "./credits/creditSettings";
import type { AuthenticatedUser } from "../../shared/types/auth-user";
import { trialEndForSignup, type BillingSettings } from "./billingSettings";
import type { BillingExpiredReason } from "shared-types";
import {
  buildBillingNotice,
  decideEntitlement,
  decideExpiredReason,
  expiredMessageFor,
  isOpenPromo,
  type BillingNotice,
  type EntitlementDecision,
  type ExpiredDetail,
} from "./entitlement";

export interface EntitlementResult {
  now: Date;
  settings: BillingSettings;
  trialEndsAt: Date | null;
  decision: EntitlementDecision;
  notice: BillingNotice | null;
  /** expired일 때만 사유(V-5). 그 밖에는 null. */
  expiredReason: BillingExpiredReason | null;
  /**
   * 크레딧 값(C1). 구독·무료 운영·체험이 아니고 크레딧 스위치가 켜져 있을 때만 읽는다 — 그 밖에는 null.
   */
  credit: EntitlementCredit | null;
}

export interface EntitlementCredit {
  settings: CreditSettings;
  hasAccount: boolean;
  balance: number;
}

/**
 * AI 라우트가 이번 요청을 어떤 방식으로 처리하는지(C1). 생략이면 차감 없음(Basic·무료 운영·체험, 또는 판정 실패로 허용 — O2).
 * credit이면 문제 단위 차감 대상이다. `sufficient`가 false면 잔액이 문제당 차감액보다 적다 — 이미 차감된 문제만 계속 쓸 수 있다.
 */
export interface CreditAccessMode {
  kind: "credit";
  userId: string;
  balance: number;
  sufficient: boolean;
  settings: CreditSettings;
  /**
   * 잔액 부족 차단일 때 판정이 정한 402 사유·문구(Q35 — 결제 실패가 크레딧 부족보다 먼저). 핸들러가 새 문제를 막을 때 그대로 쓴다.
   * 없으면 credits_exhausted.
   */
  denial?: { reason: BillingExpiredReason; message: string };
}

/**
 * AI 라우트 게이트 결과. 차단이면 402 message·details.reason에 쓸 사유와 문구를 함께 준다.
 * 크레딧 계정이 있는 사용자의 차단(credits_exhausted 또는 그보다 앞선 payment_failed)에는 `mode`가 붙는다 — 문제 단위 라우트는 이미 차감된 문제를 위해 통과시키고 핸들러가 판단한다.
 */
export type AiAccess =
  /** basicUse: 토스 Basic 권한(basic_active)으로 허용 — 성공 제공 뒤 회차별 첫 유료 이용을 기록한다(정책 2026-12 §2.1). */
  | { allowed: true; mode?: CreditAccessMode; basicUse?: { userId: string } }
  | { allowed: false; reason: BillingExpiredReason; message: string; mode?: CreditAccessMode };

/** 체험 종료 시각을 알 수 없다(profiles 행도 가입 시각도 없음). 호출 측이 허용 + 로그로 흡수한다. */
export class TrialUnknownError extends Error {
  constructor(userId: string) {
    super(`체험 종료 시각을 알 수 없습니다(user ${userId})`);
    this.name = "TrialUnknownError";
  }
}

export interface EntitlementService {
  /** 판정 전체(`GET /api/billing/status`). 화면과 AI 라우트가 같은 `decideEntitlement`를 쓴다. */
  getEntitlement(user: AuthenticatedUser): Promise<EntitlementResult>;
  /**
   * AI 라우트 게이트용. 결과(canUseAi)는 `getEntitlement`와 같다. 무료 운영 중(유료 전환 off 또는 기간 안)이면 사용자 행을
   * 읽지 않고 바로 허용한다 — 무료 운영은 구독·체험보다 판정 결과가 항상 "허용"이기 때문이다.
   */
  canUseAi(user: AuthenticatedUser): Promise<boolean>;
  /** `canUseAi`와 같은 판정 + 차단 사유·문구(V-5). requireEntitlement가 쓴다. 무료 운영 중이면 사용자 행을 읽지 않는다. */
  checkAiAccess(user: AuthenticatedUser): Promise<AiAccess>;
}

export interface EntitlementServiceDeps {
  repo: BillingRepository;
  clock: () => Date;
  /** 선불 크레딧(C1). 생략하면 크레딧 스위치 off와 같다(기존 판정). */
  credits?: Pick<CreditRepository, "getCreditSettings" | "getAccountBalance">;
  /**
   * 토스 가맹 심사 계정(`CREDITS_REVIEW_USER_IDS`). 충전 일반결제 키가 테스트 키일 때만(`testMode`) 쓰인다.
   * 이 계정은 무료 운영 중이어도 잔액이 문제당 차감액 이상이면 크레딧으로 처리한다 — 충전한 크레딧이 실제로 차감되는 모습을
   * 심사에 보여 주기 위해서다. 잔액이 모자라면 다른 회원처럼 무료 운영으로 허용한다. 라이브 키에서는 꺼진다.
   */
  creditReview?: { userIds: readonly string[]; testMode: boolean };
}

export function createEntitlementService({ repo, clock, credits, creditReview }: EntitlementServiceDeps): EntitlementService {
  const reviewers = new Set(creditReview?.testMode ? creditReview.userIds : []);

  /** 무료 운영 중인 심사 계정의 크레딧 모드(위 `creditReview`). 해당 없거나 잔액이 모자라면 null — 조회 오류는 던진다(O2로 허용). */
  async function reviewCreditMode(userId: string): Promise<CreditAccessMode | null> {
    if (!credits || !reviewers.has(userId)) return null;
    const creditSettings = await credits.getCreditSettings();
    const { balance } = await credits.getAccountBalance(userId);
    if (balance < creditSettings.creditsPerProblem) return null;
    return { kind: "credit", userId, balance, sufficient: true, settings: creditSettings };
  }

  async function resolve(user: AuthenticatedUser, settings: BillingSettings, now: Date): Promise<EntitlementResult> {
    const [storedTrialEnd, subscriptions] = await Promise.all([
      repo.getTrialEndsAt(user.id),
      repo.getOpenSubscriptions(user.id),
    ]);
    let trialEndsAt = storedTrialEnd;
    if (!trialEndsAt) {
      // profiles 행이 없는 회원(트리거 적용 전 가입, 백필 전) — 가입 트리거와 같은 규칙으로 계산한다.
      const createdAt = user.createdAt ? new Date(user.createdAt) : null;
      if (!createdAt || Number.isNaN(createdAt.getTime())) throw new TrialUnknownError(user.id);
      trialEndsAt = trialEndForSignup(createdAt, settings).trialEndsAt;
    }
    let decision = decideEntitlement({ now, settings, trialEndsAt, subscriptions });
    // 크레딧(C1)은 구독·무료 운영·체험이 모두 아닐 때만 읽는다 — 그 밖의 사용자는 크레딧 조회가 없다(스위치 off면 잔액도 읽지 않는다).
    const credit = decision.state === "expired" ? await readCredit(user.id) : null;
    if (credit) {
      decision = decideEntitlement({
        now,
        settings,
        trialEndsAt,
        subscriptions,
        credit: { balance: credit.balance, creditsPerProblem: credit.settings.creditsPerProblem },
      });
    }
    // 크레딧 계정이 있어도 구독 이력은 읽는다 — 결제 실패 사유가 credits_exhausted보다 먼저다(Q35).
    const expired = decision.state !== "expired" ? null : await resolveExpired(user.id, decision.freeAccessEnd, credit?.hasAccount === true);
    const notice = buildBillingNotice({ now, settings, decision, trialEndsAt, expired });
    return { now, settings, trialEndsAt, decision, notice, expiredReason: expired?.reason ?? null, credit };
  }

  /** 크레딧 스위치가 켜져 있으면 잔액을 읽는다. off(또는 크레딧 저장소 없음)면 null. 조회 오류는 던진다(O2로 허용). */
  async function readCredit(userId: string): Promise<EntitlementCredit | null> {
    if (!credits) return null;
    const creditSettings = await credits.getCreditSettings();
    if (!creditSettings.enabled) return null;
    const { hasAccount, balance } = await credits.getAccountBalance(userId);
    return { settings: creditSettings, hasAccount, balance };
  }

  /**
   * expired 사유(V-5). 판정이 expired일 때만 마지막 유료 구독을 1회 읽는다(무료 운영·체험·Basic은 호출 없음).
   * 조회 실패는 차단을 유지하고 중립 문구(`ended`)로 흡수한다(오너 결정 D-4) — 판정 자체는 이미 끝났다.
   * 크레딧이 부족한 크레딧 사용자면 조회 실패 시 credits_exhausted(결제 실패를 확인할 수 없으므로 크레딧 안내).
   */
  async function resolveExpired(userId: string, freeAccessEnd: Date | null, creditsExhausted: boolean): Promise<ExpiredDetail> {
    try {
      const last = await repo.getLastPaidSubscription(userId);
      return { reason: decideExpiredReason({ freeAccessEnd, last, creditsExhausted }), provider: last?.provider ?? null };
    } catch (error) {
      console.error("[entitlement] 만료 사유 조회 실패 — 중립 문구를 씁니다", error instanceof Error ? error.message : "unknown");
      return { reason: creditsExhausted ? "credits_exhausted" : "ended", provider: null };
    }
  }

  async function checkAiAccess(user: AuthenticatedUser): Promise<AiAccess> {
    const now = clock();
    const settings = await repo.getSettings();
    if (isOpenPromo(now, settings)) {
      const review = await reviewCreditMode(user.id);
      return review ? { allowed: true, mode: review } : { allowed: true };
    }
    const result = await resolve(user, settings, now);
    const credit = result.credit;
    if (result.decision.state === "credit" && credit) {
      return { allowed: true, mode: { kind: "credit", userId: user.id, balance: credit.balance, sufficient: true, settings: credit.settings } };
    }
    if (result.decision.state === "basic_active" && result.decision.activeSubscription?.provider === "toss") {
      return { allowed: true, basicUse: { userId: user.id } };
    }
    if (result.decision.canUseAi) return { allowed: true };
    const reason = result.expiredReason ?? "trial_ended";
    const message = result.notice?.message ?? expiredMessageFor(reason, null);
    // 크레딧 계정이 있으면(사유가 결제 실패여도) 모드를 붙인다 — 이미 차감된 문제는 계속 쓰고, 새 문제의 402는 이 사유·문구를 쓴다.
    if (credit?.hasAccount) {
      return {
        allowed: false,
        reason,
        message,
        mode: { kind: "credit", userId: user.id, balance: credit.balance, sufficient: false, settings: credit.settings, denial: { reason, message } },
      };
    }
    return { allowed: false, reason, message };
  }

  return {
    async getEntitlement(user) {
      const now = clock();
      const settings = await repo.getSettings();
      return resolve(user, settings, now);
    },
    async canUseAi(user) {
      return (await checkAiAccess(user)).allowed;
    },
    checkAiAccess,
  };
}

/** 운영 기본 인스턴스(기본 저장소 + 실제 시계). */
export const entitlementService: EntitlementService = createEntitlementService({
  repo: billingRepository,
  clock: () => new Date(),
  credits: creditRepository,
  creditReview: { userIds: env.creditsReviewUserIds, testMode: isCreditTestMode() },
});

function isCreditTestMode(): boolean {
  const config = creditPaymentConfigFromEnv();
  return config.ok && config.config.mode === "test";
}
