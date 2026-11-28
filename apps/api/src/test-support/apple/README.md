# 테스트 전용 Apple PKI (결제 3A) — 운영에 절대 쓰지 않는다

- `pki/`: 테스트 루트 → 중간(OID 1.2.840.113635.100.6.2.1) → 리프(OID 1.2.840.113635.100.6.11.1), EC P-256.
  실패 케이스용 `leaf-noid`(리프 OID 없음), `intermediate-noid` + `leaf-under-noid`(중간 OID 없음)도 있다.
- `pki-rogue/`: 다른 루트로 만든 위조 체인.
- 키(`*.key.pem`)는 테스트 전용이라 커밋한다. 실제 Apple 키·App Store Connect `.p8`과 무관하다.
- 생성: `bash apps/api/src/test-support/apple/generateTestPki.sh` (생성 시점부터 20년, 2026-11-28 생성).
  다시 만들면 생성일이 바뀌므로 fixture 시각(2027년, 하네스 시계)이 새 생성일 뒤인지 확인한다.
- 사용처: `appleJwsFixtures.ts`(ES256 JWS 서명), `fakeAppleWorld.ts`(가짜 App Store), 하네스·어댑터 계약 테스트.
  검증기에는 `TEST_ROOT_DER`만 신뢰 루트로 주입하고 온라인 검사(OCSP)는 끈다 — 네트워크 호출 없음.
