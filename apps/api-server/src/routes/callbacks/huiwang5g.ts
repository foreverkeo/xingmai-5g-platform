import type { FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import { isValidChineseMobile } from "@xingmai/shared-types";
import { decryptAes128Gcm, prisma, protectMobile } from "@xingmai/database";
import { acquireFinalDelivrdLock } from "@xingmai/dispatch-worker";
import {
  Huiwang5gCspDriver,
  parseHuiwangReports,
  parseHuiwangTemplatePush,
  parseHuiwangUpstream,
} from "@xingmai/channel-spi";
import { getClientIp, writeAuditLog } from "../../plugins/auditLogger.js";

export const HUIWANG_5G_CHANNEL_ID = "ch_huiwang_5g_csp";
export const DEFAULT_HUIWANG_GATEWAY = "http://121.37.9.66:8001/sms";
export const DEFAULT_HUIWANG_SIGN_NAME = "【浙江省公安厅新闻中心】";

export interface Huiwang5gCreds {
  userName: string;
  password: string;
  signName: string;
  extcode?: string;
  autoRenew?: boolean;
}

export interface Huiwang5gRuntimeConfig {
  configured: boolean;
  enabled: boolean;
  source: "db" | "env" | "none";
  gatewayUrl: string;
  userNameMasked: string;
  signName: string;
  extcode: string;
  autoRenew: boolean;
  creds: Huiwang5gCreds | null;
}

function maskAccount(value: string): string {
  const s = value.trim();
  if (!s) return "";
  if (s.length <= 4) return `${s.slice(0, 1)}***`;
  return `${s.slice(0, 2)}****${s.slice(-2)}`;
}

export function mapHuiwangTemplateStatus(raw: "0" | "1" | "2"): "PENDING" | "APPROVED" | "REJECTED" {
  return raw === "1" ? "APPROVED" : raw === "2" ? "REJECTED" : "PENDING";
}

export async function loadHuiwang5gRuntimeConfig(): Promise<Huiwang5gRuntimeConfig> {
  const row = await prisma.channelConfig.findUnique({ where: { id: HUIWANG_5G_CHANNEL_ID } });
  let dbCreds: Huiwang5gCreds | null = null;
  if (row?.credEnc) {
    try {
      const parsed = JSON.parse(decryptAes128Gcm(row.credEnc)) as Partial<Huiwang5gCreds>;
      if (parsed.userName || parsed.password || parsed.signName) {
        dbCreds = {
          userName: String(parsed.userName ?? "").trim(),
          password: String(parsed.password ?? "").trim(),
          signName: String(parsed.signName ?? DEFAULT_HUIWANG_SIGN_NAME).trim() || DEFAULT_HUIWANG_SIGN_NAME,
          extcode: parsed.extcode ? String(parsed.extcode).trim() : "",
          autoRenew: Boolean(parsed.autoRenew),
        };
      }
    } catch {
      dbCreds = null;
    }
  }

  const envUser = (process.env.HUIWANG_5G_USERNAME ?? "").trim();
  const envPass = (process.env.HUIWANG_5G_PASSWORD ?? "").trim();
  const envSign = (process.env.HUIWANG_5G_SIGN_NAME ?? DEFAULT_HUIWANG_SIGN_NAME).trim() || DEFAULT_HUIWANG_SIGN_NAME;
  const envExt = (process.env.HUIWANG_5G_EXTCODE ?? "").trim();
  const hasEnv = Boolean(envUser || envPass);

  const creds: Huiwang5gCreds | null = dbCreds
    ? dbCreds
    : hasEnv
    ? { userName: envUser, password: envPass, signName: envSign, extcode: envExt, autoRenew: false }
    : null;

  const source: "db" | "env" | "none" = dbCreds ? "db" : hasEnv ? "env" : "none";
  const gatewayUrl = (row?.endpointUrl || process.env.HUIWANG_5G_GATEWAY_URL || DEFAULT_HUIWANG_GATEWAY).replace(/\/$/, "");
  const enabled = row ? row.enabled : process.env.HUIWANG_5G_ENABLED === "true";
  const configured = Boolean(creds && creds.userName && creds.password);

  return {
    configured,
    enabled,
    source,
    gatewayUrl,
    userNameMasked: maskAccount(creds?.userName ?? ""),
    signName: creds?.signName || DEFAULT_HUIWANG_SIGN_NAME,
    extcode: creds?.extcode ?? "",
    autoRenew: Boolean(creds?.autoRenew),
    creds,
  };
}

export async function createHuiwang5gDriverFromConfig(): Promise<{
  driver: Huiwang5gCspDriver;
  config: Huiwang5gRuntimeConfig;
}> {
  const config = await loadHuiwang5gRuntimeConfig();
  if (!config.configured || !config.creds) {
    const err = new Error("汇网 5G CSP 通道尚未配置完整的 userName 与 password") as Error & {
      statusCode?: number;
    };
    err.statusCode = 400;
    throw err;
  }

  const driver = new Huiwang5gCspDriver({
    driverId: HUIWANG_5G_CHANNEL_ID,
    gatewayUrl: config.gatewayUrl,
    userName: config.creds.userName,
    password: config.creds.password,
    signName: config.signName,
    extcode: config.extcode || undefined,
    autoRenew: config.autoRenew,
  });

  return { driver, config };
}

export async function processHuiwangTemplatePush(
  rawBody: unknown,
  opts?: { clientIp?: string; tenantId?: string }
): Promise<{ updated: boolean; templateId: number | null; status: string | null }> {
  const parsed = parseHuiwangTemplatePush(rawBody);
  if (!parsed) {
    return { updated: false, templateId: null, status: null };
  }

  const mappedStatus = mapHuiwangTemplateStatus(parsed.status);
  let updated = false;
  let tenantId = opts?.tenantId ?? "tenant_zj_gat_2027";

  if (parsed.callData) {
    const issue = await prisma.newsIssue.findUnique({ where: { id: parsed.callData } });
    if (issue) {
      tenantId = issue.tenantId;
      const currentPayload =
        issue.cardPayloadJson && typeof issue.cardPayloadJson === "object"
          ? (issue.cardPayloadJson as Record<string, unknown>)
          : {};
      await prisma.newsIssue.update({
        where: { id: issue.id },
        data: {
          cardPayloadJson: {
            ...currentPayload,
            huiwangTemplateId: parsed.templateId,
            huiwangTemplateStatus: mappedStatus,
            huiwangTemplateMessage: parsed.message,
            huiwangSyncedAt: new Date().toISOString(),
          } as any,
        },
      });
      updated = true;
    }
  }

  await writeAuditLog({
    tenantId,
    module: "CALLBACK_HUIWANG_5G",
    action: "HUIWANG_TEMPLATE_STATUS",
    targetId: parsed.callData || String(parsed.templateId),
    clientIp: opts?.clientIp ?? "unknown",
    result: "SUCCESS",
    detailJson: {
      templateId: parsed.templateId,
      rawStatus: parsed.status,
      status: mappedStatus,
      message: parsed.message,
      updated,
    },
  });

  return { updated, templateId: parsed.templateId, status: mappedStatus };
}

export async function processHuiwangReports(
  redis: Redis,
  rawBody: unknown,
  opts?: { clientIp?: string; tenantId?: string }
): Promise<{ total: number; matched: number; delivered: number }> {
  const receipts = parseHuiwangReports(rawBody);
  let matched = 0;
  let delivered = 0;

  for (const rc of receipts) {
    if (!rc.upstreamMsgId) continue;
    const baseMsgId = rc.upstreamMsgId.split(":")[0];

    const attempt = await prisma.msgChildAttempt.findFirst({
      where: {
        OR: [
          { upstreamMsgId: rc.upstreamMsgId },
          { upstreamMsgId: baseMsgId },
        ],
      },
      orderBy: { attemptNo: "desc" },
    });
    if (!attempt) continue;
    matched++;

    const deliverMs = Math.max(0, rc.receiptAt.getTime() - attempt.sentAt.getTime());
    const channelFormat = rc.deliveredFormat ?? attempt.channelFormat;

    await prisma.msgChildAttempt.update({
      where: { id: attempt.id },
      data: {
        sendStatus: rc.sendStatus,
        channelFormat,
        rawErrCode: rc.rawErrCode,
        stdErrCode: rc.stdErrCode,
        receiptAt: rc.receiptAt,
        deliverMs,
      },
    });

    const parent = await prisma.msgParentTask.findUnique({
      where: { parentMsgId: attempt.parentMsgId },
    });
    if (!parent) continue;

    if (rc.stdErrCode === "DELIVRD") {
      const wonLock = await acquireFinalDelivrdLock(redis, attempt.parentMsgId);
      if (wonLock) {
        const finalChannel = rc.deliveredFormat ?? "RCS_5G";
        await prisma.msgParentTask.update({
          where: { parentMsgId: attempt.parentMsgId },
          data: {
            finalStatus: "DELIVRD",
            finalChannel,
            isFallback: finalChannel !== "RCS_5G",
            billCount: 1,
            deliverTime: rc.receiptAt,
          },
        });
        delivered++;
      }
    } else if (rc.stdErrCode === "EX_ABNORMAL") {
      await prisma.msgParentTask.update({
        where: { parentMsgId: attempt.parentMsgId },
        data: {
          finalStatus: "EXCLUDED",
          billCount: 0,
        },
      });
    } else if (parent.finalStatus === "PENDING") {
      await prisma.msgParentTask.update({
        where: { parentMsgId: attempt.parentMsgId },
        data: {
          finalStatus: "FAILED",
          finalChannel: rc.deliveredFormat ?? "RCS_5G",
        },
      });
    }
  }

  await writeAuditLog({
    tenantId: opts?.tenantId ?? "tenant_zj_gat_2027",
    module: "CALLBACK_HUIWANG_5G",
    action: "HUIWANG_REPORT_RECEIVED",
    clientIp: opts?.clientIp ?? "unknown",
    result: "SUCCESS",
    detailJson: { total: receipts.length, matched, delivered },
  });

  return { total: receipts.length, matched, delivered };
}

export async function processHuiwangUpstream(
  rawBody: unknown,
  tenantId = "tenant_zj_gat_2027",
  opts?: { clientIp?: string }
): Promise<{ total: number; unsubscribed: number }> {
  const messages = parseHuiwangUpstream(rawBody);
  let unsubscribed = 0;
  const samples: Array<{
    mobileMask: string;
    content: string;
    destId?: string;
    receiveTime: string;
    isUnsubscribe: boolean;
  }> = [];

  for (const item of messages) {
    let mobileMask = "****";
    if (isValidChineseMobile(item.phone)) {
      const p = protectMobile(item.phone);
      mobileMask = p.mobileMask;
      if (item.isUnsubscribe) {
        await prisma.blacklist.upsert({
          where: {
            tenantId_mobileHash_scope: {
              tenantId,
              mobileHash: p.mobileHash,
              scope: "TENANT",
            },
          },
          update: { source: "USER_TD" },
          create: {
            tenantId,
            mobileHash: p.mobileHash,
            scope: "TENANT",
            source: "USER_TD",
          },
        });
        unsubscribed++;
      }
    }
    if (samples.length < 10) {
      samples.push({
        mobileMask,
        content: item.content,
        destId: item.destId,
        receiveTime: item.receiveTime,
        isUnsubscribe: item.isUnsubscribe,
      });
    }
  }

  await writeAuditLog({
    tenantId,
    module: "CALLBACK_HUIWANG_5G",
    action: "HUIWANG_UPSTREAM_RECEIVED",
    clientIp: opts?.clientIp ?? "unknown",
    result: "SUCCESS",
    detailJson: { total: messages.length, unsubscribed, samples },
  });

  return { total: messages.length, unsubscribed };
}

export function registerHuiwang5gCallbackRoutes(app: FastifyInstance, redis: Redis): void {
  // 模板审核推送回调（要求返回 HTTP 200）
  app.post("/api/callbacks/huiwang5g/template", async (req) => {
    await processHuiwangTemplatePush(req.body, { clientIp: getClientIp(req) });
    return { code: 0, message: "ok" };
  });

  // 回执状态推送回调（要求返回 HTTP 200）
  app.post("/api/callbacks/huiwang5g/report", async (req) => {
    await processHuiwangReports(redis, req.body, { clientIp: getClientIp(req) });
    return { code: 0, message: "ok" };
  });

  // 上行回复/TD退订推送回调（要求返回 HTTP 200）
  app.post("/api/callbacks/huiwang5g/upstream", async (req) => {
    await processHuiwangUpstream(req.body, "tenant_zj_gat_2027", { clientIp: getClientIp(req) });
    return { code: 0, message: "ok" };
  });
}
