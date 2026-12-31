import type { IdentityVerificationResult, IdentityVerifier } from "../infrastructure/identity/identityVerifier";
import { IdentityVerificationError } from "../infrastructure/identity/identityVerifier";

/** 테스트 전용 본인확인: id별 결과를 미리 정해 둔다. 없는 id는 not_found. 호출 id를 기록한다. */
export class FakeIdentityVerifier implements IdentityVerifier {
  readonly calls: string[] = [];
  readonly expectedNames: string[] = [];
  private readonly results = new Map<string, IdentityVerificationResult>();

  setResult(identityVerificationId: string, result: IdentityVerificationResult): this {
    this.results.set(identityVerificationId, result);
    return this;
  }

  verify(identityVerificationId: string, expectedName: string): Promise<IdentityVerificationResult> {
    this.calls.push(identityVerificationId);
    this.expectedNames.push(expectedName);
    const result = this.results.get(identityVerificationId);
    return result ? Promise.resolve(result) : Promise.reject(new IdentityVerificationError("not_found", 404));
  }
}
