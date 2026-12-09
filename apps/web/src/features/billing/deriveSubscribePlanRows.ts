import type { BillingCardSummary, BillingStatusResponse, GuardianConsentCurrentResponse } from "shared-types";
import { formatYmd } from "../../shared/lib/format/billingFormat";
import type { InfoRowItem } from "../../shared/ui/info-row/InfoRows";
import { guardianSummaryLabel } from "./guardianStatusLabel";
import { planLabel } from "./planLabel";

/** 값이 아직 없을 때(구독 전 — 다음 결제일·등록 카드, 재결제인데 서버 값이 비었을 때). Figma BILL-3A `504:968` 등록 카드 "없음". */
export const SUBSCRIBE_PLAN_NONE = "없음";

/** 서버 응답을 기다리는 중(설정 "보호자 동의 상태" 행과 같은 문구). */
export const SUBSCRIBE_PLAN_LOADING = "확인 중";

/**
 * 만 19세 이상 신고자의 "보호자 동의" 행 값. L1 §4.4는 만 19세 미만만 정의한다 — 문구는 결정 필요(G3 보고), 임시 기본값.
 */
export const GUARDIAN_NOT_REQUIRED = "필요 없음";

/** 비활성 "카드 변경"·"구독 해지" 버튼의 이유(sr-only, `aria-describedby`). 문구는 결정 필요(G3 보고). */
export const SUBSCRIBE_PLAN_BUTTONS_HINT = "구독을 시작한 뒤에 카드 변경과 구독 해지를 할 수 있어요.";

export interface SubscribePlanRowsInput {
  /** `GET /api/billing/status`. 조회 전·실패면 null. */
  status: BillingStatusResponse | null;
  /** 미리보기 `ageDeclaration === "minor_under_19"`. */
  isMinor: boolean;
  /** `GET /api/billing/guardian-consents/current`(미성년만). 조회 전·실패면 null. */
  guardian: GuardianConsentCurrentResponse | null;
  /**
   * 재결제(retry) 화면에서만 — 오른쪽 재결제 카드와 같은 출처(미리보기 `retry.card`, `nextBillingDate`)의 등록 카드·다음 결제일
   * (오너 결정 2026-12-09). 결제 전 checkout이면 생략(null) — 두 행 "없음".
   */
  retry?: { card: BillingCardSummary | null; nextBillingDate: string | null } | null;
}

/** "신한 ****123*"(재결제 카드 "등록한 카드"와 같은 조합). 둘 다 없으면 null. */
function retryCardLabel(card: BillingCardSummary | null): string | null {
  if (!card) return null;
  const label = [card.company, card.numberMasked].filter(Boolean).join(" ");
  return label === "" ? null : label;
}

/**
 * 구독 결제(BILL-3A/3B) 왼쪽 현재 플랜 카드(`501:7931`) 4행 — 구독 전 사용자용(Q-8 오너 결정 2026-12-08).
 * 현재 플랜은 설정·배너와 같은 `planLabel`(오픈 무료/무료 체험/이용 종료), 다음 결제일·등록 카드는 "없음"(재결제면 `retry` 값, 비었으면 "없음"),
 * 보호자 동의는 미성년이면 상태(구독 관리 8A와 같은 형식), 아니면 `GUARDIAN_NOT_REQUIRED`. 화면에서 계산하는 값은 없다.
 */
export function deriveSubscribePlanRows({ status, isMinor, guardian, retry = null }: SubscribePlanRowsInput): InfoRowItem[] {
  const nextBillingDate = retry?.nextBillingDate ? formatYmd(retry.nextBillingDate) : null;
  const card = retry ? retryCardLabel(retry.card) : null;
  return [
    { label: "현재 플랜", value: status ? planLabel(status) : SUBSCRIBE_PLAN_LOADING },
    { label: "다음 결제일", value: nextBillingDate ?? SUBSCRIBE_PLAN_NONE },
    { label: "등록 카드", value: card ?? SUBSCRIBE_PLAN_NONE },
    {
      label: "보호자 동의",
      value: !isMinor
        ? GUARDIAN_NOT_REQUIRED
        : guardian
          ? guardianSummaryLabel({
              status: guardian.status,
              nameMasked: guardian.guardianNameMasked,
              decidedAt: guardian.decidedAt,
            })
          : SUBSCRIBE_PLAN_LOADING,
    },
  ];
}
