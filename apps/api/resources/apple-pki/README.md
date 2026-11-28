# Apple 루트 인증서 (결제 3A, DA-5)

이 폴더에 Apple이 공개한 루트 인증서(DER, 비밀 아님)를 둔다. 서버는 기동할 때 파일의 SHA-256 지문을
`src/infrastructure/payments/apple/appleRootCertificates.ts`의 고정 값과 비교하고, 파일이 없거나 지문이 다르면
Apple 기능을 닫는다(`[billing] Apple ... 이유: root_cert_missing / root_cert_fingerprint_mismatch`).

**오너 작업**: https://www.apple.com/certificateauthority/ 에서 `AppleRootCA-G3.cer`를 받아 이 폴더에 그대로 넣고 커밋한다.

```
shasum -a 256 apps/api/resources/apple-pki/AppleRootCA-G3.cer
# 고정 값: 63343abfb89a6a03ebb57e9b3f5fa7be7c4f5c756f3017b3a8c488c3653e9179
```

값이 다르면 파일을 다시 받아 Apple 페이지의 지문과 대조한다. Apple 페이지 값과 코드 상수가 다르면 코드 상수를 고친다.
개발 에이전트는 이 파일을 내려받거나 만들지 않았다(신뢰할 수 없는 경로의 인증서 바이트를 넣지 않기 위해).
테스트는 `src/test-support/apple/pki/`의 테스트 전용 루트를 주입하며 이 폴더를 읽지 않는다.
