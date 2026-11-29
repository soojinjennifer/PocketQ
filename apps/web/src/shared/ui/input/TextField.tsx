import { useId, type HTMLAttributes } from "react";
import { FOOTNOTE_LABEL } from "../page-shell/layoutStyles";

interface TextFieldProps {
  label: string;
  name: string;
  value: string;
  onChange: (value: string) => void;
  type?: "text" | "email";
  inputMode?: HTMLAttributes<HTMLInputElement>["inputMode"];
  autoComplete?: string;
  placeholder?: string;
  maxLength?: number;
  disabled?: boolean;
  /** 오류 문구. 있으면 `aria-invalid` + `aria-describedby`로 연결하고 `role="alert"`로 알린다. */
  error?: string | null;
  /** 입력칸을 떠날 때(이메일 형식 오류를 입력 중이 아니라 떠난 뒤에 보여 줄 때). */
  onBlur?: () => void;
}

/**
 * 보이는 라벨이 있는 한 줄 입력칸(Figma `507:3062` 보호자 입력, `490:264`(유력, 2026-11-29 재매핑) 이름 재입력). 상자 모양은 `InputGroup`과 같은 14px·16/13 여백.
 * 결정 필요 D-2: 흰 카드 위 흰 상자라 비텍스트 대비가 낮다(Figma 수정 대기).
 */
export function TextField({
  label,
  name,
  value,
  onChange,
  type = "text",
  inputMode,
  autoComplete,
  placeholder,
  maxLength,
  disabled = false,
  error,
  onBlur,
}: TextFieldProps) {
  const inputId = useId();
  const errorId = useId();
  const hasError = typeof error === "string" && error.length > 0;

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={inputId} className={FOOTNOTE_LABEL}>
        {label}
      </label>
      <div className="bg-bg-elevated rounded-[14px] px-4 py-[13px]">
        <input
          id={inputId}
          name={name}
          type={type}
          inputMode={inputMode}
          autoComplete={autoComplete}
          placeholder={placeholder}
          maxLength={maxLength}
          disabled={disabled}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onBlur={onBlur}
          aria-invalid={hasError ? true : undefined}
          aria-describedby={hasError ? errorId : undefined}
          className="text-label-primary placeholder:text-label-tertiary w-full bg-transparent text-[16px] leading-[21px] outline-none"
        />
      </div>
      {hasError ? (
        <p id={errorId} role="alert" className="text-label-secondary text-[13px] leading-[18px]">
          {error}
        </p>
      ) : null}
    </div>
  );
}
