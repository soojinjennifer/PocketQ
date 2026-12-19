import type { OverseasTransferBundle } from "validation";

/**
 * 기존 회원 국외 이전 동의 화면 문구(`/consent/overseas`, 오너 결정 2026-12-19: 이메일로 동의 요청). 표·거부 효과는
 * `apps/web/public/privacy-v1.1.html` §6과 같은 내용이다 — 방침 표가 바뀌면 여기와 `validation`의 `OVERSEAS_TRANSFER_DOCUMENT_VERSION`을 함께 바꾼다.
 * 메일을 열거나 링크를 누르는 것만으로는 동의가 아니다 — 이 화면에서 직접 고르고 저장해야 기록된다.
 * 결정 필요: Figma 프레임 없음(화면 구조·문구 확정 전).
 */

export interface OverseasTransferTableRow {
  recipient: string;
  country: string;
  items: string;
  timing: string;
  purpose: string;
}

export const OVERSEAS_TRANSFER_TABLE_CAPTION = "개인정보 국외 이전 내용";

export const OVERSEAS_TRANSFER_TABLE_HEADERS = ["이전받는 자 (연락처)", "국가", "이전 항목", "시기·방법", "목적·보유 기간"] as const;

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
    country: "미국",
    items: "문제 사진·필기 이미지, 문제·풀이 글자, 질문 내용(이름·이메일은 보내지 않음)",
    timing: "국내 Mondrian AI(Runyour)를 거쳐 AI 기능을 이용할 때마다 암호화 통신(HTTPS)으로 전송",
    purpose: "인식, 풀이·진단·대화 생성. OpenAI API 정책에 따른 기간 보관 후 삭제",
  },
];

export interface OverseasConsentRowCopy {
  key: OverseasTransferBundle;
  label: string;
  /** 거부 시 효과. */
  refusal: string;
}

export const OVERSEAS_CONSENT_ROWS: readonly OverseasConsentRowCopy[] = [
  {
    key: "storage",
    label: "계정·학습 기록 저장과 서버 운영(Supabase, Render)을 위한 국외 이전에 동의합니다",
    refusal: "동의하지 않으면 계정을 만들거나 학습 기능을 이용할 수 없어요. 로그인하지 않고 볼 수 있는 안내 화면은 계속 볼 수 있어요.",
  },
  {
    key: "ai_processing",
    label: "AI 풀이 요청 처리(Mondrian AI를 거친 OpenAI)를 위한 국외 이전에 동의합니다",
    refusal: "동의하지 않으면 문제 인식과 AI 풀이·진단·질문 기능을 이용할 수 없어요. 저장된 학습 기록은 볼 수 있어요.",
  },
];

export const OVERSEAS_CONSENT_COPY = {
  pageTitle: "해외 서버 이용 동의",
  cardTitle: "개인정보 국외 이전 동의",
  description: "수풀잉은 아래 해외 업체의 서버를 이용해요. 항목마다 따로 고를 수 있고, 고르지 않은 항목은 동의하지 않은 것으로 남아요.",
  notice: [
    "이 화면에서 직접 고르고 저장해야 동의로 기록돼요. 안내 메일을 열거나 링크를 누른 것만으로는 동의가 아니에요.",
    "동의를 철회하려면 개인정보처리방침에 적힌 개인정보 보호책임자 이메일로 알려 주세요.",
  ],
  legend: "국외 이전 동의 항목",
  privacyLinkLabel: "개인정보처리방침 6번 전문 보기",
  privacyHref: "/privacy-v1.1.html",
  submit: "동의하고 저장",
  later: "나중에",
  noneSelected: "동의할 항목을 하나 이상 골라 주세요.",
  saveFailed: "동의 내용을 저장하지 못했어요. 다시 시도해 주세요.",
  savedTitle: "동의 내용을 저장했어요",
  savedDescription: "선택한 항목의 동의가 기록됐어요.",
  backToMyPage: "마이페이지로",
} as const;
