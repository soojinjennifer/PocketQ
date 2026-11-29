import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../shared/api/ApiError";

vi.mock("../../shared/api/chatMessage", () => ({
  sendChatMessage: vi.fn(),
}));

const { sendChatMessage } = await import("../../shared/api/chatMessage");
const { useChatMessages } = await import("./useChatMessages");

beforeEach(() => {
  vi.clearAllMocks();
});

describe("useChatMessages", () => {
  it("성공하면 사용자 질문/AI 답변이 순서대로 messages에 쌓이고 idle로 돌아온다", async () => {
    vi.mocked(sendChatMessage).mockResolvedValue({ answerMd: "이렇게 풀면 돼요." });

    const { result } = renderHook(() => useChatMessages("problem-1"));
    expect(result.current.status).toBe("idle");

    let succeeded = false;
    await act(async () => {
      succeeded = await result.current.sendMessage("왜 이렇게 풀어요?");
    });

    expect(succeeded).toBe(true);
    await waitFor(() => expect(result.current.status).toBe("idle"));
    expect(result.current.messages).toEqual([
      { role: "user", content: "왜 이렇게 풀어요?" },
      { role: "assistant", content: "이렇게 풀면 돼요." },
    ]);
    expect(result.current.errorMessage).toBeNull();
  });

  it("두 번째 질문을 보낼 때 지금까지의 대화를 history로 함께 보낸다", async () => {
    vi.mocked(sendChatMessage).mockResolvedValue({ answerMd: "첫 번째 답" });

    const { result } = renderHook(() => useChatMessages("problem-1"));
    await act(async () => {
      await result.current.sendMessage("첫 번째 질문");
    });

    vi.mocked(sendChatMessage).mockResolvedValue({ answerMd: "두 번째 답" });
    await act(async () => {
      await result.current.sendMessage("두 번째 질문");
    });

    expect(sendChatMessage).toHaveBeenLastCalledWith({
      problemId: "problem-1",
      question: "두 번째 질문",
      history: [
        { role: "user", content: "첫 번째 질문" },
        { role: "assistant", content: "첫 번째 답" },
      ],
    });
  });

  it("빈/공백 질문은 API를 호출하지 않고 false를 반환한다", async () => {
    const { result } = renderHook(() => useChatMessages("problem-1"));

    let succeeded = true;
    await act(async () => {
      succeeded = await result.current.sendMessage("   ");
    });

    expect(succeeded).toBe(false);
    expect(sendChatMessage).not.toHaveBeenCalled();
    expect(result.current.messages).toEqual([]);
  });

  it("problemId가 없으면 전송하지 않고 false를 반환한다(풀이 완료 전)", async () => {
    const { result } = renderHook(() => useChatMessages(null));

    let succeeded = true;
    await act(async () => {
      succeeded = await result.current.sendMessage("질문");
    });

    expect(succeeded).toBe(false);
    expect(sendChatMessage).not.toHaveBeenCalled();
  });

  it("ApiError가 발생하면 error 상태가 되고, 방금 추가했던 사용자 질문도 이력에서 되돌린다", async () => {
    vi.mocked(sendChatMessage).mockRejectedValue(
      new ApiError("provider_error", "답변을 생성하지 못했습니다.", 502),
    );

    const { result } = renderHook(() => useChatMessages("problem-1"));

    let succeeded = true;
    await act(async () => {
      succeeded = await result.current.sendMessage("질문");
    });

    expect(succeeded).toBe(false);
    expect(result.current.status).toBe("error");
    expect(result.current.errorMessage).toBe("답변을 생성하지 못했습니다.");
    expect(result.current.messages).toEqual([]);
  });

  it("reset은 messages/status/errorMessage를 모두 초기화한다", async () => {
    vi.mocked(sendChatMessage).mockResolvedValue({ answerMd: "답" });

    const { result } = renderHook(() => useChatMessages("problem-1"));
    await act(async () => {
      await result.current.sendMessage("질문");
    });
    expect(result.current.messages.length).toBe(2);

    act(() => result.current.reset());

    expect(result.current.messages).toEqual([]);
    expect(result.current.status).toBe("idle");
    expect(result.current.errorMessage).toBeNull();
  });
});

describe("useChatMessages — Stage 5 figureContext", () => {
  it("sendMessage의 두 번째 인자를 그대로 넘기고, 생략하면 키가 없다", async () => {
    vi.mocked(sendChatMessage).mockResolvedValue({ answerMd: "a" });
    const { result } = renderHook(() => useChatMessages("problem-1"));
    await act(async () => {
      await result.current.sendMessage("첫 질문");
    });
    await act(async () => {
      await result.current.sendMessage("둘째 질문", { step: 2 });
    });
    expect(vi.mocked(sendChatMessage).mock.calls[0]?.[0]).toEqual({ problemId: "problem-1", question: "첫 질문", history: [] });
    expect(Object.keys(vi.mocked(sendChatMessage).mock.calls[0]?.[0] ?? {})).not.toContain("figureContext");
    expect(vi.mocked(sendChatMessage).mock.calls[1]?.[0]).toMatchObject({ question: "둘째 질문", figureContext: { step: 2 } });
  });
});

describe("useChatMessages — errorKind(402·429)·dismissError", () => {
  it("402 → subscription_required, dismissError는 이력을 두고 오류만 지운다", async () => {
    vi.mocked(sendChatMessage).mockResolvedValueOnce({ answerMd: "첫 답" });
    const { result } = renderHook(() => useChatMessages("problem-1"));
    await act(async () => {
      await result.current.sendMessage("첫 질문");
    });

    vi.mocked(sendChatMessage).mockRejectedValueOnce(new ApiError("subscription_required", "만료", 402));
    await act(async () => {
      await result.current.sendMessage("둘째 질문");
    });
    expect(result.current.status).toBe("error");
    expect(result.current.errorKind).toBe("subscription_required");
    expect(result.current.messages).toHaveLength(2);

    act(() => result.current.dismissError());
    expect(result.current.status).toBe("idle");
    expect(result.current.errorMessage).toBeNull();
    expect(result.current.errorKind).toBeNull();
    expect(result.current.messages).toHaveLength(2);
  });

  it("429 → rate_limited(서버 문구 유지)", async () => {
    vi.mocked(sendChatMessage).mockRejectedValueOnce(new ApiError("rate_limited", "요청이 너무 많아요.", 429));
    const { result } = renderHook(() => useChatMessages("problem-1"));
    await act(async () => {
      await result.current.sendMessage("질문");
    });
    expect(result.current.errorKind).toBe("rate_limited");
    expect(result.current.errorMessage).toBe("요청이 너무 많아요.");
  });
});
