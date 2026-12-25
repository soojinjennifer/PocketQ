import type { CreditCheckoutPreviewOpen, CreditGuardianApproval } from "shared-types";
import { formatKstMonthDay } from "../../../shared/lib/format/billingFormat";

/** 만 19세 미만 충전 문구(Figma MathService 레인 ④ L4-2~L4-10, 오너 승인 2026-12-25). */
export const CREDIT_GUARDIAN_COPY = {
  form: "만 19세 미만은 충전 전에 보호자(법정대리인)의 동의가 필요해요. 입력한 이메일로 동의 링크를 보내요.",
  waiting: "보호자가 이메일의 링크에서 동의하면 바로 충전을 이어갈 수 있어요. 링크는 7일 동안 유효해요.",
  requestAction: "보호자에게 동의 요청하기",
  payAction: "동의하고 결제하기",
} as const;

/** 이 충전권을 결제하려면 먼저 보호자 동의를 요청해야 하는지. 성인은 항상 false. 고르기 전에는 쓸 수 있는 동의가 하나도 없을 때 true. */
export function needsGuardianRequest(preview: CreditCheckoutPreviewOpen, packId: string | null): boolean {
  if (preview.ageDeclaration !== "minor_under_19") return false;
  const approvals = preview.guardian?.approvals ?? [];
  return packId === null ? approvals.length === 0 : !approvals.some((approval) => approval.packId === packId);
}

export function approvalFor(preview: CreditCheckoutPreviewOpen, packId: string | null): CreditGuardianApproval | null {
  return preview.guardian?.approvals.find((approval) => approval.packId === packId) ?? null;
}

/**
 * 고지 상자의 보호자 줄(L4-10). 동의를 받았으면 그 사실을, 요청이 거절·만료·철회로 끝났으면 다시 요청하라고 알린다(끝난 요청 문구는 임시 —
 * Figma 없음). 없으면 null.
 */
export function guardianNoticeLine(preview: CreditCheckoutPreviewOpen, packId: string | null): string | null {
  const approval = approvalFor(preview, packId);
  if (approval) {
    return `보호자 동의를 받았어요(${approval.guardianNameMasked} · ${formatKstMonthDay(approval.decidedAt)}). 이번 충전 1건에만 쓸 수 있어요.`;
  }
  switch (preview.guardian?.status) {
    case "declined":
      return "보호자가 동의하지 않았어요. 필요하면 동의를 다시 요청할 수 있어요.";
    case "revoked":
      return "보호자가 동의를 철회했어요. 필요하면 동의를 다시 요청할 수 있어요.";
    case "expired":
      return "이전 보호자 동의 요청이 만료됐어요. 동의를 다시 요청해 주세요.";
    default:
      return null;
  }
}

/** 동의를 받은 충전권에는 "보호자 동의가 있어야" 안내 줄을 빼고 위 줄로 바꾼다(L4-10). 서버 문구가 바뀌면 두 줄이 같이 보일 뿐이다. */
export function visibleNotices(preview: CreditCheckoutPreviewOpen, packId: string | null): readonly string[] {
  return approvalFor(preview, packId) ? preview.notices.filter((line) => !line.startsWith("만 19세 미만이면")) : preview.notices;
}
