import { useEffect, useRef } from "react";
import type { GuardianConsentView } from "shared-types";
import { formatKstDateTime, formatWon } from "../../shared/lib/format/billingFormat";
import { Button } from "../../shared/ui/button/Button";
import { InfoRows, type InfoRowItem } from "../../shared/ui/info-row/InfoRows";
import { InlineAlert } from "../../shared/ui/inline-alert/InlineAlert";
import { NoticeBox } from "../../shared/ui/notice-box/NoticeBox";
import {
  APPROVED_REVOKE_BY_MAIL_COPY,
  APPROVED_REVOKE_CONTACT_COPY,
  APPROVED_REVOKE_HERE_COPY,
  CREDIT_CONSENT_COPY,
  REVOKE_HERE_BUTTON_LABEL,
  REVOKE_MAIL_FAILED_WARNING,
} from "./guardianConsentCopy";
import { GuardianResultView } from "./GuardianResultView";
import { GuardianRevokedResult, type GuardianRevokeFlow } from "./GuardianRevokeView";
import type { GuardianConsentPageState } from "./useGuardianConsent";

type ResultState = Extract<GuardianConsentPageState, { kind: "result" }>;

interface GuardianConsentResultProps {
  state: ResultState;
  /** 6B 안 철회 흐름(`useGuardianConsent().revokeFlow`). */
  revokeFlow: GuardianRevokeFlow;
  /** 승인 직후 철회 토큰이 메모리에 있음 → "동의 철회하기" 버튼. */
  canRevokeHere: boolean;
}

function validPlan(plan: GuardianConsentView["plan"] | undefined): GuardianConsentView["plan"] | null {
  return plan && typeof plan.name === "string" && typeof plan.amount === "number" ? plan : null;
}

/** 6B 승인 결과(Figma BILL-6B `507:3201`). */
function ApprovedResult({ state, revokeFlow, canRevokeHere }: GuardianConsentResultProps) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const previousKindRef = useRef(revokeFlow.state.kind);
  const flowKind = revokeFlow.state.kind;

  // 확인 모달을 닫거나(취소) 철회가 실패하면 초점을 다시 버튼으로(모달이 닫히면 초점이 body로 빠진다).
  useEffect(() => {
    const previous = previousKindRef.current;
    previousKindRef.current = flowKind;
    if ((previous === "confirming" || previous === "revoking") && (flowKind === "idle" || flowKind === "error"))
      buttonRef.current?.focus();
  }, [flowKind]);

  const plan = validPlan(state.plan);
  const { credit } = state;
  const who = state.studentNickname ? `${state.studentNickname} 님이` : "학생이";
  const mailFailed = canRevokeHere && state.revokeAvailable === false;
  // 메일도 못 갔고 이 화면에도 철회 수단이 없다(승인 응답 이상) → 메일 안내 대신 문의 안내.
  const noRevokePath = !canRevokeHere && state.revokeAvailable === false;
  const secondParagraph = mailFailed
    ? null
    : canRevokeHere
      ? credit
        ? CREDIT_CONSENT_COPY.approvedRevokeHere
        : APPROVED_REVOKE_HERE_COPY
      : noRevokePath
        ? APPROVED_REVOKE_CONTACT_COPY
        : credit
          ? CREDIT_CONSENT_COPY.approvedRevokeByMail
          : APPROVED_REVOKE_BY_MAIL_COPY;
  const rows: InfoRowItem[] = [
    ...(state.decidedAt ? [{ label: "동의 일시", value: formatKstDateTime(state.decidedAt) }] : []),
    ...(credit
      ? [{ label: "동의한 조건", value: `크레딧 충전 · ${formatWon(credit.amount)}원 · ${formatWon(credit.totalCredits)}크레딧` }]
      : []),
    ...(plan
      ? [{ label: "동의한 조건", value: `${plan.name} · 월 ${formatWon(plan.amount)}원 · 매월 자동결제` }]
      : []),
  ];

  return (
    <GuardianResultView
      result="approved"
      focusOnMount={state.afterDecision === true}
      paragraphs={[
        credit ? `${who} 이제 크레딧을 충전할 수 있어요.` : `${who} 이제 ${plan ? `${plan.name} ` : ""}구독을 신청할 수 있어요.`,
        ...(secondParagraph ? [secondParagraph] : []),
      ]}
      extra={
        <>
          {rows.length > 0 ? <InfoRows rows={rows} /> : null}
          {mailFailed ? (
            <NoticeBox>
              <p>
                <strong className="font-bold">{REVOKE_MAIL_FAILED_WARNING}</strong>
              </p>
            </NoticeBox>
          ) : null}
          {canRevokeHere ? (
            <InlineAlert message={revokeFlow.state.kind === "error" ? revokeFlow.state.message : null} />
          ) : null}
        </>
      }
      action={
        canRevokeHere ? (
          <Button
            ref={buttonRef}
            variant="primary"
            disabled={flowKind === "revoking"}
            onClick={revokeFlow.askConfirm}
          >
            {REVOKE_HERE_BUTTON_LABEL}
          </Button>
        ) : undefined
      }
    />
  );
}

/**
 * 보호자 동의 링크의 결과 화면(6B 승인 / 6C 거절 / 6D 철회 / 만료·잘못된 링크). 서버 시각 필드는 문자열일 때만 행으로 보인다.
 * 6B에서 철회하면 같은 자리에 철회 결과(6D와 같은 `GuardianRevokedResult`).
 */
export function GuardianConsentResult({ state, revokeFlow, canRevokeHere }: GuardianConsentResultProps) {
  // 6B 안 철회 뒤 결과 — 버튼이 사라지므로 제목으로 초점.
  if (revokeFlow.state.kind === "revoked")
    return <GuardianRevokedResult response={revokeFlow.state.response} credit={state.credit !== undefined} focusOnMount />;
  if (revokeFlow.state.kind === "invalid") return <GuardianResultView result="invalid" focusOnMount />;
  const focusOnMount = state.afterDecision === true;

  switch (state.result) {
    case "approved":
      return <ApprovedResult state={state} revokeFlow={revokeFlow} canRevokeHere={canRevokeHere} />;
    case "declined":
      return (
        <GuardianResultView
          result="declined"
          studentNickname={state.studentNickname}
          focusOnMount={focusOnMount}
          paragraphs={state.credit ? [CREDIT_CONSENT_COPY.declined] : undefined}
          extra={
            state.decidedAt ? (
              <InfoRows rows={[{ label: "처리 일시", value: formatKstDateTime(state.decidedAt) }]} />
            ) : null
          }
        />
      );
    case "revoked":
      return (
        <GuardianRevokedResult
          response={state.revokedAt ? { revokedAt: state.revokedAt } : null}
          credit={state.credit !== undefined}
          focusOnMount={focusOnMount}
        />
      );
    default:
      return (
        <GuardianResultView
          result={state.result}
          studentNickname={state.studentNickname}
          focusOnMount={focusOnMount}
        />
      );
  }
}
