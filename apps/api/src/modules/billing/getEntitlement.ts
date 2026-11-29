import type { BillingRepository } from "../../infrastructure/persistence/billingRepository";
import { billingRepository } from "../../infrastructure/persistence/billingRepository";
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
}

/** AI 라우트 게이트 결과. 차단이면 402 message·details.reason에 쓸 사유와 문구를 함께 준다. */
export type AiAccess = { allowed: true } | { allowed: false; reason: BillingExpiredReason; message: string };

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
}

export function createEntitlementService({ repo, clock }: EntitlementServiceDeps): EntitlementService {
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
    const decision = decideEntitlement({ now, settings, trialEndsAt, subscriptions });
    const expired = decision.state === "expired" ? await resolveExpired(user.id, decision.freeAccessEnd) : null;
    const notice = buildBillingNotice({ now, settings, decision, trialEndsAt, expired });
    return { now, settings, trialEndsAt, decision, notice, expiredReason: expired?.reason ?? null };
  }

  /**
   * expired 사유(V-5). 판정이 expired일 때만 마지막 유료 구독을 1회 읽는다(무료 운영·체험·Basic은 호출 없음).
   * 조회 실패는 차단을 유지하고 중립 문구(`ended`)로 흡수한다(오너 결정 D-4) — 판정 자체는 이미 끝났다.
   */
  async function resolveExpired(userId: string, freeAccessEnd: Date | null): Promise<ExpiredDetail> {
    try {
      const last = await repo.getLastPaidSubscription(userId);
      return { reason: decideExpiredReason({ freeAccessEnd, last }), provider: last?.provider ?? null };
    } catch (error) {
      console.error("[entitlement] 만료 사유 조회 실패 — 중립 문구를 씁니다", error instanceof Error ? error.message : "unknown");
      return { reason: "ended", provider: null };
    }
  }

  async function checkAiAccess(user: AuthenticatedUser): Promise<AiAccess> {
    const now = clock();
    const settings = await repo.getSettings();
    if (isOpenPromo(now, settings)) return { allowed: true };
    const result = await resolve(user, settings, now);
    if (result.decision.canUseAi) return { allowed: true };
    const reason = result.expiredReason ?? "trial_ended";
    return { allowed: false, reason, message: result.notice?.message ?? expiredMessageFor(reason, null) };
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
});
