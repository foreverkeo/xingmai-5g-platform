import { prisma } from "@xingmai/database";
import type { FastifyRequest } from "fastify";

export interface AuditLogInput {
  tenantId: string;
  userId?: string | null;
  realName?: string | null;
  module: string;
  action: string;
  targetId?: string | null;
  clientIp: string;
  userAgent?: string | null;
  durationMs?: number;
  result: "SUCCESS" | "BLOCKED" | "FAILED";
  detailJson?: Record<string, unknown>;
}

export async function writeAuditLog(input: AuditLogInput): Promise<void> {
  try {
    await prisma.sysAuditLog.create({
      data: {
        tenantId: input.tenantId,
        userId: input.userId ?? null,
        realName: input.realName ?? null,
        module: input.module,
        action: input.action,
        targetId: input.targetId ?? null,
        clientIp: input.clientIp || "127.0.0.1",
        userAgent: input.userAgent ?? null,
        durationMs: input.durationMs ?? 0,
        result: input.result,
        detailJson: (input.detailJson ?? undefined) as any,
      },
    });
  } catch (err) {
    console.error("[audit] Failed to write audit log:", err);
  }
}

export function getClientIp(req: FastifyRequest): string {
  const cfIp = req.headers["cf-connecting-ip"];
  if (typeof cfIp === "string" && cfIp.trim()) {
    return cfIp.trim();
  }
  const realIp = req.headers["x-real-ip"];
  if (typeof realIp === "string" && realIp.trim()) {
    return realIp.trim();
  }
  const fwd = req.headers["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.trim()) {
    return fwd.split(",")[0].trim();
  }
  return req.ip || "127.0.0.1";
}
