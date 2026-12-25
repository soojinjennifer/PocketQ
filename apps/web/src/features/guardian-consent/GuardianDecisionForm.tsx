import { useId, useState } from "react";
import { Button } from "../../shared/ui/button/Button";
import { PanelCard } from "../../shared/ui/card/PanelCard";
import { Checkbox } from "../../shared/ui/checkbox/Checkbox";
import { InlineAlert } from "../../shared/ui/inline-alert/InlineAlert";
import { TextField } from "../../shared/ui/input/TextField";
import { NoticeBox } from "../../shared/ui/notice-box/NoticeBox";
import { CENTERED_PILL, HEADLINE, SUBHEADLINE } from "../../shared/ui/page-shell/layoutStyles";

interface GuardianDecisionFormProps {
  /** 미성년자 계약 안내(서버 문구, 민법 제5조). */
  minorContractNotice: string;
  deciding: boolean;
  error: string | null;
  /** 승인에 본인확인이 필요하면 그 상태. 필요 없으면 null(이름만으로 승인). 거절은 본인확인 없이 된다(D9). */
  identity: { verified: boolean } | null;
  onDecide: (decision: "approve" | "decline", guardianNameConfirm: string) => void;
}

/** 미성년자 계약 안내 + 보호자 이름 재입력 + 동의/거절(Figma `490:264`(유력, 2026-11-29 재매핑) 오른쪽, Q-O4). 페이지 h1은 결제 조건 카드 하나 — 여기는 h2. 이름을 입력해야 두 버튼이 켜진다. */
export function GuardianDecisionForm({
  minorContractNotice,
  deciding,
  error,
  identity,
  onDecide,
}: GuardianDecisionFormProps) {
  const titleId = useId();
  const hintId = useId();
  const approveHintId = useId();
  const relationshipId = useId();
  const [relationshipConfirmed, setRelationshipConfirmed] = useState(false);
  const [name, setName] = useState("");
  const ready = name.trim().length > 0 && !deciding;
  const canApprove = ready && (identity === null || (identity.verified && relationshipConfirmed));

  return (
    <PanelCard variant="form" as="section" aria-labelledby={titleId}>
      <h2 id={titleId} className={HEADLINE}>
        미성년자 계약 안내
      </h2>
      <NoticeBox>
        <p>{minorContractNotice}</p>
      </NoticeBox>
      <TextField
        label="보호자 이름 확인"
        placeholder="보호자 이름을 입력해 주세요"
        name="guardianNameConfirm"
        value={name}
        onChange={setName}
        autoComplete="off"
        maxLength={60}
        disabled={deciding}
      />
      {identity?.verified ? (
        <label htmlFor={relationshipId} className="flex min-h-11 cursor-pointer items-center gap-3">
          <Checkbox
            id={relationshipId}
            checked={relationshipConfirmed}
            disabled={deciding}
            onChange={setRelationshipConfirmed}
          />
          <span className={`text-label-primary ${SUBHEADLINE}`}>학생의 법정대리인(부모 또는 후견인)입니다</span>
        </label>
      ) : null}
      <InlineAlert message={error} />
      <Button
        variant="primary"
        disabled={!canApprove}
        aria-describedby={canApprove ? undefined : approveHintId}
        onClick={() => onDecide("approve", name)}
      >
        동의합니다
      </Button>
      <Button
        variant="pill-glass"
        className={CENTERED_PILL}
        disabled={!ready}
        aria-describedby={ready ? undefined : hintId}
        onClick={() => onDecide("decline", name)}
      >
        동의하지 않습니다
      </Button>
      <p id={hintId} className="sr-only">
        보호자 이름을 입력하면 고를 수 있어요
      </p>
      <p id={approveHintId} className="sr-only">
        {identity === null
          ? "보호자 이름을 입력하면 고를 수 있어요"
          : identity.verified
            ? "보호자 이름을 입력하고 법정대리인임을 확인하면 고를 수 있어요"
            : "본인확인을 마치고 보호자 이름을 입력하면 고를 수 있어요"}
      </p>
    </PanelCard>
  );
}
