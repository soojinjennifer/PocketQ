import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { GuardianConsentCurrentResponse, GuardianConsentRequest } from "shared-types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GuardianWaitingDialog } from "./GuardianWaitingDialog";

vi.mock("../../shared/api/billingCheckout", () => ({
  fetchGuardianConsentCurrent: vi.fn(),
}));

const { fetchGuardianConsentCurrent } = await import("../../shared/api/billingCheckout");

const REQUEST: GuardianConsentRequest = {
  guardianName: "김민희",
  relation: "mother",
  email: "guardian@example.com",
};

function pending(resendAvailableAt: string): GuardianConsentCurrentResponse {
  return {
    status: "pending",
    guardianNameMasked: "김*희",
    contactMasked: "g***@example.com",
    relation: "mother",
    requestedAt: "2026-12-30T01:12:00.000Z",
    expiresAt: "2027-01-06T01:12:00.000Z",
    resendAvailableAt,
  };
}

/** 다시 보내기가 끝나기 전까지 붙잡아 두는 onResend(보내는 동안 두 버튼 비활성 상태를 만든다). */
function deferredResend() {
  let release: () => void = () => {};
  const onResend = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  return { onResend, release: () => release() };
}

async function renderReady(onResend: (request: GuardianConsentRequest) => Promise<void>) {
  render(
    <GuardianWaitingDialog lastRequest={REQUEST} onResend={onResend} onEdit={vi.fn()} onSettled={vi.fn()} />,
  );
  const resend = screen.getByRole("button", { name: "다시 보내기" });
  await waitFor(() => expect(resend).toBeEnabled());
  return { resend, edit: screen.getByRole("button", { name: "정보 수정" }) };
}

describe("GuardianWaitingDialog — 다시 보내기 뒤 포커스 복귀(S3 QA 회귀)", () => {
  beforeEach(() => {
    vi.mocked(fetchGuardianConsentCurrent).mockReset();
    // 쿨다운이 이미 지난 대기 상태 → 다시 보내기 활성. 재조회 뒤에는 새 쿨다운(테스트 시각 + 60초).
    vi.mocked(fetchGuardianConsentCurrent)
      .mockResolvedValueOnce(pending("2020-01-01T00:00:00.000Z"))
      .mockResolvedValue(pending(new Date(Date.now() + 60_000).toISOString()));
  });

  it("보내는 동안 포커스가 body로 빠졌으면(Chromium) 끝난 뒤 '정보 수정'으로 돌아온다", async () => {
    const { onResend, release } = deferredResend();
    const { resend, edit } = await renderReady(onResend);

    // 비활성이 된 버튼에서 포커스가 문서(body)로 빠진 상황(jsdom은 비활성 요소의 blur를 무시하므로 누르기 전에 뺀다).
    edit.blur();
    expect(document.activeElement).toBe(document.body);
    fireEvent.click(resend);
    expect(edit).toBeDisabled();
    expect(resend).toBeDisabled();
    expect(document.activeElement).toBe(document.body);

    await act(() => {
      release();
      return Promise.resolve();
    });
    await waitFor(() => expect(edit).toBeEnabled());
    await waitFor(() => expect(edit).toHaveFocus());
    expect(onResend).toHaveBeenCalledWith(REQUEST);
  });

  it("보내는 동안 포커스가 비활성 버튼에 남았으면(WebKit 일부) 끝난 뒤 '정보 수정'으로 옮긴다", async () => {
    const { onResend, release } = deferredResend();
    const { resend, edit } = await renderReady(onResend);

    resend.focus();
    expect(resend).toHaveFocus();
    fireEvent.click(resend);
    expect(resend).toBeDisabled();
    expect(document.activeElement).toBe(resend);

    await act(() => {
      release();
      return Promise.resolve();
    });
    await waitFor(() => expect(edit).toHaveFocus());
    // 재조회한 새 쿨다운 동안 다시 보내기는 비활성 그대로.
    expect(resend).toBeDisabled();
  });
});
