import { env } from "../../config/env";
import { IdentityVerificationError, type IdentityVerificationResult, type IdentityVerifier } from "./identityVerifier";
import { createPortoneIdentityVerifier } from "./portoneIdentityVerifier";

/**
 * 본인확인 서비스. 보호자 결제 동의 화면(`guardianConsentService` startIdentity·completeIdentity)에 연결했다(2026-12-24).
 * 만 14세 미만 가입 흐름에는 아직 연결하지 않았다(법률 검토 뒤, D1).
 * `IDENTITY_VERIFICATION_ENABLED=true`이고 `PORTONE_API_SECRET`·`PORTONE_STORE_ID`·`PORTONE_IDENTITY_CHANNEL_KEY`가 있어야 열린다.
 * 닫혀 있으면 `available=false`이고 `verify`는 `disabled` 오류를 던진다 — 호출 측은 이때 만 19세 미만 결제를 막는다(POLICY §9).
 */
export interface IdentityVerificationService {
  readonly available: boolean;
  /** 브라우저 SDK에 넘길 공개값(열려 있을 때만). */
  readonly publicConfig: { storeId: string; channelKey: string } | null;
  verify(identityVerificationId: string, expectedName: string): Promise<IdentityVerificationResult>;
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
    verify(identityVerificationId, expectedName) {
      if (!available) return Promise.reject(new IdentityVerificationError("disabled"));
      return impl.verify(identityVerificationId, expectedName);
    },
  };
}

/** 닫힌 본인확인(주입하지 않았을 때의 기본값). 업체 호출을 만들지 않는다. */
export const DISABLED_IDENTITY_VERIFICATION: IdentityVerificationService = {
  available: false,
  publicConfig: null,
  verify: () => Promise.reject(new IdentityVerificationError("disabled")),
};
