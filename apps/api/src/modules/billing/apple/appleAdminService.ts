import type { AppleTestNotificationResponse, AppleTestNotificationStatusResponse } from "shared-types";
import type { AppleConfigResult } from "../../../infrastructure/payments/apple/appleConfig";
import type { AppleEnvironment } from "../../../infrastructure/payments/apple/applePorts";
import type { AppleClientsFactory } from "../../../infrastructure/payments/apple/resolveAppleClients";
import { AppError } from "../../../shared/errors/AppError";
import type { AuthenticatedUser } from "../../../shared/types/auth-user";
import { maskForLog } from "../maskers";
import { requireAppleConfig, toUserError } from "./appleErrors";

/**
 * 관리자 Apple 테스트 알림(계획 §4.5, L1 :830 "테스트 알림 요청으로 샌드박스 수신 확인"). 관리자 3중 인증(라우터) 뒤에서만 부른다.
 * 모든 호출은 `[billing-admin]` 로그로 남긴다(토큰 값은 남기지 않는다).
 */
export interface AppleAdminService {
  requestTestNotification(admin: AuthenticatedUser, environment: AppleEnvironment): Promise<AppleTestNotificationResponse>;
  testNotificationStatus(admin: AuthenticatedUser, environment: AppleEnvironment, token: string): Promise<AppleTestNotificationStatusResponse>;
}

export function createAppleAdminService({ config, clientsFactory }: { config: AppleConfigResult; clientsFactory: AppleClientsFactory }): AppleAdminService {
  function accepted(environment: AppleEnvironment) {
    const runtime = requireAppleConfig(config);
    if (!runtime.acceptedEnvironments.includes(environment)) throw new AppError("validation_error", "받아들이지 않는 환경이에요.", 400);
    return runtime;
  }
  return {
    async requestTestNotification(admin, environment) {
      const runtime = accepted(environment);
      console.info(`[billing-admin] Apple 테스트 알림 요청(admin ${maskForLog(admin.id)}, ${environment})`);
      try {
        return { testNotificationToken: await clientsFactory(runtime).api.requestTestNotification(environment) };
      } catch (error) {
        throw toUserError(error);
      }
    },
    async testNotificationStatus(admin, environment, token) {
      const runtime = accepted(environment);
      console.info(`[billing-admin] Apple 테스트 알림 상태 조회(admin ${maskForLog(admin.id)}, ${environment})`);
      try {
        return await clientsFactory(runtime).api.getTestNotificationStatus(environment, token);
      } catch (error) {
        throw toUserError(error);
      }
    },
  };
}
