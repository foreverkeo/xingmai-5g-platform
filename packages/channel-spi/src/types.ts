import type { CarrierCode, DriverMode, MessageFormat, StdErrCode } from "@xingmai/shared-types";

export interface UnifiedSendBatch {
  batchId: string;
  issueId: string;
  chatbotUri: string;
  format: MessageFormat;
  cardPayload?: unknown;
  aimTemplateId?: string;
  vmsTemplateId?: string;
  smsFallbackText?: string;
  rcsTimeoutSeconds: number;
  items: Array<{ parentMsgId: string; mobile: string }>;
}

export interface UnifiedReceipt {
  upstreamMsgId: string;
  parentMsgId?: string;
  mobile?: string;
  sendStatus: "DELIVRD" | "FAILED" | "TIMEOUT";
  deliveredFormat?: MessageFormat;
  parseStatus?: "PARSED" | "UNPARSED"; // 5G阅信专用
  vendorBrand?: string; // 终端厂商（用于效果漏斗）
  rawErrCode: string;
  stdErrCode: StdErrCode;
  receiptAt: Date;
}

export interface UnifiedSendResult {
  accepted: boolean;
  batchRef: string;
  msgIdMap: Record<string, string>;
  hitlJobId?: string;
  simulatedReceipts?: UnifiedReceipt[];
}

export interface ChannelDriver {
  readonly driverId: string;
  readonly mode: DriverMode;
  readonly carrier: CarrierCode;
  readonly supportedFormats: MessageFormat[];

  checkCapability?(
    mobiles: string[],
    aimTemplateId?: string
  ): Promise<Array<{ mobile: string; rcsSupported: boolean; aimSupported: boolean }>>;

  uploadMedia?(input: {
    fileName: string;
    mimeType: string;
    buffer: Buffer;
    sha256: string;
  }): Promise<{ mediaUrl: string; thumbnailUrl?: string; tid: string }>;

  sendBatch(batch: UnifiedSendBatch): Promise<UnifiedSendResult>;

  revokeMessage?(upstreamMsgId: string, mobile: string): Promise<boolean>;

  parseReceipt?(rawPayload: unknown): UnifiedReceipt[];

  pollReceipts?(batchRef: string): Promise<UnifiedReceipt[]>;

  healthCheck(): Promise<{ healthy: boolean; rttMs: number; detail?: string }>;
}
