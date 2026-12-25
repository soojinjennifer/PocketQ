import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ORIGINAL_CORS_ORIGIN = process.env["CORS_ORIGIN"];

// env.ts는 모듈 로드 시점에 process.env를 읽는 모듈 수준 상수이므로,
// 값을 바꿔가며 테스트하려면 매번 vi.resetModules()로 캐시를 비우고 다시 import해야 한다.
describe("env.corsOrigin", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    if (ORIGINAL_CORS_ORIGIN === undefined) {
      delete process.env["CORS_ORIGIN"];
    } else {
      process.env["CORS_ORIGIN"] = ORIGINAL_CORS_ORIGIN;
    }
    vi.resetModules();
  });

  it("CORS_ORIGIN이 빈 문자열이면 기본값(http://localhost:5173)으로 대체된다", async () => {
    process.env["CORS_ORIGIN"] = "";
    const { env } = await import("./env");
    expect(env.corsOrigin).toBe("http://localhost:5173");
  });

  it("CORS_ORIGIN이 undefined면 기본값(http://localhost:5173)으로 대체된다", async () => {
    delete process.env["CORS_ORIGIN"];
    const { env } = await import("./env");
    expect(env.corsOrigin).toBe("http://localhost:5173");
  });

  it("CORS_ORIGIN이 값을 가지면 그 값을 그대로 사용한다", async () => {
    process.env["CORS_ORIGIN"] = "https://app.whymath.kr";
    const { env } = await import("./env");
    expect(env.corsOrigin).toBe("https://app.whymath.kr");
  });
});

const ORIGINAL_FIGURES_ENABLED = process.env["FIGURES_ENABLED"];

describe("env.figuresEnabled (도형 시각화 기능 플래그, 기본 off)", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    if (ORIGINAL_FIGURES_ENABLED === undefined) {
      delete process.env["FIGURES_ENABLED"];
    } else {
      process.env["FIGURES_ENABLED"] = ORIGINAL_FIGURES_ENABLED;
    }
    vi.resetModules();
  });

  it("FIGURES_ENABLED가 없으면 false다", async () => {
    delete process.env["FIGURES_ENABLED"];
    const { env } = await import("./env");
    expect(env.figuresEnabled).toBe(false);
  });

  it("FIGURES_ENABLED가 빈 문자열이면 false다", async () => {
    process.env["FIGURES_ENABLED"] = "";
    const { env } = await import("./env");
    expect(env.figuresEnabled).toBe(false);
  });

  it.each(["1", "TRUE", "True", "yes", "on", " true"])("FIGURES_ENABLED=%j는 false다(정확히 \"true\"만 허용)", async (value) => {
    process.env["FIGURES_ENABLED"] = value;
    const { env } = await import("./env");
    expect(env.figuresEnabled).toBe(false);
  });

  it("FIGURES_ENABLED=true일 때만 true다", async () => {
    process.env["FIGURES_ENABLED"] = "true";
    const { env } = await import("./env");
    expect(env.figuresEnabled).toBe(true);
  });
});

describe.each([
  ["FIGURES_PERSIST_ENABLED", "figuresPersistEnabled"],
  ["RESUME_PERSIST_ENABLED", "resumePersistEnabled"],
  ["DIAGNOSIS_PERSIST_ENABLED", "diagnosisPersistEnabled"],
] as const)("env.%s (영속 플래그, 기본 off)", (name, key) => {
  const original = process.env[name];

  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    if (original === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = original;
    }
    vi.resetModules();
  });

  it("없으면 false다", async () => {
    delete process.env[name];
    const { env } = await import("./env");
    expect(env[key]).toBe(false);
  });

  it.each(["", "1", "TRUE", "True", "yes", "on", " true", "true "])("%j는 false다(정확히 \"true\"만 허용)", async (value) => {
    process.env[name] = value;
    const { env } = await import("./env");
    expect(env[key]).toBe(false);
  });

  it("true일 때만 true이고 다른 플래그에 영향을 주지 않는다", async () => {
    process.env[name] = "true";
    const { env } = await import("./env");
    expect(env[key]).toBe(true);
    expect(env.figuresEnabled).toBe(process.env["FIGURES_ENABLED"] === "true");
  });
});

describe("결제 Phase 2 env", () => {
  const NAMES = [
    "BILLING_CHECKOUT_ENABLED",
    "TOSS_SECRET_KEY",
    "TOSS_CLIENT_KEY",
    "TOSS_LIVE_KEYS_ALLOWED",
    "BILLING_ENCRYPTION_KEY",
    "BILLING_WEB_ORIGIN",
    "GUARDIAN_NOTIFIER",
    "TRUST_PROXY_HOPS",
    "NCP_ACCESS_KEY",
    "NCP_SECRET_KEY",
    "NCP_MAIL_SENDER_ADDRESS",
    "NCP_MAIL_SENDER_NAME",
    "NCP_MAIL_SERVICE_ID",
    "NCP_MAIL_API_BASE_URL",
    "NCP_MAIL_API_URL",
  ] as const;
  const originals = Object.fromEntries(NAMES.map((name) => [name, process.env[name]]));

  beforeEach(() => {
    vi.resetModules();
    for (const name of NAMES) delete process.env[name];
  });

  afterEach(() => {
    for (const name of NAMES) {
      const original = originals[name];
      if (original === undefined) delete process.env[name];
      else process.env[name] = original;
    }
    vi.resetModules();
  });

  it("기본은 모두 닫힘·빈 값, trust proxy 미설정", async () => {
    const { env } = await import("./env");
    expect(env.billingCheckoutEnabled).toBe(false);
    expect(env.tossLiveKeysAllowed).toBe(false);
    expect(env.tossSecretKey).toBe("");
    expect(env.guardianNotifier).toBe("");
    expect(env.trustProxyHops).toBeUndefined();
  });

  it("보호자 메일(NCP) env: 기본 빈 값, 설정하면 그대로 읽는다(검사는 resolveGuardianNotifier에서)", async () => {
    let { env } = await import("./env");
    expect([env.ncpAccessKey, env.ncpSecretKey, env.ncpMailSenderAddress, env.ncpMailSenderName, env.ncpMailServiceId, env.ncpMailApiBaseUrl, env.ncpMailLegacyApiUrl]).toEqual([
      "",
      "",
      "",
      "",
      "",
      "",
      "",
    ]);
    vi.resetModules();
    process.env["GUARDIAN_NOTIFIER"] = "ncp";
    process.env["NCP_ACCESS_KEY"] = "test-access";
    process.env["NCP_SECRET_KEY"] = "test-secret";
    process.env["NCP_MAIL_SENDER_ADDRESS"] = "no-reply@groundmoyo.com";
    process.env["NCP_MAIL_SENDER_NAME"] = "수풀잉";
    process.env["NCP_MAIL_SERVICE_ID"] = "ncp:mail:kr:123456789012:main";
    process.env["NCP_MAIL_API_BASE_URL"] = "https://sens.apigw.ntruss.com";
    process.env["NCP_MAIL_API_URL"] = "https://mail.apigw.ntruss.com/api/v1/mails";
    ({ env } = await import("./env"));
    expect(env.guardianNotifier).toBe("ncp");
    expect(env.ncpAccessKey).toBe("test-access");
    expect(env.ncpSecretKey).toBe("test-secret");
    expect(env.ncpMailSenderAddress).toBe("no-reply@groundmoyo.com");
    expect(env.ncpMailSenderName).toBe("수풀잉");
    expect(env.ncpMailServiceId).toBe("ncp:mail:kr:123456789012:main");
    expect(env.ncpMailApiBaseUrl).toBe("https://sens.apigw.ntruss.com");
    // 옛 이름은 무시하지 않고 따로 읽어 둔다 — 값이 있으면 resolveGuardianNotifier가 api_url_legacy로 닫는다.
    expect(env.ncpMailLegacyApiUrl).toBe("https://mail.apigw.ntruss.com/api/v1/mails");
  });

  it.each(["1", "TRUE", " true"])("BILLING_CHECKOUT_ENABLED=%j는 닫힘(정확히 \"true\"만)", async (value) => {
    process.env["BILLING_CHECKOUT_ENABLED"] = value;
    const { env } = await import("./env");
    expect(env.billingCheckoutEnabled).toBe(false);
  });

  it.each([
    ["1", 1],
    ["0", 0],
    ["abc", undefined],
    ["-1", undefined],
    ["1.5", undefined],
    ["", undefined],
  ])("TRUST_PROXY_HOPS=%j → %j", async (value, expected) => {
    process.env["TRUST_PROXY_HOPS"] = value;
    const { env } = await import("./env");
    expect(env.trustProxyHops).toBe(expected);
  });
});

describe("env.diagnosisPersistUserIds (오답노트를 먼저 켜 둘 계정)", () => {
  const name = "DIAGNOSIS_PERSIST_USER_IDS";
  const original = process.env[name];

  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    if (original === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = original;
    }
    vi.resetModules();
  });

  it("없거나 비어 있으면 빈 목록, 쉼표로 나누고 공백·빈 항목을 버린다", async () => {
    delete process.env[name];
    expect((await import("./env")).env.diagnosisPersistUserIds).toEqual([]);
    vi.resetModules();
    process.env[name] = " , ";
    expect((await import("./env")).env.diagnosisPersistUserIds).toEqual([]);
    vi.resetModules();
    process.env[name] = " id-a , id-b,";
    const { env } = await import("./env");
    expect(env.diagnosisPersistUserIds).toEqual(["id-a", "id-b"]);
    expect(env.diagnosisPersistEnabled).toBe(process.env["DIAGNOSIS_PERSIST_ENABLED"] === "true");
  });
});
