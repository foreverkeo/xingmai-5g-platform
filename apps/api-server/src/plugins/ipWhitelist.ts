import { prisma } from "@xingmai/database";
import type { FastifyReply, FastifyRequest } from "fastify";
import { getClientIp, writeAuditLog } from "./auditLogger.js";

function ipToInt(ip: string): number | null {
  const clean = ip.replace(/^::ffff:/, "");
  const parts = clean.split(".").map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return null;
  }
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}

export function ipMatchesCidr(ip: string, cidr: string): boolean {
  const cleanIp = ip.replace(/^::ffff:/, "");
  if (cleanIp === "::1" || cleanIp === "127.0.0.1" || cleanIp === "localhost") {
    return true;
  }
  const [range, maskStr] = cidr.split("/");
  if (!maskStr) {
    return cleanIp === range;
  }
  const bits = Number(maskStr);
  if (bits === 0) return true;
  const ipNum = ipToInt(cleanIp);
  const rangeNum = ipToInt(range);
  if (ipNum === null || rangeNum === null || Number.isNaN(bits) || bits < 0 || bits > 32) {
    return false;
  }
  const mask = bits === 32 ? 0xffffffff : (~0 << (32 - bits)) >>> 0;
  return (ipNum & mask) === (rangeNum & mask);
}

export async function ipWhitelistGuard(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (
    req.url === "/health" ||
    req.url.startsWith("/docs") ||
    req.url.startsWith("/api/internal/assets") ||
    req.url.startsWith("/api/callbacks/")
  ) {
    return;
  }
  const clientIp = getClientIp(req);
  if (clientIp === "127.0.0.1" || clientIp === "::1" || clientIp === "::ffff:127.0.0.1") {
    return;
  }
  const rules = await prisma.sysIpWhitelist.findMany({ where: { enabled: true } });
  if (rules.length === 0) return;
  const allowed = rules.some((r) => ipMatchesCidr(clientIp, r.cidr));
  if (!allowed) {
    await writeAuditLog({
      tenantId: "tenant_zj_gat_2027",
      module: "SECURITY",
      action: "IP_WHITELIST_BLOCKED",
      clientIp,
      userAgent: req.headers["user-agent"],
      result: "BLOCKED",
      detailJson: { url: req.url },
    });
    return reply.code(403).send({ error: "IP_NOT_ALLOWED", message: `来源 IP ${clientIp} 未命中安全白名单` });
  }
}
