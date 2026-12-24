import crypto from "node:crypto";
import type { AuthUser, UserRole } from "@xingmai/shared-types";
import type { FastifyReply, FastifyRequest } from "fastify";
import { writeAuditLog, getClientIp } from "./auditLogger.js";

const JWT_SECRET = process.env.JWT_SECRET ?? "xingmai-2027-jwt-secret-change-in-production";

declare module "fastify" {
  interface FastifyRequest {
    authUser?: AuthUser;
    rawBody?: string;
  }
}

export interface SessionPayload extends AuthUser {
  exp: number;
}

export function signSessionToken(user: AuthUser, ttlSeconds = 8 * 3600): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload: SessionPayload = {
    ...user,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto.createHmac("sha256", JWT_SECRET).update(`${header}.${body}`).digest("base64url");
  return `${header}.${body}.${sig}`;
}

export function verifySessionToken(token: string): SessionPayload | null {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [header, body, sig] = parts;
    const expected = crypto.createHmac("sha256", JWT_SECRET).update(`${header}.${body}`).digest("base64url");
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
      return null;
    }
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as SessionPayload;
    if (payload.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export function extractBearerOrCookie(req: FastifyRequest): string | null {
  const auth = req.headers.authorization;
  if (typeof auth === "string" && auth.startsWith("Bearer ")) {
    return auth.slice(7).trim();
  }
  const cookieToken = (req.cookies as Record<string, string> | undefined)?.xm_session;
  if (cookieToken) return cookieToken;
  return null;
}

export async function requireAuth(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const token = extractBearerOrCookie(req);
  if (!token) {
    return reply.code(401).send({ error: "UNAUTHORIZED", message: "请先完成安全登录与 2FA 核验" });
  }
  const payload = verifySessionToken(token);
  if (!payload) {
    return reply.code(401).send({ error: "SESSION_EXPIRED", message: "会话已过期或签名无效，请重新登录" });
  }
  req.authUser = {
    id: payload.id,
    tenantId: payload.tenantId,
    username: payload.username,
    realName: payload.realName,
    role: payload.role,
    mobileMask: payload.mobileMask,
  };
}

export function requireRoles(allowed: UserRole[], moduleLabel = "RBAC") {
  return async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    await requireAuth(req, reply);
    if (reply.sent) return;
    const user = req.authUser!;
    if (!allowed.includes(user.role)) {
      await writeAuditLog({
        tenantId: user.tenantId,
        userId: user.id,
        realName: user.realName,
        module: moduleLabel,
        action: "RBAC_FORBIDDEN",
        clientIp: getClientIp(req),
        userAgent: req.headers["user-agent"],
        result: "BLOCKED",
        detailJson: { role: user.role, required: allowed, url: req.url, method: req.method },
      });
      return reply.code(403).send({
        error: "FORBIDDEN",
        message: `护栏 7 最小权限拦截：当前角色 ${user.role} 无权访问该资源`,
      });
    }
  };
}
