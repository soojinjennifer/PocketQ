import type { BillingRepository } from "../../infrastructure/persistence/billingRepository";
import { billingRepository } from "../../infrastructure/persistence/billingRepository";
import type { AuthenticatedUser } from "../../shared/types/auth-user";
import { trialEndForSignup, type BillingSettings } from "./billingSettings";
import {
  buildBillingNotice,
  decideEntitlement,
  isOpenPromo,
  type BillingNotice,
  type EntitlementDecision,
} from "./entitlement";

export interface EntitlementResult {
  now: Date;
  settings: BillingSettings;
  trialEndsAt: Date | null;
  decision: EntitlementDecision;
  notice: BillingNotice | null;
}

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
    const notice = buildBillingNotice({ now, settings, decision, trialEndsAt });
    return { now, settings, trialEndsAt, decision, notice };
  }

  return {
    async getEntitlement(user) {
      const now = clock();
      const settings = await repo.getSettings();
      return resolve(user, settings, now);
    },
    async canUseAi(user) {
      const now = clock();
      const settings = await repo.getSettings();
      if (isOpenPromo(now, settings)) return true;
      return (await resolve(user, settings, now)).decision.canUseAi;
    },
  };
}

/** 운영 기본 인스턴스(기본 저장소 + 실제 시계). */
export const entitlementService: EntitlementService = createEntitlementService({
  repo: billingRepository,
  clock: () => new Date(),
});
