import type { ReactNode } from "react";

export interface InfoRowItem {
  label: string;
  value: ReactNode;
}

interface InfoRowsProps {
  rows: readonly InfoRowItem[];
}

/**
 * Figma `487:19` 정보 행 묶음 — `<dl>` 안 `<div><dt><dd>`. 왼쪽 이름(secondary), 오른쪽 값(Semibold primary).
 * 결제 조건(구독 신청·보호자 동의)·보호자 동의 대기 정보에 쓴다. 좁은 폭(휴대폰)에서는 이름은 줄지 않고 값이 줄바꿈되며,
 * `sm` 이상에서는 이름이 늘고 값은 한 줄로 오른쪽에 붙는다.
 */
export function InfoRows({ rows }: InfoRowsProps) {
  return (
    <dl className="flex flex-col">
      {rows.map((row) => (
        <div
          key={row.label}
          className="border-separator flex items-center gap-4 border-b py-3 text-[15px] leading-[20px]"
        >
          <dt className="text-label-secondary shrink-0 sm:min-w-0 sm:flex-1">{row.label}</dt>
          <dd className="text-label-primary min-w-0 flex-1 text-right font-[590] break-keep sm:flex-none sm:shrink-0 sm:whitespace-nowrap">
            {row.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
