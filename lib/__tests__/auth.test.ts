/**
 * @jest-environment node
 */

import { inspect } from "node:util";

type SessionUser = {
  id: string;
  email: string;
  name: string | null;
  image: string | null;
  emailVerified: Date | null;
  calendarId: string | null;
  googleTokenExpiresAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

type AdapterSession = {
  sessionToken: string;
  userId: string;
  expires: Date;
};

type SessionPayload = {
  expires?: Date | string;
  user: {
    email?: string | null;
    name?: string | null;
    image?: string | null;
    id?: string;
    emailVerified?: Date | null;
    calendarId?: string | null;
    googleTokenExpiresAt?: Date | null;
    createdAt?: Date;
    updatedAt?: Date;
  };
};

type SessionAndUser = {
  session: AdapterSession;
  user: SessionUser;
};

type SessionRecord = AdapterSession & {
  user: SessionUser;
};

type DevelopmentToken = {
  email?: string;
  sub?: string;
  shiftaLocalDevelopment?: boolean;
};

type GoogleAccount = {
  provider: string;
  providerAccountId: string;
  access_token: string;
  refresh_token: string;
  id_token: string;
};

type CapturedNextAuthConfig = {
  providers: { id: string; authorize?: (credentials: unknown) => unknown }[];
  session?: { strategy: string };
  logger?: { error: (error: Error) => void };
  adapter: {
    linkAccount?: (...args: readonly unknown[]) => Promise<unknown> | unknown;
    getSessionAndUser?:
      | ((...args: readonly unknown[]) => Promise<SessionAndUser | null>)
      | ((...args: readonly unknown[]) => SessionAndUser | null);
  };
  callbacks: {
    signIn: (params: {
      account: GoogleAccount;
      user: { email: string };
    }) => Promise<boolean>;
    jwt?: (params: {
      token: DevelopmentToken;
      account?: { provider: string };
    }) => DevelopmentToken | null;
    authorized: (params: {
      auth: SessionPayload | null;
      request: {
        nextUrl: { pathname: string };
        url: string;
      };
    }) => Promise<Response | boolean> | Response | boolean;
    session: (params: {
      session: SessionPayload;
      user: SessionUser;
    }) => Promise<SessionPayload> | SessionPayload;
  };
};

type PerfEntry = {
  label: string;
  durationMs: number;
};

const mockBaseGetSessionAndUser = jest.fn<Promise<SessionAndUser | null>, []>();
const mockLinkAccount = jest.fn();
const mockRawAuth = jest.fn<Promise<unknown>, unknown[]>();
const mockNextAuthFactory = jest.fn();
const mockGoogleProvider = jest.fn();
const mockEncryptOAuthToken = jest.fn((value: string | null) =>
  value === null ? null : `encrypted-${value}`,
);
const mockPrismaAdapterFactory = jest.fn();
const mockPrismaAccountUpdateMany = jest.fn();
const mockPrismaSessionFindUnique = jest.fn();
const mockPrismaUserFindUnique = jest.fn();

let mockCapturedConfig: CapturedNextAuthConfig | undefined;

jest.mock("next-auth", () => ({
  __esModule: true,
  AuthError: class AuthError extends Error {},
  default: (...args: readonly unknown[]) => mockNextAuthFactory(...args),
}));

jest.mock("next-auth/providers/google", () => ({
  __esModule: true,
  default: (...args: readonly unknown[]) => mockGoogleProvider(...args),
}));

jest.mock("next-auth/providers/credentials", () => ({
  __esModule: true,
  default: (options: unknown) => options,
}));

jest.mock("@auth/prisma-adapter", () => ({
  PrismaAdapter: (...args: readonly unknown[]) =>
    mockPrismaAdapterFactory(...args),
}));

jest.mock("@/lib/prisma", () => ({
  prisma: {
    session: {
      findUnique: (...args: readonly unknown[]) =>
        mockPrismaSessionFindUnique(...args),
    },
    account: {
      updateMany: (...args: readonly unknown[]) =>
        mockPrismaAccountUpdateMany(...args),
    },
    user: {
      findUnique: (...args: readonly unknown[]) =>
        mockPrismaUserFindUnique(...args),
      update: jest.fn(),
    },
  },
}));

jest.mock("@/lib/security/oauth-token-crypto", () => ({
  encryptOAuthToken: (value: string | null) => mockEncryptOAuthToken(value),
}));

function createSessionUser(): SessionUser {
  return {
    id: "user-1",
    email: "user@example.com",
    name: "User",
    image: "https://example.com/avatar.png",
    emailVerified: new Date("2026-01-02T00:00:00.000Z"),
    calendarId: "primary",
    googleTokenExpiresAt: new Date("2026-01-03T00:00:00.000Z"),
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-04T00:00:00.000Z"),
  };
}

function createSessionPayload(user: SessionUser): SessionPayload {
  return {
    user: {
      email: user.email,
      name: user.name,
      image: user.image,
    },
  };
}

function createSessionRecord(user: SessionUser): SessionRecord {
  return {
    sessionToken: "session-token",
    userId: user.id,
    expires: new Date("2026-01-05T00:00:00.000Z"),
    user,
  };
}

function createGoogleAccount(): GoogleAccount {
  return {
    provider: "google",
    providerAccountId: "google-user-1",
    access_token: "fixture-access",
    refresh_token: "fixture-refresh",
    id_token: "fixture-id",
  };
}

function isPerfEntry(value: unknown): value is PerfEntry {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const candidate = value as {
    label?: unknown;
    durationMs?: unknown;
  };

  return (
    typeof candidate.label === "string" &&
    typeof candidate.durationMs === "number"
  );
}

function extractPerfEntries(infoSpy: jest.SpyInstance): PerfEntry[] {
  return infoSpy.mock.calls.flatMap((call) => {
    const payload = call[1];

    if (!Array.isArray(payload)) {
      return [];
    }

    return payload.filter(isPerfEntry);
  });
}

function createAuthorizedRequest(pathname: string) {
  return {
    nextUrl: { pathname },
    url: `https://example.com${pathname}`,
  };
}

async function loadAuthModule() {
  let authModule: typeof import("@/lib/auth");

  await jest.isolateModulesAsync(async () => {
    authModule = await import("@/lib/auth");
  });

  return authModule!;
}

describe("lib/auth", () => {
  const originalPerf = process.env.SHIFTA_PERF;

  beforeEach(() => {
    jest.resetModules();
    jest.clearAllMocks();
    delete process.env.SHIFTA_PERF;
    mockCapturedConfig = undefined;

    mockGoogleProvider.mockReturnValue({ id: "google" });
    mockPrismaAdapterFactory.mockImplementation(() => ({
      linkAccount: mockLinkAccount,
      getSessionAndUser: mockBaseGetSessionAndUser,
    }));
    mockNextAuthFactory.mockImplementation((config: unknown) => {
      mockCapturedConfig = config as CapturedNextAuthConfig;

      return {
        auth: (...args: readonly unknown[]) => mockRawAuth(...args),
        handlers: {
          GET: jest.fn(),
          POST: jest.fn(),
        },
        signIn: jest.fn(),
        signOut: jest.fn(),
      };
    });
  });

  afterAll(() => {
    if (originalPerf === undefined) {
      delete process.env.SHIFTA_PERF;
      return;
    }

    process.env.SHIFTA_PERF = originalPerf;
  });

  it("Google アカウント連携では暗号化したトークンだけを保存する", async () => {
    const account = createGoogleAccount();
    await loadAuthModule();

    await mockCapturedConfig?.adapter.linkAccount?.(account);

    expect(mockLinkAccount).toHaveBeenCalledTimes(1);
    expect(mockLinkAccount).toHaveBeenCalledWith({
      ...account,
      access_token: "encrypted-fixture-access",
      refresh_token: "encrypted-fixture-refresh",
      id_token: "encrypted-fixture-id",
    });
  });

  it("Google アカウント連携で暗号化に失敗したら保存せずに失敗する", async () => {
    const account = createGoogleAccount();
    mockEncryptOAuthToken.mockImplementationOnce(() => {
      throw new Error("encryption unavailable");
    });
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});

    try {
      await loadAuthModule();

      await expect(
        mockCapturedConfig?.adapter.linkAccount?.(account),
      ).rejects.toBeInstanceOf(Error);
      expect(mockLinkAccount).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("Google アカウント連携で暗号化済みの保存に失敗しても元の値で再試行しない", async () => {
    const account = createGoogleAccount();
    const privateFixture = "fixture-private-db-detail";
    mockLinkAccount.mockRejectedValueOnce(new Error(privateFixture));
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});

    try {
      await loadAuthModule();

      const linkAccount = mockCapturedConfig?.adapter.linkAccount?.(account);
      await expect(linkAccount).rejects.toBeInstanceOf(Error);
      await expect(linkAccount).rejects.not.toThrow(privateFixture);
      expect(mockLinkAccount).toHaveBeenCalledTimes(1);
      expect(mockLinkAccount).toHaveBeenCalledWith({
        ...account,
        access_token: "encrypted-fixture-access",
        refresh_token: "encrypted-fixture-refresh",
        id_token: "encrypted-fixture-id",
      });
      expect(inspect(errorSpy.mock.calls, { depth: null })).not.toContain(
        privateFixture,
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  it.each(["encryption", "database"] as const)(
    "Google 再ログイン時に %s のエラーでトークンを保存できなければ認証を拒否する",
    async (failure) => {
      const account = createGoogleAccount();
      const privateFixture = "fixture-private-account-error";
      if (failure === "encryption") {
        mockEncryptOAuthToken.mockImplementationOnce(() => {
          throw new Error(privateFixture);
        });
      } else {
        mockPrismaAccountUpdateMany.mockRejectedValueOnce(
          new Error(privateFixture),
        );
      }
      const errorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => {});

      try {
        await loadAuthModule();

        await expect(
          mockCapturedConfig?.callbacks.signIn({
            account,
            user: { email: "user@example.com" },
          }),
        ).resolves.toBe(false);
        expect(mockPrismaAccountUpdateMany).toHaveBeenCalledTimes(
          failure === "encryption" ? 0 : 1,
        );
        expect(inspect(errorSpy.mock.calls, { depth: null })).not.toContain(
          privateFixture,
        );
      } finally {
        errorSpy.mockRestore();
      }
    },
  );

  it("Google ログインのセッション応答は明示したユーザー情報と有効期限だけを返す", async () => {
    const user = createSessionUser();
    const sessionRecord = createSessionRecord(user);
    const session = {
      ...sessionRecord,
      user: {
        ...user,
        internalUserField: "private-user-fixture",
      },
    };
    await loadAuthModule();

    const response = await mockCapturedConfig?.callbacks.session({
      session,
      user,
    });

    expect(response).toEqual({ user, expires: sessionRecord.expires });
  });

  it("Auth.js のエラーに含まれる内部情報をログに渡さない", async () => {
    const privateFixture = "fixture-private-auth-error";
    const error = new Error("Adapter failure", {
      cause: new Error(privateFixture),
    });
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});

    try {
      await loadAuthModule();
      mockCapturedConfig?.logger?.error(error);

      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(inspect(errorSpy.mock.calls, { depth: null })).not.toContain(
        privateFixture,
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("SHIFTA_PERF 未設定なら auth() no-arg でも追加計測ログを出さずに session を返す", async () => {
    const user = createSessionUser();
    const sessionRecord = createSessionRecord(user);

    mockPrismaSessionFindUnique.mockResolvedValue(sessionRecord);
    mockRawAuth.mockImplementation(async (...args) => {
      if (args.length > 0) {
        return { delegatedArgs: args };
      }

      const resolved =
        await mockCapturedConfig?.adapter.getSessionAndUser?.("session-token");
      if (!resolved) {
        return null;
      }

      return mockCapturedConfig?.callbacks.session({
        session: createSessionPayload(resolved.user),
        user: resolved.user,
      });
    });
    const infoSpy = jest.spyOn(console, "info").mockImplementation(() => {});

    try {
      const { auth } = await loadAuthModule();
      const session = await auth();

      expect(session).toEqual({
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          image: user.image,
          emailVerified: user.emailVerified,
          calendarId: user.calendarId,
          googleTokenExpiresAt: user.googleTokenExpiresAt,
          createdAt: user.createdAt,
          updatedAt: user.updatedAt,
        },
      });
      expect(mockPrismaSessionFindUnique).toHaveBeenCalledWith({
        where: { sessionToken: "session-token" },
        include: { user: true },
      });
      expect(infoSpy).not.toHaveBeenCalled();
    } finally {
      infoSpy.mockRestore();
    }
  });

  it("SHIFTA_PERF=1 なら getSessionAndUser と session callback を同一 auth timing コンテキストで計測する", async () => {
    process.env.SHIFTA_PERF = "1";

    const user = createSessionUser();
    const sessionRecord = createSessionRecord(user);

    mockPrismaSessionFindUnique.mockResolvedValue(sessionRecord);
    mockRawAuth.mockImplementation(async () => {
      const resolved =
        await mockCapturedConfig?.adapter.getSessionAndUser?.("session-token");
      if (!resolved) {
        return null;
      }

      return mockCapturedConfig?.callbacks.session({
        session: createSessionPayload(resolved.user),
        user: resolved.user,
      });
    });
    const infoSpy = jest.spyOn(console, "info").mockImplementation(() => {});

    try {
      const { auth } = await loadAuthModule();
      const session = await auth();
      const perfEntries = extractPerfEntries(infoSpy);

      expect(session).toEqual({
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          image: user.image,
          emailVerified: user.emailVerified,
          calendarId: user.calendarId,
          googleTokenExpiresAt: user.googleTokenExpiresAt,
          createdAt: user.createdAt,
          updatedAt: user.updatedAt,
        },
      });
      expect(mockPrismaSessionFindUnique).toHaveBeenCalledTimes(1);
      expect(infoSpy).toHaveBeenCalledTimes(1);
      expect(perfEntries.map(({ label }) => label)).toEqual([
        "auth:sessionResolve:dbRead",
        "auth:sessionResolve:assemble",
        "auth:sessionResolve",
        "auth:userHydrate",
        "auth:total",
      ]);
      expect(
        perfEntries.every((entry) => Number.isFinite(entry.durationMs)),
      ).toBe(true);
    } finally {
      infoSpy.mockRestore();
    }
  });

  it("auth() に引数がある場合は auth timing コンテキストを作らず既存の委譲を維持する", async () => {
    process.env.SHIFTA_PERF = "1";
    mockRawAuth.mockResolvedValue({
      user: {
        email: "user@example.com",
      },
    });
    const infoSpy = jest.spyOn(console, "info").mockImplementation(() => {});

    try {
      const { auth } = await loadAuthModule();
      const request = new Request(
        "https://example.com/api/auth/session",
      ) as unknown as Parameters<typeof auth>[0];
      const session = await auth(request);

      expect(session).toEqual({
        user: {
          email: "user@example.com",
        },
      });
      expect(mockRawAuth).toHaveBeenCalledWith(request);
      expect(mockPrismaSessionFindUnique).not.toHaveBeenCalled();
      expect(infoSpy).not.toHaveBeenCalled();
    } finally {
      infoSpy.mockRestore();
    }
  });

  it("auth() に middleware 関数を渡す場合も auth timing コンテキストを作らず既存の委譲を維持する", async () => {
    process.env.SHIFTA_PERF = "1";
    const delegatedResult = new Response("ok");
    const middleware = jest.fn(async () => delegatedResult);

    mockRawAuth.mockResolvedValue(delegatedResult);
    const infoSpy = jest.spyOn(console, "info").mockImplementation(() => {});

    try {
      const { auth } = await loadAuthModule();
      const result = await auth(
        middleware as unknown as Parameters<typeof auth>[0],
      );

      expect(result).toBe(delegatedResult);
      expect(mockRawAuth).toHaveBeenCalledWith(middleware);
      expect(mockPrismaSessionFindUnique).not.toHaveBeenCalled();
      expect(infoSpy).not.toHaveBeenCalled();
    } finally {
      infoSpy.mockRestore();
    }
  });

  it("SHIFTA_PERF=1 で getSessionAndUser が失敗した場合はエラーを伝播しつつ perf ログを壊さない", async () => {
    process.env.SHIFTA_PERF = "1";
    const expectedError = new Error("session lookup failed");

    mockPrismaSessionFindUnique.mockRejectedValue(expectedError);
    mockRawAuth.mockImplementation(async () =>
      mockCapturedConfig?.adapter.getSessionAndUser?.("session-token"),
    );
    const infoSpy = jest.spyOn(console, "info").mockImplementation(() => {});

    try {
      const { auth } = await loadAuthModule();

      await expect(auth()).rejects.toThrow(expectedError);

      const perfEntries = extractPerfEntries(infoSpy);

      expect(mockPrismaSessionFindUnique).toHaveBeenCalledTimes(1);
      expect(infoSpy).toHaveBeenCalledTimes(1);
      expect(perfEntries.map(({ label }) => label)).toEqual([
        "auth:sessionResolve:dbRead",
        "auth:sessionResolve",
        "auth:total",
      ]);
      expect(
        perfEntries.every((entry) => Number.isFinite(entry.durationMs)),
      ).toBe(true);
    } finally {
      infoSpy.mockRestore();
    }
  });

  it("未認証は /login を許可し、それ以外は /login へ redirect する既存挙動を維持する", async () => {
    await loadAuthModule();

    await expect(
      mockCapturedConfig?.callbacks.authorized({
        auth: null,
        request: createAuthorizedRequest("/login"),
      }),
    ).resolves.toBe(true);

    const response = (await mockCapturedConfig?.callbacks.authorized({
      auth: null,
      request: createAuthorizedRequest("/my"),
    })) as Response;

    expect(response.headers.get("location")).toBe("https://example.com/login");
  });

  it("認証済み /login は /my へ redirect する既存挙動を維持する", async () => {
    await loadAuthModule();

    const response = (await mockCapturedConfig?.callbacks.authorized({
      auth: {
        user: {
          email: "user@example.com",
          calendarId: "calendar-1",
        },
      },
      request: createAuthorizedRequest("/login"),
    })) as Response;

    expect(response.headers.get("location")).toBe("https://example.com/my");
  });

  describe("開発専用ログイン", () => {
    const fixtureEmail = "developer@shifta.invalid";
    const testToken = "test-only-login-token".repeat(2);

    beforeEach(() => {
      jest.replaceProperty(process, "env", {
        ...process.env,
        NODE_ENV: "development",
        SHIFTA_LOCAL_DEV: "1",
        DATABASE_URL: "postgresql://127.0.0.1:55432/shifta",
        AUTH_SECRET: "test-only-auth-secret".repeat(2),
        SHIFTA_DEV_LOGIN_TOKEN: testToken,
      });
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it.each<[string, Partial<NodeJS.ProcessEnv>]>([
      ["本番モード", { NODE_ENV: "production" }],
      ["明示的な有効化なし", { SHIFTA_LOCAL_DEV: "" }],
      ["外部DB", { DATABASE_URL: "postgresql://db.example.com/shifta" }],
      [
        "外部ホストを指定する接続オプション",
        { DATABASE_URL: "postgresql://localhost/shifta?host=db.example.com" },
      ],
    ])("%s では Google 認証だけを公開する", async (_, overrides) => {
      jest.replaceProperty(process, "env", { ...process.env, ...overrides });

      await loadAuthModule();

      expect(mockCapturedConfig?.providers.map(({ id }) => id)).toEqual([
        "google",
      ]);
    });

    it("有効なトークンでだけ固定の開発ユーザーを認証する", async () => {
      const user = { id: "fixture-user", email: fixtureEmail };
      mockPrismaUserFindUnique.mockResolvedValue(user);
      await loadAuthModule();

      const providers = mockCapturedConfig?.providers;
      expect(providers?.map(({ id }) => id)).toEqual(["local-development"]);
      expect(mockCapturedConfig?.session?.strategy).toBe("jwt");
      const authorize = providers?.[0].authorize;

      await expect(authorize?.({ token: "wrong-token" })).resolves.toBeNull();
      expect(mockPrismaUserFindUnique).not.toHaveBeenCalled();
      await expect(
        authorize?.({ token: testToken, email: "other@example.com" }),
      ).resolves.toEqual(user);
      expect(mockPrismaUserFindUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { email: fixtureEmail } }),
      );
    });

    it("開発ログインから発行された固定ユーザーのトークンだけを受け付ける", async () => {
      await loadAuthModule();

      const jwt = mockCapturedConfig?.callbacks.jwt;
      expect(
        jwt?.({ token: { email: fixtureEmail, sub: "fixture" } }),
      ).toBeNull();
      expect(
        jwt?.({
          token: { email: "other@example.com", sub: "fixture" },
          account: { provider: "local-development" },
        }),
      ).toBeNull();
      const token = jwt?.({
        token: { email: fixtureEmail, sub: "fixture" },
        account: { provider: "local-development" },
      });
      expect(token).toMatchObject({ email: fixtureEmail, sub: "fixture" });
      expect(jwt?.({ token: token! })).toEqual(token);
    });
  });
});
