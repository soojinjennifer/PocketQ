import type { Grade } from "shared-types";

/**
 * authenticate 미들웨어가 채우는 인증된 사용자 정보.
 * grade는 Supabase user_metadata.grade에서 추출하며, 없을 수 있다.
 */
export interface AuthenticatedUser {
  id: string;
  grade?: Grade;
  /** Supabase `auth.users.created_at`(ISO 문자열). profiles 행이 없는 회원의 체험 종료 계산에 쓴다(L1_BILLING §3.3). */
  createdAt?: string;
  /**
   * 가입 때 AI 처리(국외 이전 ai_processing)를 거부했다(`user_metadata.overseas_ai_processing === "decline"`, 정책 2026-12 P1b).
   * 서버 동의 기록이 없을 때만 AI 경로 게이트가 본다. 거부가 아니면 키를 만들지 않는다.
   */
  signupAiDeclined?: boolean;
}
