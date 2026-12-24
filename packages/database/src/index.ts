import { PrismaClient } from "@prisma/client";
import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../../.env") });

declare global {
  // eslint-disable-next-line no-var
  var __xingmaiPrisma: PrismaClient | undefined;
}

export const prisma: PrismaClient =
  globalThis.__xingmaiPrisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["error", "warn"] : ["error"],
  });

if (process.env.NODE_ENV !== "production") {
  globalThis.__xingmaiPrisma = prisma;
}

export * from "@prisma/client";
export * from "./crypto.js";
