/**
 * 보호자 본인확인 결과 조회(POLICY §9: 포트원 V2 본인인증 + KG이니시스 통합인증 채널 — 휴대폰·간편인증, 기본 off).
 *
 * 서버 전용이다. 브라우저 SDK가 본인인증을 끝내고 넘긴 `identityVerificationId`로 업체 API를 다시 조회해 결과를 확인한다.
 * 돌려주는 값은 {verified, referenceId, isAdult, nameMatches}뿐이다 — 이름·전화번호·CI·DI·생년월일은 저장하지도, 호출자에게 넘기지도 않는다.
 * 이름은 어댑터 안에서 기대하는 이름과 비교만 하고 버린다(2026-12-31 오너 결정, L1 §4.5 D4 개정).
 */

export interface IdentityVerificationResult {
  verified: boolean;
  /** 업체 본인인증 id(동의 이력 `verification_reference`에 넣을 값). 확인되지 않으면 null. */
  referenceId: string | null;
  /** 한국 시간 오늘 기준 만 19세 이상이면 true. 확인되지 않았거나 생년월일을 읽지 못하면 null. */
  isAdult: boolean | null;
  /** 본인인증한 사람의 이름이 기대한 이름과 같으면 true. 확인되지 않았거나 이름을 읽지 못하면 null. */
  nameMatches: boolean | null;
}

export type IdentityVerificationErrorKind = "disabled" | "not_configured" | "invalid_id" | "not_found" | "auth" | "provider" | "timeout" | "network" | "invalid_response";

export class IdentityVerificationError extends Error {
  constructor(
    readonly kind: IdentityVerificationErrorKind,
    readonly status: number | null = null,
  ) {
    super(`본인확인 조회 실패(${kind}${status !== null ? ` ${status}` : ""})`);
    this.name = "IdentityVerificationError";
  }
}

export interface IdentityVerifier {
  /** `expectedName`: 본인인증한 사람이어야 하는 이름(학생이 적은 보호자 이름). 비교에만 쓴다. */
  verify(identityVerificationId: string, expectedName: string): Promise<IdentityVerificationResult>;
}

/** 민법상 성년(만 19세). */
export const ADULT_AGE = 19;

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

/**
 * 생년월일(`YYYY-MM-DD`)과 시각으로 한국 시간 기준 만 나이 성년 여부. 형식이 틀리거나 존재하지 않는 날짜면 null.
 * 2월 29일생은 평년에 3월 1일부터 한 살 더 먹는 것으로 본다(날짜 비교 `MM-DD >= 생일`).
 */
export function isAdultInKst(birthDate: string, now: Date, adultAge: number = ADULT_AGE): boolean | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(birthDate);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  const kst = new Date(now.getTime() + KST_OFFSET_MS);
  const todayYear = kst.getUTCFullYear();
  const todayMonth = kst.getUTCMonth() + 1;
  const todayDay = kst.getUTCDate();
  const hadBirthday = todayMonth > month || (todayMonth === month && todayDay >= day);
  const age = todayYear - year - (hadBirthday ? 0 : 1);
  return age >= adultAge;
}
