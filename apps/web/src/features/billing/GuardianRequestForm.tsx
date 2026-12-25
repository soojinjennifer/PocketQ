import { useId, useState, type FormEvent } from "react";
import type { GuardianConsentRequest, GuardianRelation } from "shared-types";
import { Button } from "../../shared/ui/button/Button";
import { PanelCard } from "../../shared/ui/card/PanelCard";
import { ChoiceGroup, type ChoiceOption } from "../../shared/ui/choice-group/ChoiceGroup";
import { TextField } from "../../shared/ui/input/TextField";
import { InlineAlert } from "../../shared/ui/inline-alert/InlineAlert";
import { ScreenTitle } from "../../shared/ui/screen-title/ScreenTitle";
import { billingErrorMessage } from "./billingErrors";
import { CENTERED_PILL, FOOTNOTE_LABEL, CARD_STACK } from "../../shared/ui/page-shell/layoutStyles";

const RELATIONS: readonly ChoiceOption<GuardianRelation>[] = [
  { value: "father", title: "부" },
  { value: "mother", title: "모" },
  { value: "legal_guardian", title: "그 밖의 법정대리인" },
];

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface GuardianRequestFormProps {
  onSubmit: (request: GuardianConsentRequest) => Promise<void>;
  /** 대기 화면에서 "정보 수정"으로 들어왔으면 돌아가기. */
  onCancel?: () => void;
  /** 제목 아래 설명. 기본은 구독 결제(5A), 충전은 `CREDIT_GUARDIAN_COPY.form`. */
  description?: string;
}

const SUBSCRIPTION_FORM_DESCRIPTION =
  "만 19세 미만은 결제 전에 보호자(법정대리인)의 동의가 필요해요. 입력한 이메일로 동의 링크를 보내요.";

/**
 * 보호자 정보 입력(Figma `507:3062` BILL-5A `Guardian Form` `507:3071`, L1 §4.5 2단계). 카드 하나 안에 모든 요소. 연락처는 이메일(Q19),
 * 형식 오류는 칸을 떠난 뒤에. 페이지 틀(`TitledPage` "보호자 동의" > "보호자 동의 요청")이 폭(560)을 정하고 카드는 `w-full`,
 * 배경은 연녹 `light green` 토큰, 카드 제목은 `<h3>`.
 */
export function GuardianRequestForm({ onSubmit, onCancel, description = SUBSCRIPTION_FORM_DESCRIPTION }: GuardianRequestFormProps) {
  const titleId = useId();
  const relationLabelId = useId();
  const hintId = useId();
  const [name, setName] = useState("");
  const [relation, setRelation] = useState<GuardianRelation | null>(null);
  const [email, setEmail] = useState("");
  const [emailTouched, setEmailTouched] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const trimmedName = name.trim();
  const emailValid = EMAIL_PATTERN.test(email.trim());
  const complete =
    trimmedName.length > 0 && trimmedName.length <= 30 && relation !== null && emailValid;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!complete || relation === null || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit({ guardianName: trimmedName, relation, email: email.trim() });
    } catch (submitError) {
      setError(billingErrorMessage(submitError, "보호자 동의 요청을 보내지 못했어요."));
      setSubmitting(false);
    }
  };

  return (
    <PanelCard variant="form" tone="light-green" as="section" aria-labelledby={titleId}>
      <form
        className={CARD_STACK}
        aria-labelledby={titleId}
        onSubmit={(event) => void handleSubmit(event)}
      >
        <ScreenTitle
          id={titleId}
          as="h3"
          title="보호자 동의를 요청해 주세요"
          description={description}
        />
        <TextField
          label="보호자 이름"
          name="guardianName"
          value={name}
          onChange={setName}
          placeholder="이름을 입력해 주세요"
          autoComplete="off"
          maxLength={30}
          disabled={submitting}
        />
        <div className="flex flex-col gap-1.5">
          <p id={relationLabelId} className={FOOTNOTE_LABEL}>
            관계
          </p>
          <ChoiceGroup
            variant="chip"
            labelledBy={relationLabelId}
            options={RELATIONS}
            value={relation}
            onChange={setRelation}
            disabled={submitting}
          />
        </div>
        <TextField
          label="보호자 이메일"
          name="guardianEmail"
          type="email"
          inputMode="email"
          autoComplete="email"
          placeholder="example@email.com"
          value={email}
          onChange={setEmail}
          onBlur={() => setEmailTouched(true)}
          disabled={submitting}
          error={emailTouched && !emailValid ? "이메일 주소를 확인해 주세요." : null}
        />
        <p className="text-label-secondary text-[13px] leading-[18px]">
          보호자 연락처는 동의 요청·동의 기록·철회 안내에만 사용해요.
        </p>
        <InlineAlert message={error} />
        <Button
          type="submit"
          variant="primary"
          disabled={!complete || submitting}
          aria-describedby={complete ? undefined : hintId}
        >
          보호자에게 동의 요청 보내기
        </Button>
        <p id={hintId} className="sr-only">
          이름, 관계, 이메일을 모두 입력하면 보낼 수 있어요
        </p>
        {onCancel ? (
          <Button
            variant="pill-glass"
            className={CENTERED_PILL}
            onClick={onCancel}
            disabled={submitting}
          >
            돌아가기
          </Button>
        ) : null}
      </form>
    </PanelCard>
  );
}
