import type { NextFunction, Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getRequestUser } from "../shared/lib/request-user";

const getUserMock = vi.fn();

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({ auth: { getUser: getUserMock } })),
}));

const { authenticate } = await import("./authenticate");

function req(): Request {
  const headers: Record<string, string> = { authorization: "Bearer valid-token" };
  return { header: (name: string) => headers[name.toLowerCase()] } as unknown as Request;
}

beforeEach(() => {
  getUserMock.mockReset();
});

describe("authenticate — createdAt (결제 Phase 1)", () => {
  it("auth.users.created_at을 req.user.createdAt으로 채운다", async () => {
    getUserMock.mockResolvedValue({
      data: { user: { id: "user-1", created_at: "2026-12-24T06:00:00.000Z", user_metadata: { grade: "M2" } } },
      error: null,
    });
    const request = req();
    await authenticate(request, {} as Response, vi.fn() as NextFunction);
    expect(getRequestUser(request)).toEqual({ id: "user-1", grade: "M2", createdAt: "2026-12-24T06:00:00.000Z" });
  });

  it("created_at이 없으면 키를 만들지 않는다", async () => {
    getUserMock.mockResolvedValue({ data: { user: { id: "user-1", user_metadata: {} } }, error: null });
    const request = req();
    await authenticate(request, {} as Response, vi.fn() as NextFunction);
    expect(Object.keys(getRequestUser(request) ?? {})).not.toContain("createdAt");
  });
});

describe("authenticate — signupAiDeclined (정책 2026-12 P1b)", () => {
  it("가입 메타 overseas_ai_processing=decline이면 signupAiDeclined=true", async () => {
    getUserMock.mockResolvedValue({
      data: { user: { id: "user-1", user_metadata: { grade: "M2", overseas_ai_processing: "decline" } } },
      error: null,
    });
    const request = req();
    await authenticate(request, {} as Response, vi.fn() as NextFunction);
    expect(getRequestUser(request)).toEqual({ id: "user-1", grade: "M2", signupAiDeclined: true });
  });

  it.each([{ overseas_ai_processing: "agree" }, {}, { overseas_ai_processing: "DECLINE" }])("거부가 아니면 키를 만들지 않는다 %o", async (meta) => {
    getUserMock.mockResolvedValue({ data: { user: { id: "user-1", user_metadata: meta } }, error: null });
    const request = req();
    await authenticate(request, {} as Response, vi.fn() as NextFunction);
    expect(Object.keys(getRequestUser(request) ?? {})).not.toContain("signupAiDeclined");
  });
});
