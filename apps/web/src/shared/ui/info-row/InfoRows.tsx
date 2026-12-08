import type { ReactNode } from "react";

export interface InfoRowItem {
  label: string;
  value: ReactNode;
  /**
   * 긴 값(서버 문장 — 보호자 동의 6A 해지 방법·환불 기준, Q-12)을 모든 폭에서 줄바꿈한다. 기본 `false`는 기존 DOM 그대로
   * (`sm` 이상 값 한 줄). `true`면 이름은 줄지 않고 값이 남은 폭을 채우며 줄바꿈된다(오른쪽 정렬 유지). 공백 없는 긴 단어(URL 등)도
   * 넘치지 않게 `wrap-anywhere`.
   */
  wrap?: boolean;
}

interface InfoRowsProps {
  rows: readonly InfoRowItem[];
}

const LABEL_STYLE = "text-label-secondary shrink-0";
const VALUE_STYLE = "text-label-primary min-w-0 flex-1 text-right font-[590] break-keep";

/**
 * Figma `487:19` 정보 행 묶음 — `<dl>` 안 `<div><dt><dd>`. 왼쪽 이름(secondary), 오른쪽 값(Semibold primary).
 * 결제 조건(구독 신청·보호자 동의)·보호자 동의 대기 정보에 쓴다. 좁은 폭(휴대폰)에서는 이름은 줄지 않고 값이 줄바꿈되며,
 * `sm` 이상에서는 이름이 늘고 값은 한 줄로 오른쪽에 붙는다(`wrap` 행은 모든 폭에서 줄바꿈).
 */
export function InfoRows({ rows }: InfoRowsProps) {
  return (
    <dl className="flex flex-col">
      {rows.map((row) => (
        <div
          key={row.label}
          className="border-separator flex items-center gap-4 border-b py-3 text-[15px] leading-[20px]"
        >
          <dt className={row.wrap ? LABEL_STYLE : `${LABEL_STYLE} sm:min-w-0 sm:flex-1`}>
            {row.label}
          </dt>
          <dd
            className={
              row.wrap
                ? `${VALUE_STYLE} wrap-anywhere`
                : `${VALUE_STYLE} sm:flex-none sm:shrink-0 sm:whitespace-nowrap`
            }
          >
            {row.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
