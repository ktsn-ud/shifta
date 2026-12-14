import "server-only";

export const LOCAL_DEVELOPMENT_EMAIL = "developer@shifta.invalid";
export const LOCAL_DEVELOPMENT_PROVIDER = "local-development";

const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function isLocalDevelopmentEnabled(): boolean {
  if (
    process.env.NODE_ENV !== "development" ||
    process.env.SHIFTA_LOCAL_DEV !== "1"
  ) {
    return false;
  }

  try {
    const database = new URL(process.env.DATABASE_URL ?? "");
    return (
      (database.protocol === "postgresql:" ||
        database.protocol === "postgres:") &&
      loopbackHosts.has(database.hostname) &&
      [...database.searchParams.keys()].every((key) => key === "schema")
    );
  } catch {
    return false;
  }
}
