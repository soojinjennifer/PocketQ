import type { AppleRuntimeConfig } from "./appleConfig";
import { createLibraryAppleClients } from "./appleLibraryAdapter";
import { createVerifiedServerApi, type AppleRawServerApi, type AppleServerApi, type AppleVerifier } from "./applePorts";

export interface AppleClients {
  verifier: AppleVerifier;
  api: AppleServerApi;
}

export type AppleClientsFactory = (config: AppleRuntimeConfig) => AppleClients;

/**
 * Apple 설정이 열렸을 때만 검증기·API 클라이언트를 만든다(`resolveTossClient` 패턴). 서비스는 설정이 ok일 때만 이 함수를 부른다.
 * 한 번 만든 인스턴스를 재사용한다(설정은 기동 시 한 번 정해진다). 테스트는 `create`로 fake 원본 API와 테스트 루트 검증기를 넣는다.
 */
export function createLazyAppleClientsFactory(
  create: (config: AppleRuntimeConfig) => { verifier: AppleVerifier; raw: AppleRawServerApi } = createLibraryAppleClients,
): AppleClientsFactory {
  let cached: { config: AppleRuntimeConfig; clients: AppleClients } | null = null;
  return (config) => {
    if (cached?.config !== config) {
      const { verifier, raw } = create(config);
      cached = { config, clients: { verifier, api: createVerifiedServerApi(raw, verifier) } };
    }
    return cached.clients;
  };
}
