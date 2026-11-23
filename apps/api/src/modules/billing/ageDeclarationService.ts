import type { AgeDeclaration, AgeDeclarationResponse } from "shared-types";
import type { BillingCheckoutRepository } from "../../infrastructure/persistence/billingCheckoutRepository";
import { AppError } from "../../shared/errors/AppError";
import type { AuthenticatedUser } from "../../shared/types/auth-user";

/**
 * 만 19세 이상/미만 자기 신고(L1_BILLING §4.5 1단계). 신고 값과 시각을 profiles에 저장한다.
 * 미성년 → 성인 재신고는 409 conflict(오너 결정 Q-O3, 보호자 동의 우회 방지). 성인 → 미성년은 허용.
 * 같은 값을 다시 보내면 처음 신고 시각을 유지한다.
 */
export interface AgeDeclarationService {
  declare(user: AuthenticatedUser, declaration: AgeDeclaration): Promise<AgeDeclarationResponse>;
}

export function createAgeDeclarationService({ repo, clock }: { repo: BillingCheckoutRepository; clock: () => Date }): AgeDeclarationService {
  return {
    async declare(user, declaration) {
      const profile = await repo.getProfile(user.id);
      if (!profile) throw new AppError("conflict", "회원 정보를 찾지 못했어요. 잠시 후 다시 시도해 주세요.", 409);
      if (profile.ageDeclaration === "minor_under_19" && declaration === "adult_19_plus") {
        throw new AppError("conflict", "만 19세 미만으로 신고한 계정은 다시 바꿀 수 없어요.", 409);
      }
      if (profile.ageDeclaration === declaration && profile.ageDeclaredAt) {
        return { declaration, declaredAt: profile.ageDeclaredAt.toISOString() };
      }
      const updated = await repo.setAgeDeclaration(user.id, declaration, clock());
      if (!updated?.ageDeclaration || !updated.ageDeclaredAt) {
        throw new AppError("conflict", "회원 정보를 찾지 못했어요. 잠시 후 다시 시도해 주세요.", 409);
      }
      return { declaration: updated.ageDeclaration, declaredAt: updated.ageDeclaredAt.toISOString() };
    },
  };
}
