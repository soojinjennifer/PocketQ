/** 보호자 공개 화면(로그인 없음) — 충전 1건 동의와 본인확인(Figma 레인 ④ L4-6~L4-9·B9, 6R-1~3). 서버·포트원은 가짜. */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import type { GuardianConsentView } from "shared-types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../shared/api/ApiError";

vi.mock("../shared/api/guardianConsent", () => ({
  fetchGuardianConsentView: vi.fn(),
  decideGuardianConsent: vi.fn(),
  revokeGuardianConsent: vi.fn(),
  startGuardianIdentity: vi.fn(),
  completeGuardianIdentity: vi.fn(),
}));
vi.mock("../features/guardian-consent/portoneSdk", () => ({ requestIdentityVerification: vi.fn() }));

const api = await import("../shared/api/guardianConsent");
const { requestIdentityVerification } = await import("../features/guardian-consent/portoneSdk");
const { GuardianConsentPage } = await import("../pages/guardian-consent/GuardianConsentPage");
const { GuardianRevokePage } = await import("../pages/guardian-consent/GuardianRevokePage");
const { GuardianVerifyReturnPage } = await import("../pages/guardian-consent/GuardianVerifyReturnPage");

const IDENTITY_ID = `gv_${"a".repeat(32)}`;
const VIEW: GuardianConsentView = {
  state: "pending",
  scope: "credit_packs",
  credit: { packId: "credit_30000", amount: 30000, credits: 300, bonusCredits: 20, totalCredits: 320, creditsPerProblem: 10, wonPerProblem: 1000 },
  service: "수풀잉(PocketQ)",
  studentNickname: "지민",
  studentEmailMasked: "ji***@example.com",
  plan: null,
  paymentMethods: ["card"],
  cancelGuide: "결제 전까지 동의 메일의 철회 링크로 철회할 수 있어요",
  refundNotice: "충전일부터 7일 안에 하나도 쓰지 않았다면 전액 환불돼요.",
  refundPolicyUrl: "/terms-v1.2.html#refund",
  termsVersion: "terms-v1.2",
  minorContractNotice: "보호자(법정대리인)의 동의를 받고 맺은 계약은 미성년자라는 이유로 취소할 수 없어요(민법 제5조).",
  guardianNameMasked: "김*희",
  identity: { required: true, verified: false, storeId: "store-x", channelKey: "channel-x" },
};

function renderAt(path: string) {
  const router = createMemoryRouter(
    [
      { path: "/guardian-consent/verify-return", element: <GuardianVerifyReturnPage /> },
      { path: "/guardian-consent/:token", element: <GuardianConsentPage /> },
      { path: "/guardian-consent/revoke/:token", element: <GuardianRevokePage /> },
    ],
    { initialEntries: [path] },
  );
  return render(<RouterProvider router={router} />);
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.fetchGuardianConsentView).mockResolvedValue(VIEW);
  vi.mocked(api.startGuardianIdentity).mockResolvedValue({ identityVerificationId: IDENTITY_ID, storeId: "store-x", channelKey: "channel-x" });
  vi.mocked(api.completeGuardianIdentity).mockResolvedValue({ verified: true, verifiedAt: "2026-12-30T01:19:00.000Z" });
  vi.mocked(requestIdentityVerification).mockResolvedValue({});
});

const approveButton = () => screen.getByRole("button", { name: "동의합니다" });

describe("충전 1건 동의", () => {
  it("조건 확인 → 본인확인 → 이름·법정대리인 체크 → 동의 완료", async () => {
    renderAt("/guardian-consent/tok-1");
    expect(await screen.findByRole("heading", { level: 1, name: "수풀잉 크레딧 충전 동의 요청" })).toBeInTheDocument();
    expect(screen.getByText("30,000원 · 320크레딧(보너스 20 포함)")).toBeInTheDocument();
    expect(screen.getByText("1문제 1,000원(10크레딧) · 첫 풀이 결과가 나올 때 차감")).toBeInTheDocument();
    expect(screen.queryByText("매월 자동결제")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("보호자 이름 확인"), { target: { value: "김보희" } });
    expect(approveButton()).toBeDisabled();
    expect(approveButton()).toHaveAccessibleDescription("본인확인을 마치고 보호자 이름을 입력하면 고를 수 있어요");
    expect(screen.getByRole("button", { name: "동의하지 않습니다" })).toBeEnabled();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "본인확인하기" }));
    expect(await screen.findByText("본인확인을 마쳤어요")).toBeInTheDocument();
    expect(requestIdentityVerification).toHaveBeenCalledWith({
      storeId: "store-x",
      channelKey: "channel-x",
      identityVerificationId: IDENTITY_ID,
      redirectUrl: `${window.location.origin}/guardian-consent/verify-return`,
    });
    expect(api.completeGuardianIdentity).toHaveBeenCalledWith(IDENTITY_ID);
    await waitFor(() => expect(screen.getByRole("heading", { name: "보호자 본인확인" })).toHaveFocus());

    expect(approveButton()).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "학생의 법정대리인(부모 또는 후견인)입니다" }));
    vi.mocked(api.decideGuardianConsent).mockResolvedValue({
      state: "approved",
      revokeAvailable: true,
      decidedAt: "2026-12-30T01:20:00.000Z",
      revokeToken: "rv-1",
    });
    fireEvent.click(approveButton());
    expect(await screen.findByRole("heading", { name: "동의가 완료되었어요" })).toBeInTheDocument();
    expect(api.decideGuardianConsent).toHaveBeenCalledWith("tok-1", {
      decision: "approve",
      guardianNameConfirm: "김보희",
      guardianRelationshipConfirmed: true,
    });
    expect(screen.getByText("지민 님이 이제 크레딧을 충전할 수 있어요.")).toBeInTheDocument();
    expect(screen.getByText("크레딧 충전 · 30,000원 · 320크레딧")).toBeInTheDocument();

    vi.mocked(api.revokeGuardianConsent).mockResolvedValue({
      state: "revoked",
      scope: "credit_packs",
      creditOrderPaid: false,
      provider: null,
      revokedAt: "2026-12-30T02:00:00.000Z",
    });
    fireEvent.click(screen.getByRole("button", { name: "동의 철회하기" }));
    fireEvent.click(await screen.findByRole("button", { name: "철회하기" }));
    expect(await screen.findByRole("heading", { name: "동의를 철회했어요" })).toBeInTheDocument();
    expect(screen.queryByText(/구독/)).not.toBeInTheDocument();
  });

  it("거절은 본인확인 없이 된다", async () => {
    vi.mocked(api.decideGuardianConsent).mockResolvedValue({ state: "declined", revokeAvailable: false, decidedAt: "2026-12-30T01:20:00.000Z" });
    renderAt("/guardian-consent/tok-1");
    fireEvent.change(await screen.findByLabelText("보호자 이름 확인"), { target: { value: "김보희" } });
    fireEvent.click(screen.getByRole("button", { name: "동의하지 않습니다" }));
    expect(await screen.findByText("이번 충전은 결제할 수 없어요. 필요하면 학생이 동의를 다시 요청할 수 있어요.")).toBeInTheDocument();
    expect(api.decideGuardianConsent).toHaveBeenCalledWith("tok-1", { decision: "decline", guardianNameConfirm: "김보희" });
  });

  it.each([
    ["취소·실패", () => vi.mocked(requestIdentityVerification).mockResolvedValue({ code: "CANCEL" }), "본인확인을 마치지 못했어요. 다시 시도해 주세요.", true],
    [
      "만 19세 미만",
      () => vi.mocked(api.completeGuardianIdentity).mockRejectedValue(new ApiError("guardian_not_adult", "x", 403)),
      "만 19세 이상 보호자만 동의할 수 있어요.",
      false,
    ],
    [
      "이름 불일치",
      () => vi.mocked(api.completeGuardianIdentity).mockRejectedValue(new ApiError("guardian_name_mismatch", "x", 403)),
      "본인확인한 이름이 학생이 적은 보호자 이름과 달라요.",
      true,
    ],
    [
      "장애",
      () => vi.mocked(requestIdentityVerification).mockRejectedValue(new Error("sdk")),
      "지금은 본인확인을 할 수 없어요. 잠시 후 다시 시도해 주세요.",
      true,
    ],
  ])("본인확인 %s", async (_name, arrange, message, retry) => {
    arrange();
    renderAt("/guardian-consent/tok-1");
    fireEvent.click(await screen.findByRole("button", { name: "본인확인하기" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(screen.queryAllByRole("button", { name: "다시 시도" })).toHaveLength(retry ? 1 : 0);
    expect(approveButton()).toBeDisabled();
  });
});

describe("휴대폰 복귀", () => {
  it("완료 → 메일 링크를 다시 열라는 안내, 확인은 한 번", async () => {
    renderAt(`/guardian-consent/verify-return?identityVerificationId=${IDENTITY_ID}&transactionType=IDENTITY_VERIFICATION`);
    expect(screen.getByText("본인확인 결과를 확인하고 있어요")).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "본인확인을 마쳤어요" })).toBeInTheDocument();
    expect(api.completeGuardianIdentity).toHaveBeenCalledTimes(1);
  });

  it("이름이 다르면 이유를 알린다", async () => {
    vi.mocked(api.completeGuardianIdentity).mockRejectedValue(new ApiError("guardian_name_mismatch", "x", 403));
    renderAt(`/guardian-consent/verify-return?identityVerificationId=${IDENTITY_ID}`);
    expect(await screen.findByRole("heading", { name: "본인확인을 확인하지 못했어요" })).toBeInTheDocument();
    expect(screen.getByText(/학생이 적은 보호자 이름과 달라요/)).toBeInTheDocument();
  });

  it.each([`identityVerificationId=${IDENTITY_ID}&code=FAIL`, "identityVerificationId=bad", ""])("실패·이상한 주소(%s)는 서버를 부르지 않는다", async (query) => {
    renderAt(`/guardian-consent/verify-return?${query}`);
    expect(await screen.findByRole("heading", { name: "본인확인을 확인하지 못했어요" })).toBeInTheDocument();
    expect(api.completeGuardianIdentity).not.toHaveBeenCalled();
    expect(api.fetchGuardianConsentView).not.toHaveBeenCalled();
  });
});

describe("철회 링크", () => {
  it("충전 동의 링크는 구독 문구를 쓰지 않는다", async () => {
    vi.mocked(api.revokeGuardianConsent).mockResolvedValue({
      state: "revoked",
      scope: "credit_packs",
      creditOrderPaid: true,
      provider: null,
      revokedAt: "2026-12-30T02:00:00.000Z",
    });
    renderAt("/guardian-consent/revoke/rv-1?for=credit");
    expect(screen.queryByText(/구독/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "동의 철회하기" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "철회하기" }));
    expect(await screen.findByText(/이미 결제한 충전이라 크레딧은 그대로 쓸 수 있어요/)).toBeInTheDocument();
    expect(screen.queryByText(/구독/)).not.toBeInTheDocument();
  });
});
