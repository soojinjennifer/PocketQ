import { loadScript } from "../../shared/lib/external-script/loadScript";

/** 포트원 V2 브라우저 SDK(본인인증). npm 의존성 없이 보호자 본인확인을 누를 때만 불러온다(2026-12-24 D2). */
export const PORTONE_SDK_URL = "https://cdn.portone.io/v2/browser-sdk.js";

/** 이 앱이 쓰는 최소 타입(`@portone/browser-sdk` 0.2.3 타입 정의 기준). */
export interface IdentityVerificationRequest {
  storeId: string;
  channelKey: string;
  identityVerificationId: string;
  /** 휴대폰처럼 화면이 이동하는 환경에서 돌아올 주소. */
  redirectUrl: string;
}

/** 화면 이동 없이 끝났을 때만 온다. 실패하면 `code`가 있다. */
export interface IdentityVerificationSdkResponse {
  code?: string;
}

interface PortOneSdk {
  requestIdentityVerification: (request: IdentityVerificationRequest) => Promise<IdentityVerificationSdkResponse | undefined>;
}

function readSdk(): PortOneSdk | null {
  const candidate = (window as unknown as { PortOne?: Partial<PortOneSdk> }).PortOne;
  return typeof candidate?.requestIdentityVerification === "function" ? (candidate as PortOneSdk) : null;
}

/** 본인인증 창을 연다. 휴대폰은 `redirectUrl`로 이동하므로 undefined가 오거나 돌아오지 않는다. SDK를 못 불러오면 reject. */
export async function requestIdentityVerification(
  request: IdentityVerificationRequest,
): Promise<IdentityVerificationSdkResponse | undefined> {
  await loadScript(PORTONE_SDK_URL);
  const sdk = readSdk();
  if (!sdk) throw new Error("포트원 SDK를 초기화하지 못했습니다.");
  return sdk.requestIdentityVerification(request);
}
