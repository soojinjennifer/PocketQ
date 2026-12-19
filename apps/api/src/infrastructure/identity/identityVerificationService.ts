import { env } from "../../config/env";
import { IdentityVerificationError, type IdentityVerificationResult, type IdentityVerifier } from "./identityVerifier";
import { createPortoneIdentityVerifier } from "./portoneIdentityVerifier";

/**
 * 본인확인 서비스(내보내기만 한다 — 보호자 결제·만 14세 미만 가입 흐름에는 아직 연결하지 않았다).
 * `IDENTITY_VERIFICATION_ENABLED=true`이고 `PORTONE_API_SECRET`·`PORTONE_STORE_ID`가 있어야 열린다. 닫혀 있으면 `available=false`이고
 * `verify`는 `disabled` 오류를 던진다 — 호출 측은 이때 만 19세 미만 결제·만 14세 미만 가입을 막는다(POLICY §9).
 */
export interface IdentityVerificationService {
  readonly available: boolean;
  /** 브라우저 SDK에 넘길 공개값(열려 있을 때만). */
  readonly publicConfig: { storeId: string; channelKey: string } | null;
  verify(identityVerificationId: string): Promise<IdentityVerificationResult>;
}

export interface IdentityVerificationConfig {
  enabled: boolean;
  apiSecret: string;
  storeId: string;
  channelKey: string;
}

export function createIdentityVerificationService(
  config: IdentityVerificationConfig = {
    enabled: env.identityVerificationEnabled,
    apiSecret: env.portoneApiSecret,
    storeId: env.portoneStoreId,
    channelKey: env.portoneIdentityChannelKey,
  },
  verifier?: IdentityVerifier,
): IdentityVerificationService {
  const configured = config.apiSecret.trim() !== "" && config.storeId.trim() !== "" && config.channelKey.trim() !== "";
  const available = config.enabled && (verifier !== undefined || configured);
  const impl =
    verifier ??
    createPortoneIdentityVerifier({ apiSecret: config.apiSecret, storeId: config.storeId, channelKey: config.channelKey });
  return {
    available,
    publicConfig: available ? { storeId: config.storeId.trim(), channelKey: config.channelKey.trim() } : null,
    verify(identityVerificationId) {
      if (!available) return Promise.reject(new IdentityVerificationError("disabled"));
      return impl.verify(identityVerificationId);
    },
  };
}
