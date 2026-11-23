import { describe, expect, it } from "vitest";
import { billingKeyAad, createSecretBox, guardianContactAad, parseEncryptionKey, SecretBoxError } from "./secretBox";

const KEY = Buffer.alloc(32, 9);

describe("secretBox", () => {
  it("왕복(v1:iv:tag:ct), 매번 다른 IV", () => {
    const box = createSecretBox(KEY);
    const a = box.seal("billing-key-원문", billingKeyAad("u1"));
    const b = box.seal("billing-key-원문", billingKeyAad("u1"));
    expect(a).toMatch(/^v1:[A-Za-z0-9_-]{16}:[A-Za-z0-9_-]{22}:[A-Za-z0-9_-]+$/);
    expect(a).not.toBe(b);
    expect(a).not.toContain("billing-key");
    expect(box.open(a, billingKeyAad("u1"))).toBe("billing-key-원문");
  });

  it("AAD가 다르면(다른 사용자·다른 용도) 실패", () => {
    const box = createSecretBox(KEY);
    const sealed = box.seal("secret", billingKeyAad("u1"));
    expect(() => box.open(sealed, billingKeyAad("u2"))).toThrow(SecretBoxError);
    expect(() => box.open(sealed, guardianContactAad("u1"))).toThrow(SecretBoxError);
  });

  it("변조·다른 키·형식 오류면 실패(원문을 오류에 싣지 않는다)", () => {
    const box = createSecretBox(KEY);
    const sealed = box.seal("secret-value", "aad");
    const parts = sealed.split(":");
    const ct = Buffer.from(parts[3] ?? "", "base64url");
    ct[0] = (ct[0] ?? 0) ^ 1;
    const tampered = [parts[0], parts[1], parts[2], ct.toString("base64url")].join(":");
    expect(() => box.open(tampered, "aad")).toThrow("복호화에 실패했습니다.");
    expect(() => createSecretBox(Buffer.alloc(32, 1)).open(sealed, "aad")).toThrow(SecretBoxError);
    expect(() => box.open("v2:a:b:c", "aad")).toThrow(SecretBoxError);
    expect(() => box.open("garbage", "aad")).toThrow(SecretBoxError);
  });

  it("parseEncryptionKey: base64 32바이트만", () => {
    expect(parseEncryptionKey(KEY.toString("base64"))?.equals(KEY)).toBe(true);
    expect(parseEncryptionKey(KEY.toString("base64url"))?.equals(KEY)).toBe(true);
    expect(parseEncryptionKey(Buffer.alloc(16).toString("base64"))).toBeNull();
    expect(parseEncryptionKey("")).toBeNull();
    expect(parseEncryptionKey("not base64 !!")).toBeNull();
    expect(() => createSecretBox(Buffer.alloc(16))).toThrow(SecretBoxError);
  });
});
