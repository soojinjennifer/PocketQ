/**
 * vitest 전역 설정: 운영 알림 억제 상태(프로세스 메모리, 결제 3-2 §5)를 테스트마다 비운다.
 * 테스트끼리 같은 알림 키를 써도 앞 테스트의 억제가 다음 테스트로 새지 않는다. 테스트 전용(빌드 제외 폴더).
 */
import { beforeEach } from "vitest";
import { resetBillingAlerts } from "../modules/billing/opsAlert";

beforeEach(() => {
  resetBillingAlerts();
});
