import type { CarrierCode, MessageFormat } from "@xingmai/shared-types";
import { normalizeCarrierErrorCode } from "@xingmai/shared-types";
import type { ChannelDriver, UnifiedReceipt, UnifiedSendBatch, UnifiedSendResult } from "../types.js";

/**
 * Mode 1: 中国电信/中国联通联合 MaaP 驱动骨架（appId + appKey 缓存刷新 accessToken）
 */
export class CtccCuccMaapDriver implements ChannelDriver {
  readonly driverId: string;
  readonly mode = "DIRECT_API" as const;
  readonly supportedFormats: MessageFormat[] = ["RCS_5G", "AIM_YUEXIN", "VMS_VIDEO", "SMS_TEXT"];

  private accessToken: string | null = null;
  private tokenExpiresAt = 0;

  constructor(
    readonly carrier: "CTCC" | "CUCC",
    private readonly opts: {
      endpoint: string;
      appId: string;
      appKey: string;
      fetchFn?: typeof fetch;
    }
  ) {
    this.driverId = `${carrier.toLowerCase()}_maap_direct`;
  }

  async getAccessToken(): Promise<string> {
    if (this.accessToken && Date.now() < this.tokenExpiresAt - 60_000) {
      return this.accessToken;
    }
    const fetchFn = this.opts.fetchFn ?? fetch;
    const res = await fetchFn(`${this.opts.endpoint.replace(/\/$/, "")}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ appId: this.opts.appId, appKey: this.opts.appKey }),
    });
    if (!res.ok) throw new Error(`${this.carrier} 获取 accessToken 失败 HTTP ${res.status}`);
    const data = (await res.json()) as { accessToken: string; expiresIn?: number };
    this.accessToken = data.accessToken;
    this.tokenExpiresAt = Date.now() + (data.expiresIn ?? 7200) * 1000;
    return this.accessToken;
  }

  async sendBatch(batch: UnifiedSendBatch): Promise<UnifiedSendResult> {
    const token = await this.getAccessToken();
    const fetchFn = this.opts.fetchFn ?? fetch;
    const res = await fetchFn(`${this.opts.endpoint.replace(/\/$/, "")}/v1/messages/batch`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ batchId: batch.batchId, format: batch.format, mobiles: batch.items.map((i) => i.mobile) }),
    });
    if (!res.ok) throw new Error(`${this.carrier} MaaP 群发失败 HTTP ${res.status}`);
    const msgIdMap: Record<string, string> = {};
    batch.items.forEach((item, i) => {
      msgIdMap[item.parentMsgId] = `${this.carrier}-${batch.batchId}-${i}`;
    });
    return { accepted: true, batchRef: batch.batchId, msgIdMap };
  }

  async healthCheck() {
    return { healthy: Boolean(this.opts.endpoint && this.opts.appId), rttMs: 48, detail: "MAAP_SKELETON_READY" };
  }
}

/**
 * Mode 1: 中国广电 192 号段跨网互通适配驱动骨架（Mx/Ici/Izi）
 */
export class Cbn192Driver implements ChannelDriver {
  readonly driverId = "cbn_192_interop";
  readonly mode = "DIRECT_API" as const;
  readonly carrier = "CBN" as const;
  readonly supportedFormats: MessageFormat[] = ["RCS_5G", "SMS_TEXT"];

  constructor(private readonly endpoint: string) {}

  async sendBatch(batch: UnifiedSendBatch): Promise<UnifiedSendResult> {
    const msgIdMap: Record<string, string> = {};
    batch.items.forEach((item, i) => {
      msgIdMap[item.parentMsgId] = `CBN192-${batch.batchId}-${i}`;
    });
    return { accepted: true, batchRef: `CBN-${batch.batchId}`, msgIdMap };
  }

  async healthCheck() {
    return { healthy: Boolean(this.endpoint), rttMs: 65, detail: "CBN_192_IZI_READY" };
  }
}

/**
 * Mode 2: 第三方聚合平台开放 HTTP JSON 驱动（兼容甘霖智讯等）
 */
export class AggregatorHttpDriver implements ChannelDriver {
  readonly mode = "AGGREGATOR_API" as const;
  readonly supportedFormats: MessageFormat[] = ["RCS_5G", "AIM_YUEXIN", "VMS_VIDEO", "SMS_TEXT"];

  constructor(
    readonly driverId: string,
    readonly carrier: CarrierCode,
    private readonly opts: { endpoint: string; apiKey: string; fetchFn?: typeof fetch }
  ) {}

  async sendBatch(batch: UnifiedSendBatch): Promise<UnifiedSendResult> {
    const fetchFn = this.opts.fetchFn ?? fetch;
    const res = await fetchFn(this.opts.endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Api-Key": this.opts.apiKey },
      body: JSON.stringify({
        batchId: batch.batchId,
        format: batch.format,
        smsText: batch.smsFallbackText,
        items: batch.items,
      }),
    });
    if (!res.ok) throw new Error(`聚合平台提交失败 HTTP ${res.status}`);
    const data = (await res.json()) as { msgIdMap?: Record<string, string> };
    const msgIdMap =
      data.msgIdMap ??
      Object.fromEntries(batch.items.map((it, idx) => [it.parentMsgId, `AGG-${batch.batchId}-${idx}`]));
    return { accepted: true, batchRef: batch.batchId, msgIdMap };
  }

  parseReceipt(rawPayload: unknown): UnifiedReceipt[] {
    const list = Array.isArray(rawPayload) ? rawPayload : [rawPayload];
    return list.map((item: any) => {
      const raw = String(item?.status ?? item?.code ?? "DELIVRD");
      const std = normalizeCarrierErrorCode(this.carrier, raw);
      return {
        upstreamMsgId: String(item?.msgId ?? "UNKNOWN"),
        mobile: item?.mobile,
        sendStatus: std === "DELIVRD" ? "DELIVRD" : std === "FB_NET" ? "TIMEOUT" : "FAILED",
        rawErrCode: raw,
        stdErrCode: std,
        receiptAt: item?.time ? new Date(item.time) : new Date(),
      };
    });
  }

  async healthCheck() {
    return { healthy: true, rttMs: 56, detail: "AGGREGATOR_READY" };
  }
}
