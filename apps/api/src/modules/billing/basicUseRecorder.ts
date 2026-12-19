import type { BasicRefundRepository } from "../../infrastructure/persistence/basicRefundRepository";

/**
 * 회차별 첫 유료 이용 기록(정책 2026-12 §2.1 "이용" 정의). Basic 권한(basic_active, 토스)으로 유료 AI 결과(진단·풀이·이어풀기·질문·추천 질문)를
 * **성공 제공한 뒤에만** 부른다 — 크레딧 차감·체험·무료 운영 요청, 실패·연결 끊김 요청은 부르지 않는다(creditCharging의 확정 시점과 같다).
 * RPC가 지금 회차 주문의 `first_paid_use_at`이 비어 있을 때만 쓴다(멱등). 응답을 늦추지 않도록 기다리지 않고, 실패는 로그만 남긴다
 * (기록이 빠지면 7일 미사용 판정이 사용자에게 유리한 쪽으로 기운다 — 사용자 권리를 줄이지 않는다).
 * 메모리 중복 억제는 두지 않는다: 같은 회차 안에서 해지 후 재구독하면 회차가 바뀌므로 매번 DB가 판단한다.
 */
export interface BasicUseRecorder {
  record(userId: string): void;
}

export function createBasicUseRecorder({ repo, clock }: { repo: Pick<BasicRefundRepository, "recordFirstPaidUse">; clock: () => Date }): BasicUseRecorder {
  return {
    record(userId) {
      const now = clock();
      void repo.recordFirstPaidUse(userId, now).catch((error: unknown) => {
        console.error("[billing-basic-use] 첫 유료 이용 기록 실패", error instanceof Error ? error.message : "unknown");
      });
    },
  };
}
