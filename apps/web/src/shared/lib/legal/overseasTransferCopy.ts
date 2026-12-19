import type { OverseasTransferBundle } from "validation";

/**
 * 개인정보 국외 이전(처리방침 v1.1 §6) 표·묶음 문구. 기존 회원 동의 화면(`features/overseas-consent`)과 개정본 가입 동의
 * (`features/auth`)가 함께 쓴다(feature 간 직접 참조 금지 → shared 승격, 정책 2026-12 P1b).
 * 표·거부 효과는 `apps/web/public/privacy-v1.1.html` §6과 같은 내용이다 — 방침 표가 바뀌면 여기와 `validation`의
 * `OVERSEAS_TRANSFER_DOCUMENT_VERSION`을 함께 바꾼다.
 * 묶음 행 문구는 초안 — 오너·법률 검토 대기. 결정 필요: Figma 프레임 없음.
 */

export interface OverseasTransferTableRow {
  recipient: string;
  country: string;
  items: string;
  timing: string;
  purpose: string;
}

export const OVERSEAS_TRANSFER_TABLE_CAPTION = "개인정보 국외 이전 내용";

export const OVERSEAS_TRANSFER_TABLE_HEADERS = [
  "이전받는 자 (연락처)",
  "국가",
  "이전 항목",
  "시기·방법",
  "목적·보유 기간",
] as const;

export const OVERSEAS_TRANSFER_TABLE_ROWS: readonly OverseasTransferTableRow[] = [
  {
    recipient: "Supabase, Inc. (privacy@supabase.io)",
    country: "인도 (뭄바이)",
    items: "회원 정보, 학습 기록, 이용권 관리 정보, 결제·크레딧·동의 기록",
    timing: "가입·이용·결제 시 암호화 통신(HTTPS)으로 전송",
    purpose: "회원 인증·데이터 저장. 개인정보처리방침 1번·2번의 보유 기간까지",
  },
  {
    recipient: "Render Services, Inc. (privacy@render.com)",
    country: "싱가포르",
    items: "요청 처리 중 거쳐 가는 정보, 접속 기록",
    timing: "이용 시 암호화 통신(HTTPS)으로 전송",
    purpose: "서버 운영. 처리 후 삭제(접속 기록은 3개월)",
  },
  {
    recipient: "OpenAI, L.L.C. (privacy@openai.com)",
    country: "미국 등",
    items: "문제 사진·필기 이미지, 문제·풀이 글자, 질문 내용(이름·이메일은 보내지 않음)",
    timing: "국내 Mondrian AI(Runyour)를 거쳐 AI 기능을 이용할 때마다 암호화 통신(HTTPS)으로 전송",
    purpose: "인식, 풀이·진단·대화 생성. 최대 30일 보관 후 삭제",
  },
];

export interface OverseasConsentRowCopy {
  key: OverseasTransferBundle;
  label: string;
  /** 거부 시 효과(체크박스 설명). */
  refusal: string;
}

export const OVERSEAS_CONSENT_ROW_BY_BUNDLE: Record<
  OverseasTransferBundle,
  OverseasConsentRowCopy
> = {
  storage: {
    key: "storage",
    label: "계정·학습 기록 저장과 서버 운영(Supabase, Render)을 위한 국외 이전에 동의합니다",
    refusal:
      "동의하지 않으면 계정을 만들거나 학습 기능을 이용할 수 없어요. 로그인하지 않고 볼 수 있는 안내 화면은 계속 볼 수 있어요.",
  },
  ai_processing: {
    key: "ai_processing",
    label:
      "AI 풀이 요청 처리(Mondrian AI(Runyour)를 통해 OpenAI가 처리)를 위한 국외 이전에 동의합니다",
    refusal:
      "동의하지 않으면 문제 인식과 AI 풀이·진단·질문 기능을 이용할 수 없어요. 저장된 학습 기록은 볼 수 있어요.",
  },
};

/** 화면 순서(표와 같은 storage → ai_processing). */
export const OVERSEAS_CONSENT_ROWS: readonly OverseasConsentRowCopy[] = [
  OVERSEAS_CONSENT_ROW_BY_BUNDLE.storage,
  OVERSEAS_CONSENT_ROW_BY_BUNDLE.ai_processing,
];

/** 처리방침 전문(국외 이전은 6번). 결정 필요 X-7: 방침 HTML에 번호별 앵커가 없어 문서 전체를 가리킨다. */
export const OVERSEAS_PRIVACY_HREF = "/privacy-v1.1.html";
