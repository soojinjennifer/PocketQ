import type { BillingCardSummary, CardChangeResult, CardChangeStartResponse, CheckoutResult } from "shared-types";
import type { BillingCheckoutRepository, BillingMethodRecord, CheckoutSessionRecord } from "../../infrastructure/persistence/billingCheckoutRepository";
import type { BillingOpsRepository } from "../../infrastructure/persistence/billingOpsRepository";
import type { TossClientFactory } from "../../infrastructure/payments/toss/resolveTossClient";
import {
  TossApiError,
  deleteBillingKeyWithRetry,
  isTossCredentialError,
  isTossRetryLater,
  type TossClient,
} from "../../infrastructure/payments/toss/tossClient";
import { AppError } from "../../shared/errors/AppError";
import type { AuthenticatedUser } from "../../shared/types/auth-user";
import type { CheckoutConfigResult, CheckoutRuntimeConfig } from "./checkoutAvailability";
import { SESSION_TTL_MS, STALE_CONFIRMING_MS } from "./checkoutService";
import type { ExpiryService } from "./expiryService";
import { maskCardNumber, maskForLog } from "./maskers";
import { billingAlert } from "./opsAlert";
import { createBillingKeyFingerprinter } from "./billingKeyFingerprint";
import { billingKeyAad, createSecretBox } from "./secretBox";
import { sha256Hex } from "./tokens";

/**
 * 카드 변경(8E/8F, 계획 §2.4). 2단계 세션 CAS·authKey 해시 패턴을 그대로 쓴다(같은 테이블, kind card_change).
 * - 같은 authKey 재방문은 토스를 다시 부르지 않고 저장 결과를 돌려준다.
 * - authKey는 일회용(G5): 발급한 빌링키를 저장하지 못하면 토스에서 한 번 지우고, 같은 authKey 재발급 거절은 "다시 등록" 안내.
 * - 새 카드는 이전 카드를 바꾸지 않고 저장한 뒤(detached) RPC `billing_replace_card`가 한 트랜잭션으로 구독 카드 교체·이전 카드 replaced·세션 succeeded.
 * - 예외가 나면 세션을 푼다(R4): 카드 저장 전 → started(같은 authKey로 이어서), 저장 뒤 → processing(재방문이 교체 RPC만 다시 실행).
 * 결제 열림(checkout_opens_at)과 무관하게 env 설정(토스 키·암호화 키)이 유효할 때만 연다.
 * 3-2 T5-d(O-4 잠정 채택): 교체가 **이번 호출에서** 성공하면(replaced) 이전 카드의 빌링키를 토스에서 best-effort로 지운다
 * (404는 성공, 실패는 1초 뒤 1회 재시도, 그래도 실패면 `orphan_billing_key` 알림). 삭제 실패는 카드 변경 결과에 영향이 없다.
 * 삭제되면 토스가 BILLING_DELETED 웹훅을 보내고, 웹훅이 이전 카드(replaced) 행을 deleted로 바꾼다(사용 중이 아니라 알림 없음).
 */

const SESSION_INVALID_MESSAGE = "카드 변경 정보를 찾지 못했어요. 처음부터 다시 진행해 주세요.";
const REISSUE_FAILED_MESSAGE = "카드 등록이 완료되지 않았어요. 카드를 다시 등록해 주세요.";

export interface CardChangeConfirmInput {
  changeId: string;
  authKey: string;
  customerKey: string;
}

export interface CardChangeService {
  start(user: AuthenticatedUser): Promise<CardChangeStartResponse>;
  confirm(user: AuthenticatedUser, input: CardChangeConfirmInput): Promise<CardChangeResult>;
}

export interface CardChangeServiceDeps {
  repo: BillingCheckoutRepository;
  ops: BillingOpsRepository;
  expiry: ExpiryService;
  tossFactory: TossClientFactory;
  config: CheckoutConfigResult;
  clock: () => Date;
  /** 빌링키 삭제 재시도 대기(테스트 주입용). */
  sleep?: (ms: number) => Promise<void>;
}

function cardOf(method: BillingMethodRecord | null): BillingCardSummary {
  return { company: method?.cardCompany ?? null, numberMasked: method?.cardNumberMasked ?? null };
}

function asCardChangeResult(result: CheckoutResult | null): CardChangeResult | null {
  if (!result) return null;
  if (result.outcome !== "succeeded" && result.outcome !== "auth_failed" && result.outcome !== "processing") return null;
  return {
    outcome: result.outcome,
    ...(result.card ? { card: result.card } : {}),
    ...(result.failure ? { failure: result.failure } : {}),
  };
}

export function createCardChangeService(deps: CardChangeServiceDeps): CardChangeService {
  const { repo, ops, expiry, tossFactory, config, clock, sleep } = deps;

  function requireConfig(): CheckoutRuntimeConfig {
    if (!config.ok) throw new AppError("billing_unavailable", "지금은 카드를 변경할 수 없어요.", 403);
    return config.config;
  }

  async function saveResult(sessionId: string, status: "succeeded" | "auth_failed" | "processing", result: CardChangeResult): Promise<CardChangeResult> {
    await repo.updateSession(sessionId, { status, result });
    return result;
  }

  async function deleteOrphan(toss: TossClient, billingKey: string, userId: string): Promise<void> {
    // 404 NOT_FOUND_BILLING은 성공, 그 밖의 실패는 1초 뒤 1회 재시도 후 알림(3-2a T5-b/c).
    const deleted = await deleteBillingKeyWithRetry(toss, billingKey, sleep);
    if (!deleted.ok) billingAlert("orphan_billing_key", { userId, code: deleted.code });
  }

  /** 이전 카드 빌링키 best-effort 삭제(T5-d). 어떤 실패도 던지지 않는다. 빌링키는 로그·알림에 싣지 않는다. */
  async function deletePrevious(cleanup: { toss: TossClient; runtime: CheckoutRuntimeConfig }, previousMethodId: string, userId: string): Promise<void> {
    try {
      const previous = await repo.getBillingMethod(previousMethodId);
      if (previous?.userId !== userId || previous.status === "deleted") return;
      const billingKey = createSecretBox(cleanup.runtime.encryptionKey).open(previous.billingKeyEncrypted, billingKeyAad(userId));
      const deleted = await deleteBillingKeyWithRetry(cleanup.toss, billingKey, sleep);
      if (!deleted.ok) billingAlert("orphan_billing_key", { userId, code: deleted.code, detail: "카드 변경 뒤 이전 빌링키 삭제 실패" });
    } catch (error) {
      billingAlert("orphan_billing_key", { userId, code: error instanceof Error ? error.name : "unknown", detail: "카드 변경 뒤 이전 빌링키 삭제 중 오류" });
    }
  }

  /** 저장한 새 카드로 구독 카드를 교체한다(RPC 한 번). 재실행해도 결과가 같다. cleanup이 있으면 교체 성공 뒤 이전 키를 지운다. */
  async function replace(
    session: CheckoutSessionRecord,
    userId: string,
    method: BillingMethodRecord,
    cleanup?: { toss: TossClient; runtime: CheckoutRuntimeConfig },
  ): Promise<CardChangeResult> {
    const succeeded: CardChangeResult = { outcome: "succeeded", card: cardOf(method) };
    const before = cleanup && session.targetSubscriptionId ? await ops.getSubscription(session.targetSubscriptionId) : null;
    const outcome = await ops.replaceCard(session.id, userId, method.id, succeeded);
    if (outcome === "replaced" && cleanup && before?.billingMethodId && before.billingMethodId !== method.id) {
      await deletePrevious(cleanup, before.billingMethodId, userId);
    }
    if (outcome === "replaced" || outcome === "already") return succeeded;
    const failed: CardChangeResult = {
      outcome: "auth_failed",
      failure: { code: "SUBSCRIPTION_CLOSED", message: "카드를 바꿀 수 있는 구독이 없어요." },
    };
    return saveResult(session.id, "auth_failed", failed);
  }

  async function processClaimed(
    toss: TossClient,
    runtime: CheckoutRuntimeConfig,
    userId: string,
    customerKey: string,
    session: CheckoutSessionRecord,
    authKey: string,
    reissue: boolean,
    state: { methodSaved: boolean },
  ): Promise<CardChangeResult> {
    const saved = session.billingMethodId ? await repo.getBillingMethod(session.billingMethodId) : null;
    if (saved?.status === "active" && saved.userId === userId) {
      state.methodSaved = true;
      return replace(session, userId, saved, { toss, runtime });
    }
    let issued;
    try {
      issued = await toss.issueBillingKey({ authKey, customerKey });
    } catch (error) {
      // 409·429는 카드 문제가 아니다 → PROVIDER_ERROR(502)(3-2a T3-f).
      if (error instanceof TossApiError && error.status >= 400 && error.status < 500 && !isTossCredentialError(error) && !isTossRetryLater(error)) {
        return saveResult(session.id, "auth_failed", {
          outcome: "auth_failed",
          failure: { code: error.code, message: reissue ? REISSUE_FAILED_MESSAGE : error.message },
        });
      }
      await saveResult(session.id, "auth_failed", {
        outcome: "auth_failed",
        failure: { code: "PROVIDER_ERROR", message: "카드 등록을 확인하지 못했어요. 잠시 후 다시 시도해 주세요." },
      });
      console.error("[card-change] 빌링키 발급 중 토스 오류", error instanceof TossApiError ? `${error.status} ${error.code}` : error instanceof Error ? error.name : "unknown");
      throw new AppError("billing_provider_error", "결제 서비스에 일시적인 문제가 있어요. 잠시 후 다시 시도해 주세요.", 502);
    }
    let method: BillingMethodRecord;
    try {
      method = await ops.insertDetachedBillingMethod({
        userId,
        billingKeyEncrypted: createSecretBox(runtime.encryptionKey).seal(issued.billingKey, billingKeyAad(userId)),
        cardCompany: issued.cardCompany,
        cardNumberMasked: maskCardNumber(issued.cardNumber ?? issued.card?.number ?? null),
        cardType: issued.card?.cardType ?? null,
        billingKeyFingerprint: createBillingKeyFingerprinter(runtime.encryptionKey)(issued.billingKey),
      });
    } catch (error) {
      await deleteOrphan(toss, issued.billingKey, userId);
      throw error;
    }
    state.methodSaved = true;
    await repo.updateSession(session.id, { billingMethodId: method.id });
    return replace({ ...session, billingMethodId: method.id }, userId, method, { toss, runtime });
  }

  async function runClaimed(
    runtime: CheckoutRuntimeConfig,
    userId: string,
    customerKey: string,
    session: CheckoutSessionRecord,
    authKey: string,
    reissue: boolean,
  ): Promise<CardChangeResult> {
    const state = { methodSaved: session.billingMethodId !== null };
    try {
      return await processClaimed(tossFactory(runtime), runtime, userId, customerKey, session, authKey, reissue, state);
    } catch (error) {
      if (error instanceof AppError) throw error;
      try {
        if (state.methodSaved) {
          await repo.updateSession(session.id, { status: "processing", result: { outcome: "processing" } });
        } else {
          await repo.updateSession(session.id, { status: "started" });
        }
      } catch (releaseError) {
        console.error(
          `[card-change] 세션 해제 실패 — ${STALE_CONFIRMING_MS / 60_000}분 뒤 재확인이 인수합니다(session ${maskForLog(session.id)})`,
          releaseError instanceof Error ? releaseError.message : "unknown",
        );
      }
      throw error;
    }
  }

  /** processing 세션 재방문: 새 카드가 저장돼 있으면 교체 RPC만 다시 실행한다(토스 호출 없음). */
  async function finishProcessing(session: CheckoutSessionRecord, userId: string): Promise<CardChangeResult> {
    const method = session.billingMethodId ? await repo.getBillingMethod(session.billingMethodId) : null;
    if (method?.status !== "active" || method.userId !== userId) return { outcome: "processing" };
    return replace(session, userId, method);
  }

  async function prepare(userId: string, customerKeyInput: string): Promise<string> {
    const profile = await repo.getProfile(userId);
    if (!profile?.customerKey || profile.customerKey !== customerKeyInput) {
      console.warn(`[card-change] customerKey 불일치로 거부했습니다(user ${maskForLog(userId)}, 받은 값 ${maskForLog(customerKeyInput)})`);
      throw new AppError("customer_key_mismatch", "카드 정보가 올바르지 않아요. 처음부터 다시 진행해 주세요.", 403);
    }
    return profile.customerKey;
  }

  return {
    async start(user) {
      const runtime = requireConfig();
      try {
        await expiry.expireForUser(user.id);
      } catch (error) {
        console.error("[card-change] 지연 만료 처리 실패 — 요청은 계속합니다", error instanceof Error ? error.message : "unknown");
      }
      const sub = await repo.getInProgressSubscription(user.id);
      if (!sub || sub.status === "incomplete") throw new AppError("subscription_not_found", "카드를 바꿀 구독이 없어요.", 404);
      if (sub.provider === "apple") throw new AppError("managed_by_app_store", "App Store에서 결제한 구독은 App Store에서 결제 수단을 바꿀 수 있어요.", 409);
      const now = clock();
      if (!sub.currentPeriodEnd || now.getTime() >= sub.currentPeriodEnd.getTime()) {
        throw new AppError("period_ended", "이용 기간이 끝났어요. 구독을 새로 신청해 주세요.", 409);
      }
      if (await repo.findInflightOrder(user.id)) throw new AppError("conflict", "결제를 확인하고 있어요. 잠시 후 다시 시도해 주세요.", 409);
      const customerKey = await repo.ensureCustomerKey(user.id);
      let created: Awaited<ReturnType<BillingCheckoutRepository["createCardChangeSession"]>> = { conflict: true };
      for (let attempt = 0; attempt < 2 && "conflict" in created; attempt += 1) {
        await repo.expireStaleSessions(user.id, now);
        await repo.supersedeStartedSessions(user.id);
        created = await repo.createCardChangeSession({ userId: user.id, targetSubscriptionId: sub.id, expiresAt: new Date(now.getTime() + SESSION_TTL_MS) });
      }
      if ("conflict" in created) throw new AppError("conflict", "결제·카드 등록을 진행하고 있어요. 잠시 후 다시 시도해 주세요.", 409);
      const changeId = created.session.id;
      return {
        changeId,
        customerKey,
        clientKey: runtime.clientKey,
        successUrl: `${runtime.webOrigin}/billing/card/success?changeId=${encodeURIComponent(changeId)}`,
        failUrl: `${runtime.webOrigin}/billing/card/fail?changeId=${encodeURIComponent(changeId)}`,
      };
    },

    async confirm(user, input) {
      const runtime = requireConfig();
      const session = await repo.getSession(input.changeId);
      if (session?.userId !== user.id || session.kind !== "card_change") {
        throw new AppError("checkout_session_invalid", SESSION_INVALID_MESSAGE, 409);
      }
      const authKeyHash = sha256Hex(input.authKey);
      if (session.authKeyHash === authKeyHash) {
        const stored = asCardChangeResult(session.result);
        if ((session.status === "succeeded" || session.status === "auth_failed") && stored) return stored;
        if (session.status === "processing") return finishProcessing(session, user.id);
        if (session.status === "confirming") {
          if (clock().getTime() - session.updatedAt.getTime() >= STALE_CONFIRMING_MS) {
            const customerKey = await prepare(user.id, input.customerKey);
            const taken = await repo.takeOverStaleSession(session.id, user.id, authKeyHash, new Date(clock().getTime() - STALE_CONFIRMING_MS));
            if (taken) return runClaimed(runtime, user.id, customerKey, taken, input.authKey, true);
          }
          return { outcome: "processing" };
        }
      }
      if (session.status !== "started" || session.expiresAt.getTime() <= clock().getTime()) {
        throw new AppError("checkout_session_invalid", SESSION_INVALID_MESSAGE, 409);
      }
      const customerKey = await prepare(user.id, input.customerKey);
      const claimed = await repo.claimSession(session.id, user.id, authKeyHash, clock());
      if (!claimed) {
        const current = await repo.getSession(session.id);
        if (current?.authKeyHash === authKeyHash) return asCardChangeResult(current.result) ?? { outcome: "processing" };
        throw new AppError("checkout_session_invalid", SESSION_INVALID_MESSAGE, 409);
      }
      return runClaimed(runtime, user.id, customerKey, claimed, input.authKey, session.authKeyHash === authKeyHash);
    },
  };
}
