import {
  OVERSEAS_TRANSFER_TABLE_CAPTION,
  OVERSEAS_TRANSFER_TABLE_HEADERS,
  OVERSEAS_TRANSFER_TABLE_ROWS,
} from "../../lib/legal/overseasTransferCopy";
import { FOCUS_RING } from "../focus/focusRing";
import { FOOTNOTE_LABEL, FOOTNOTE_SIZE } from "../page-shell/layoutStyles";

/**
 * 표 칸 — 공용 Footnote 상수를 쓴다: 머리 칸은 `FOOTNOTE_LABEL`(13/18 590 secondary), 본문 칸은 `FOOTNOTE_SIZE`(13/18) + primary 글자
 * (`FOOTNOTE`는 secondary라 색이 겹치지 않게 크기 상수만 쓴다). 위 정렬, 칸 사이 `space/12`. 결정 필요: Figma 표 프레임 없음.
 */
const HEAD_CELL = `${FOOTNOTE_LABEL} py-2 pr-3 text-left align-bottom`;
const BODY_CELL = `text-label-primary ${FOOTNOTE_SIZE} py-2 pr-3 text-left align-top`;
const ROW_HEAD_CELL = `${BODY_CELL} font-[590]`;

/**
 * 국외 이전 표(개인정보처리방침 v1.1 §6과 같은 내용). 네이티브 `<table>` + `<th scope>`. 좁은 폭에서는 표만 가로 스크롤한다 —
 * 스크롤 영역은 키보드로 닿도록 `tabIndex=0` + `role="region"`(이름은 표 제목과 같다, WCAG 2.1.1).
 * 기존 회원 동의(`/consent/overseas`)·관리 화면과 개정본 가입 동의(게이트·`/register`·랜딩 사전 단계)가 함께 쓴다(정책 2026-12 P1b 승격).
 */
export function OverseasTransferTable() {
  return (
    <div role="region" aria-label={OVERSEAS_TRANSFER_TABLE_CAPTION} tabIndex={0} className={`w-full overflow-x-auto ${FOCUS_RING}`}>
      <table className="w-full break-keep">
        <caption className="sr-only">{OVERSEAS_TRANSFER_TABLE_CAPTION}</caption>
        <thead>
          <tr className="border-separator border-b">
            {OVERSEAS_TRANSFER_TABLE_HEADERS.map((header) => (
              <th key={header} scope="col" className={HEAD_CELL}>
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {OVERSEAS_TRANSFER_TABLE_ROWS.map((row) => (
            <tr key={row.recipient} className="border-separator border-b">
              <th scope="row" className={ROW_HEAD_CELL}>
                {row.recipient}
              </th>
              <td className={BODY_CELL}>{row.country}</td>
              <td className={BODY_CELL}>{row.items}</td>
              <td className={BODY_CELL}>{row.timing}</td>
              <td className={BODY_CELL}>{row.purpose}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
