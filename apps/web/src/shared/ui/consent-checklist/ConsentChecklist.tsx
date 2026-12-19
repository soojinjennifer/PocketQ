import { Fragment, useId } from "react";
import { Checkbox } from "../checkbox/Checkbox";
import { FOOTNOTE } from "../page-shell/layoutStyles";
import { TEXT_LINK_STYLE } from "../text-link/textLinkStyle";

export interface ConsentChecklistRow<K extends string> {
  key: K;
  label: string;
  /** 문서 링크(새 탭). 라벨 밖 형제로 두어 링크를 눌러도 체크가 바뀌지 않는다. */
  link?: { href: string; documentName: string };
  /**
   * 라벨 앞 표기. 기본 `"required"`("(필수)" — 기존 DOM 그대로). `"none"`은 표기 없이 문구만 쓴다(국외 이전 묶음처럼 각각 고르는 동의).
   * `"optional"`은 "(선택)"(secondary, 같은 굵기) — 필수 행 사이의 선택 동의(개정본 가입의 AI 처리 국외 이전, D-12). 결정 필요: Figma 표기 없음.
   */
  requirement?: "required" | "optional" | "none";
  /** 행 아래 보조 설명(Footnote secondary, 예: 거부 시 효과). 체크박스의 `aria-describedby`로 연결한다. */
  description?: string;
}

interface ConsentChecklistProps<K extends string> {
  rows: readonly ConsentChecklistRow<K>[];
  value: Record<K, boolean>;
  onChange: (next: Record<K, boolean>) => void;
  /** sr-only fieldset 이름(예: "가입 동의 (모두 필수)"). */
  legend: string;
  /**
   * boxed(기본): 흰 카드 + 구분선(가입 동의 — 기존 DOM 그대로). plain: 배경·구분선 없는 행(구독 신청 `504:1377`, 흰 카드 안).
   */
  variant?: "boxed" | "plain";
  /** 제출 중에는 체크박스를 비활성화한다. 문서 링크는 계속 열 수 있다. */
  disabled?: boolean;
  /** 넘기면 이 id로 sr-only 안내(`hintText`)를 렌더한다. 호출부는 같은 id를 제출 버튼의 `aria-describedby`에 연결한다(A-5). */
  hintId?: string;
  hintText?: string;
}

/**
 * 필수 동의 체크리스트 표시부(F9 — `features/auth`의 가입 동의에서 승격, 결제 구독 동의와 공유). 제어 컴포넌트다.
 * 행 정의(문구·링크)는 사용하는 feature가 넘긴다.
 *
 * - boxed 카드: `InputGroup`과 같은 `bg-bg-elevated rounded-[14px]` + `bg-separator` 구분선. 포커스 링이 잘리지 않게 `overflow-hidden`을 쓰지 않는다.
 * - 행: `<label>`이 체크박스와 문구를 감싸 행 왼쪽 끝부터 링크 직전까지가 토글 영역(44pt 이상)이다.
 * - 접근 가능한 이름은 보이는 라벨 전체이며 `aria-label`을 쓰지 않는다(WCAG 2.5.3).
 * - 라벨 스타일(16/21, "(필수)" brand)은 두 variant가 같다 — 결정 필요 D-7(Figma "[필수]" 표기·글꼴 차이).
 */
export function ConsentChecklist<K extends string>({
  rows,
  value,
  onChange,
  legend,
  variant = "boxed",
  disabled = false,
  hintId,
  hintText,
}: ConsentChecklistProps<K>) {
  const idPrefix = useId();
  const boxed = variant === "boxed";

  return (
    <>
      <fieldset
        className={
          boxed ? "bg-bg-elevated min-w-0 rounded-[14px] break-keep" : "min-w-0 break-keep"
        }
      >
        <legend className="sr-only">{legend}</legend>
        {rows.map((row, index) => {
          const checkboxId = `${idPrefix}-${row.key}`;
          const descriptionId = row.description ? `${checkboxId}-description` : undefined;
          const cursor = disabled ? "cursor-not-allowed" : "cursor-pointer";
          const labelClassName = boxed
            ? `flex min-h-11 flex-1 items-center gap-3 py-2 pl-4 ${cursor} ${row.link ? "pr-2" : "pr-4"}`
            : `flex min-h-11 flex-1 items-center gap-3 py-2.5 ${cursor}${row.link ? " pr-2" : ""}`;
          return (
            <Fragment key={row.key}>
              {boxed && index > 0 ? <div className="bg-separator h-px" /> : null}
              <div className="flex items-stretch">
                <label htmlFor={checkboxId} className={labelClassName}>
                  <Checkbox
                    id={checkboxId}
                    checked={value[row.key]}
                    disabled={disabled}
                    onChange={(checked) => onChange({ ...value, [row.key]: checked })}
                    {...(descriptionId ? { "aria-describedby": descriptionId } : {})}
                  />
                  <span className="text-label-primary text-[16px] leading-[21px]">
                    {row.requirement === "none" ? (
                      row.label
                    ) : row.requirement === "optional" ? (
                      <>
                        <span className="text-label-secondary font-[590]">(선택)</span> {row.label}
                      </>
                    ) : (
                      <>
                        <span className="text-brand font-[590]">(필수)</span> {row.label}
                      </>
                    )}
                  </span>
                </label>
                {row.link ? (
                  <a
                    href={row.link.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={`${TEXT_LINK_STYLE} inline-flex min-h-11 min-w-11 items-center justify-center ${boxed ? "pr-4 pl-2" : "pl-2"}`}
                  >
                    {/* 공백은 sr-only 안이 아닌 보이는 텍스트 쪽에 둔다(접근 가능한 이름 "이용약관 보기 (새 탭)").
                        inline-flex 안에서 앞뒤 공백은 화면에 드러나지 않는다. */}
                    <span className="sr-only">{row.link.documentName}</span>
                    {" 보기 "}
                    <span className="sr-only">(새 탭)</span>
                  </a>
                ) : null}
              </div>
              {descriptionId ? (
                <p id={descriptionId} className={`${FOOTNOTE} pb-2 ${boxed ? "pr-4 pl-13" : "pl-9"}`}>
                  {row.description}
                </p>
              ) : null}
            </Fragment>
          );
        })}
      </fieldset>
      {hintId ? (
        <p id={hintId} className="sr-only">
          {hintText}
        </p>
      ) : null}
    </>
  );
}
