import { useNavigate } from "react-router";
import { BillingStatusNoticeCard } from "../BillingStatusNoticeCard";
import { creditReturnButtonLabel } from "./creditChargeReturn";
import { CREDIT_STATUS_COPY, type CreditStatusKind } from "./creditStatusCopy";

interface CreditStatusNoticeProps {
  kind: CreditStatusKind;
  /** 다시 불러오기(조회 실패·승인 중). */
  onReload: () => void;
  /** 돌아갈 화면(허용 목록 경로). */
  returnTo: string;
}

/** 충전을 진행할 수 없는 상태 안내(표시부 `BillingStatusNoticeCard` — 구독 안내와 같은 틀). */
export function CreditStatusNotice({ kind, onReload, returnTo }: CreditStatusNoticeProps) {
  const navigate = useNavigate();
  const reload = kind === "error" || kind === "inProgress";
  return (
    <BillingStatusNoticeCard
      title={CREDIT_STATUS_COPY[kind].title}
      description={CREDIT_STATUS_COPY[kind].description}
      actionLabel={reload ? "다시 불러오기" : creditReturnButtonLabel(returnTo)}
      onAction={reload ? onReload : () => void navigate(returnTo)}
    />
  );
}
