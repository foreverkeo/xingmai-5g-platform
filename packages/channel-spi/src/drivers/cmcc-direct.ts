import crypto from "node:crypto";
import { normalizeCarrierErrorCode, type MessageFormat } from "@xingmai/shared-types";
import type { ChannelDriver, UnifiedReceipt, UnifiedSendBatch, UnifiedSendResult } from "../types.js";

export interface CmccDriverOptions {
  driverId?: string;
  endpoint?: string; // 默认华东南接入域名 https://hdn-csp-cgw.cmicmaap.com
  cspId: string;
  cspToken: string;
  fetchFn?: typeof fetch;
}

/**
 * Mode 1: 中国移动 5G 行业消息接入层直连驱动（严格对齐 V2.1.21 接口规范）
 * - 鉴权：Authorization: Basic BASE64(cspid:SHA256(cspToken+Date))
 * - 群发：POST /messaging/group/v1/outbound/{chatbotURI}/requests（单批 <= 100 号码）
 * - 能力验证：POST /ue/v2/capability/5gmsg/{chatbotURI}
 * - 撤回：PUT /messaging/group/v1/outbound/{chatbotURI}/requests/{msgId}/status
 */
export class CmccDirectDriver implements ChannelDriver {
  readonly driverId: string;
  readonly mode = "DIRECT_API" as const;
  readonly carrier = "CMCC" as const;
  readonly supportedFormats: MessageFormat[] = ["RCS_5G", "AIM_YUEXIN", "SMS_TEXT"];

  private readonly endpoint: string;
  private readonly cspId: string;
  private readonly cspToken: string;
  private readonly fetchFn: typeof fetch;

  constructor(opts: CmccDriverOptions) {
    this.driverId = opts.driverId ?? "cmcc_v2121_direct";
    this.endpoint = (opts.endpoint ?? "https://hdn-csp-cgw.cmicmaap.com").replace(/\/$/, "");
    this.cspId = opts.cspId;
    this.cspToken = opts.cspToken;
    this.fetchFn = opts.fetchFn ?? fetch;
  }

  /**
   * 构造 V2.1.21 标准 Authorization 头与 RFC1123 Date
   */
  buildAuthHeaders(dateStr?: string): { Authorization: string; Date: string } {
    const date = dateStr ?? new Date().toUTCString();
    const digest = crypto
      .createHash("sha256")
      .update(`${this.cspToken}${date}`)
      .digest("hex");
    const encoded = Buffer.from(`${this.cspId}:${digest}`).toString("base64");
    return {
      Authorization: `Basic ${encoded}`,
      Date: date,
    };
  }

  /**
   * 按 V2.1.21 硬约束拆分单批 <= 100 个号码
   */
  chunkItems<T>(items: T[], size = 100): T[][] {
    const chunks: T[][] = [];
    for (let i = 0; i < items.length; i += size) {
      chunks.push(items.slice(i, i + size));
    }
    return chunks;
  }

  async checkCapability(mobiles: string[]) {
    const auth = this.buildAuthHeaders();
    const res = await this.fetchFn(`${this.endpoint}/ue/v2/capability/5gmsg/default`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...auth },
      body: JSON.stringify({ destinationAddress: mobiles.map((m) => `tel:+86${m}`) }),
    });
    if (!res.ok) {
      throw new Error(`CMCC 能力查询失败 HTTP ${res.status}`);
    }
    const data = (await res.json()) as {
      results?: Array<{ address: string; rcsSupported?: boolean; aimSupported?: boolean }>;
    };
    return (data.results ?? []).map((r) => ({
      mobile: r.address.replace(/^tel:\+86/, ""),
      rcsSupported: Boolean(r.rcsSupported),
      aimSupported: Boolean(r.aimSupported),
    }));
  }

  async sendBatch(batch: UnifiedSendBatch): Promise<UnifiedSendResult> {
    const auth = this.buildAuthHeaders();
    const chunks = this.chunkItems(batch.items, 100);
    const msgIdMap: Record<string, string> = {};
    const url = `${this.endpoint}/messaging/group/v1/outbound/${encodeURIComponent(batch.chatbotUri)}/requests`;

    for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
      const chunk = chunks[cIdx];
      const payload = {
        messageId: `${batch.batchId}-${cIdx + 1}`,
        destinationAddress: chunk.map((i) => `tel:+86${i.mobile}`),
        messageList: [
          batch.format === "RCS_5G"
            ? { contentType: "application/vnd.gsma.botmessage.v1.0+json", contentText: JSON.stringify(batch.cardPayload ?? {}) }
            : { contentType: "text/plain", contentText: batch.smsFallbackText ?? "" },
        ],
        fallback: {
          shortMessageSupported: Boolean(batch.smsFallbackText),
          multimediaMessageSupported: Boolean(batch.vmsTemplateId),
          temporaryStoredTime: batch.rcsTimeoutSeconds,
          bodyText: batch.smsFallbackText,
        },
      };

      const res = await this.fetchFn(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...auth },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        throw new Error(`CMCC V2.1.21 群发失败 HTTP ${res.status} (batch chunk ${cIdx + 1}/${chunks.length})`);
      }
      const respJson = (await res.json()) as { messageId?: string };
      const upBase = respJson.messageId ?? payload.messageId;
      for (const item of chunk) {
        msgIdMap[item.parentMsgId] = `${upBase}:${item.mobile}`;
      }
    }

    return { accepted: true, batchRef: batch.batchId, msgIdMap };
  }

  async revokeMessage(upstreamMsgId: string, mobile: string): Promise<boolean> {
    const auth = this.buildAuthHeaders();
    const res = await this.fetchFn(
      `${this.endpoint}/messaging/group/v1/outbound/default/requests/${encodeURIComponent(upstreamMsgId)}/status`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...auth },
        body: JSON.stringify({ status: "Revoke", address: `tel:+86${mobile}` }),
      }
    );
    return res.ok;
  }

  /**
   * 解析 V2.1.21 deliveryInfoNotification 异步状态报告
   */
  parseReceipt(rawPayload: unknown): UnifiedReceipt[] {
    const obj = (rawPayload ?? {}) as {
      messageId?: string;
      deliveryInfoList?: Array<{
        address?: string;
        deliveryStatus?: string;
        errorCode?: string;
        fallbackChannel?: string;
        vendor?: string;
        reportTime?: string;
      }>;
    };
    const list = obj.deliveryInfoList ?? [];
    return list.map((d) => {
      const rawCode = d.errorCode ?? d.deliveryStatus ?? "TIME_OUT";
      const stdErrCode = normalizeCarrierErrorCode("CMCC", rawCode);
      const mobile = (d.address ?? "").replace(/^tel:\+86/, "");
      return {
        upstreamMsgId: `${obj.messageId ?? "UNKNOWN"}:${mobile}`,
        mobile,
        sendStatus:
          stdErrCode === "DELIVRD"
            ? "DELIVRD"
            : stdErrCode === "FB_NET"
            ? "TIMEOUT"
            : "FAILED",
        deliveredFormat:
          d.fallbackChannel === "SMS"
            ? "SMS_TEXT"
            : d.fallbackChannel === "MMS"
            ? "VMS_VIDEO"
            : "RCS_5G",
        vendorBrand: d.vendor,
        rawErrCode: rawCode,
        stdErrCode,
        receiptAt: d.reportTime ? new Date(d.reportTime) : new Date(),
      };
    });
  }

  async healthCheck() {
    const start = Date.now();
    try {
      const auth = this.buildAuthHeaders();
      const res = await this.fetchFn(`${this.endpoint}/health`, {
        method: "GET",
        headers: auth,
        signal: AbortSignal.timeout(3000),
      });
      return { healthy: res.ok, rttMs: Date.now() - start, detail: `HTTP ${res.status}` };
    } catch (e) {
      return { healthy: false, rttMs: Date.now() - start, detail: e instanceof Error ? e.message : "UNREACHABLE" };
    }
  }
}
