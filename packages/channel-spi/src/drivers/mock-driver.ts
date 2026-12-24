import crypto from "node:crypto";
import type { CarrierCode, MessageFormat } from "@xingmai/shared-types";
import type { ChannelDriver, UnifiedReceipt, UnifiedSendBatch, UnifiedSendResult } from "../types.js";

export interface CarrierSimConfig {
  successRate: number; // 0..1 整体剔除异常后的成功率
  rcsRate: number; // 0..1 5G 直达比例
  aimRate: number; // 0..1 5G 未直达中走阅信成功比例
  abnormalRate: number; // 0..1 空/停/销比例
  delayMs: number; // 模拟回执延迟
  injectFault: boolean; // 故障注入：返回 GW_DISCONN 触发热备切线
}

const DEFAULT_SIM_CONFIG: Record<CarrierCode, CarrierSimConfig> = {
  CMCC: { successRate: 0.992, rcsRate: 0.62, aimRate: 0.7, abnormalRate: 0.012, delayMs: 1200, injectFault: false },
  CTCC: { successRate: 0.989, rcsRate: 0.56, aimRate: 0.68, abnormalRate: 0.014, delayMs: 1400, injectFault: false },
  CUCC: { successRate: 0.987, rcsRate: 0.54, aimRate: 0.66, abnormalRate: 0.015, delayMs: 1500, injectFault: false },
  CBN: { successRate: 0.985, rcsRate: 0.5, aimRate: 0.6, abnormalRate: 0.016, delayMs: 1800, injectFault: false },
};

const VENDORS = ["HUAWEI", "XIAOMI", "OPPO", "VIVO", "HONOR", "APPLE"] as const;

export class MockSandboxRegistry {
  private readonly configs: Record<CarrierCode, CarrierSimConfig>;

  constructor() {
    this.configs = structuredClone(DEFAULT_SIM_CONFIG);
  }

  getAll(): Record<CarrierCode, CarrierSimConfig> {
    return structuredClone(this.configs);
  }

  get(carrier: CarrierCode): CarrierSimConfig {
    return { ...this.configs[carrier] };
  }

  update(carrier: CarrierCode, patch: Partial<CarrierSimConfig>): CarrierSimConfig {
    this.configs[carrier] = { ...this.configs[carrier], ...patch };
    return { ...this.configs[carrier] };
  }

  reset(): void {
    Object.assign(this.configs, structuredClone(DEFAULT_SIM_CONFIG));
  }
}

export const globalSandboxRegistry = new MockSandboxRegistry();

/**
 * 高仿真四网 Mock 驱动（MVP 默认演示与 40,000 条并发压测核心）
 */
export class MockFourNetDriver implements ChannelDriver {
  readonly driverId: string;
  readonly mode = "DIRECT_API" as const;
  readonly carrier: CarrierCode;
  readonly supportedFormats: MessageFormat[] = ["RCS_5G", "AIM_YUEXIN", "VMS_VIDEO", "SMS_TEXT"];

  constructor(
    carrier: CarrierCode,
    private readonly registry: MockSandboxRegistry = globalSandboxRegistry,
    opts?: { driverId?: string; isBackup?: boolean }
  ) {
    this.carrier = carrier;
    this.driverId = opts?.driverId ?? `mock_${carrier.toLowerCase()}${opts?.isBackup ? "_bak" : ""}`;
  }

  async checkCapability(mobiles: string[]) {
    const cfg = this.registry.get(this.carrier);
    return mobiles.map((mobile, i) => {
      const score = ((mobile.charCodeAt(mobile.length - 1) + i) % 100) / 100;
      return {
        mobile,
        rcsSupported: score < cfg.rcsRate,
        aimSupported: score < cfg.rcsRate + (1 - cfg.rcsRate) * cfg.aimRate,
      };
    });
  }

  async uploadMedia(input: { fileName: string; mimeType: string; buffer: Buffer; sha256: string }) {
    const tid = `MOCK_TID_${input.sha256.slice(0, 12)}`;
    return {
      mediaUrl: `https://mock-cdn.xingmai.local/media/${tid}-${input.fileName}`,
      thumbnailUrl: `https://mock-cdn.xingmai.local/thumb/${tid}.jpg`,
      tid,
    };
  }

  async sendBatch(batch: UnifiedSendBatch): Promise<UnifiedSendResult> {
    const cfg = this.registry.get(this.carrier);
    const batchRef = `MOCK-${this.carrier}-${batch.batchId}-${crypto.randomBytes(3).toString("hex")}`;
    const msgIdMap: Record<string, string> = {};
    const simulatedReceipts: UnifiedReceipt[] = [];
    const now = Date.now();

    for (let i = 0; i < batch.items.length; i++) {
      const item = batch.items[i];
      const upstreamMsgId = `M-${this.carrier}-${crypto.randomUUID().slice(0, 12)}`;
      msgIdMap[item.parentMsgId] = upstreamMsgId;

      const vendorBrand = VENDORS[(i + item.mobile.charCodeAt(item.mobile.length - 1)) % VENDORS.length];
      if (cfg.injectFault) {
        simulatedReceipts.push({
          upstreamMsgId,
          parentMsgId: item.parentMsgId,
          mobile: item.mobile,
          sendStatus: "FAILED",
          vendorBrand,
          rawErrCode: "GW_DISCONN",
          stdErrCode: "RT_RETRY",
          receiptAt: new Date(now + 100),
        });
        continue;
      }

      // 确定性伪随机模拟分布（保证 40k 压测可复现且综合成功率 >=98%）
      const seed = (i * 2654435761 + item.mobile.charCodeAt(9) * 31) >>> 0;
      const r = (seed % 10000) / 10000;

      if (r < cfg.abnormalRate) {
        simulatedReceipts.push({
          upstreamMsgId,
          parentMsgId: item.parentMsgId,
          mobile: item.mobile,
          sendStatus: "FAILED",
          vendorBrand,
          rawErrCode: i % 2 === 0 ? "MB:0066" : "STOP",
          stdErrCode: "EX_ABNORMAL",
          receiptAt: new Date(now + 400),
        });
      } else if (batch.format === "RCS_5G") {
        if (r < cfg.abnormalRate + cfg.rcsRate) {
          simulatedReceipts.push({
            upstreamMsgId,
            parentMsgId: item.parentMsgId,
            mobile: item.mobile,
            sendStatus: "DELIVRD",
            deliveredFormat: "RCS_5G",
            vendorBrand,
            rawErrCode: "DeliveredToTerminal",
            stdErrCode: "DELIVRD",
            receiptAt: new Date(now + Math.min(cfg.delayMs, 3000) + (i % 1200)),
          });
        } else {
          simulatedReceipts.push({
            upstreamMsgId,
            parentMsgId: item.parentMsgId,
            mobile: item.mobile,
            sendStatus: r % 0.02 < 0.01 ? "FAILED" : "TIMEOUT",
            vendorBrand,
            rawErrCode: r % 0.02 < 0.01 ? "SVC1002" : "TIME_OUT",
            stdErrCode: r % 0.02 < 0.01 ? "FB_TERM" : "FB_NET",
            receiptAt: new Date(now + Math.min(cfg.delayMs, 5000)),
          });
        }
      } else if (batch.format === "AIM_YUEXIN") {
        if (r < cfg.abnormalRate + cfg.aimRate) {
          simulatedReceipts.push({
            upstreamMsgId,
            parentMsgId: item.parentMsgId,
            mobile: item.mobile,
            sendStatus: "DELIVRD",
            deliveredFormat: "AIM_YUEXIN",
            parseStatus: r < cfg.abnormalRate + cfg.aimRate * 0.82 ? "PARSED" : "UNPARSED",
            vendorBrand,
            rawErrCode: "0",
            stdErrCode: "DELIVRD",
            receiptAt: new Date(now + Math.min(cfg.delayMs, 2500)),
          });
        } else {
          simulatedReceipts.push({
            upstreamMsgId,
            parentMsgId: item.parentMsgId,
            mobile: item.mobile,
            sendStatus: "FAILED",
            vendorBrand,
            rawErrCode: "AIM_UNSUPPORTED",
            stdErrCode: "FB_TERM",
            receiptAt: new Date(now + 1200),
          });
        }
      } else {
        // SMS_TEXT / VMS_VIDEO
        const failCutoff = 1 - cfg.successRate;
        if (r < cfg.abnormalRate + failCutoff * 0.35) {
          simulatedReceipts.push({
            upstreamMsgId,
            parentMsgId: item.parentMsgId,
            mobile: item.mobile,
            sendStatus: "FAILED",
            vendorBrand,
            rawErrCode: "TIME_OUT",
            stdErrCode: "FB_NET",
            receiptAt: new Date(now + 4500),
          });
        } else {
          simulatedReceipts.push({
            upstreamMsgId,
            parentMsgId: item.parentMsgId,
            mobile: item.mobile,
            sendStatus: "DELIVRD",
            deliveredFormat: batch.format,
            vendorBrand,
            rawErrCode: "DELIVRD",
            stdErrCode: "DELIVRD",
            receiptAt: new Date(now + 1800 + (i % 1500)),
          });
        }
      }
    }

    return { accepted: true, batchRef, msgIdMap, simulatedReceipts };
  }

  async revokeMessage(_upstreamMsgId: string, _mobile: string): Promise<boolean> {
    return true;
  }

  async healthCheck() {
    const cfg = this.registry.get(this.carrier);
    return {
      healthy: !cfg.injectFault,
      rttMs: cfg.injectFault ? 9999 : 38 + Math.round(cfg.delayMs / 100),
      detail: cfg.injectFault ? "FAULT_INJECTED: GW_DISCONN" : "MOCK_OK",
    };
  }
}
