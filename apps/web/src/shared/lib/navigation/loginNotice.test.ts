import { afterEach, describe, expect, it } from "vitest";
import {
  ACCOUNT_DELETED_LOGIN_STATE,
  clearLoginNotice,
  markLoginNotice,
  readLoginNotice,
} from "./loginNotice";

afterEach(() => {
  clearLoginNotice();
});

describe("readLoginNotice", () => {
  it("계정 삭제 안내 state를 알아본다", () => {
    expect(readLoginNotice(ACCOUNT_DELETED_LOGIN_STATE)).toBe("account-deleted");
    expect(readLoginNotice({ notice: "other" })).toBeNull();
    expect(readLoginNotice({ returnTo: "/billing/manage" })).toBeNull();
    expect(readLoginNotice(null)).toBeNull();
  });

  it("state가 사라져도 한 번짜리 표시가 있으면 안내한다 — 지우면 없다", () => {
    markLoginNotice("account-deleted");
    expect(readLoginNotice(null)).toBe("account-deleted");
    clearLoginNotice();
    expect(readLoginNotice(null)).toBeNull();
  });
});
