import "dotenv/config";
import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaPg } from "@prisma/adapter-pg";
import { isLocalDevelopmentEnabled } from "@/lib/dev-mode";
import { PrismaClient } from "./generated/prisma/client";

const config = {
  connectionString: process.env.DATABASE_URL!,
};
const localDevelopment = isLocalDevelopmentEnabled();
if (
  process.env.NODE_ENV === "development" &&
  process.env.SHIFTA_LOCAL_DEV === "1" &&
  !localDevelopment
) {
  throw new Error(
    "SHIFTA_LOCAL_DEV requires a loopback PostgreSQL DATABASE_URL",
  );
}

const adapter = localDevelopment
  ? new PrismaPg(config)
  : new PrismaNeon(config);

export const prisma = new PrismaClient({ adapter });
