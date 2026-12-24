import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CarrierCode, MessageFormat } from "@xingmai/shared-types";
import type { ChannelDriver, UnifiedSendBatch, UnifiedSendResult } from "../types.js";

export interface YuexinMcpOptions {
  driverId?: string;
  carrier?: CarrierCode;
  mcpUrl?: string; // 默认梦网天慧阅信 MCP：https://ccms.zclick.cn:57263/mcp
  apiKey?: string;
  toolNames?: {
    sendBatch?: string;
    createTemplate?: string;
    queryReport?: string;
  };
}

/**
 * Mode 3: 基于 @modelcontextprotocol/sdk 的标准 MCP over HTTP 客户端
 * 支持直连梦网天慧 5G 阅信 MCP 服务（模板创建、状态查询、厂商级效果漏斗同步）
 */
export class YuexinMcpDriver implements ChannelDriver {
  readonly driverId: string;
  readonly mode = "MCP_CLIENT" as const;
  readonly carrier: CarrierCode;
  readonly supportedFormats: MessageFormat[] = ["AIM_YUEXIN"];

  private readonly mcpUrl: string;
  private readonly apiKey?: string;
  private readonly toolNames: Required<NonNullable<YuexinMcpOptions["toolNames"]>>;

  constructor(opts: YuexinMcpOptions = {}) {
    this.driverId = opts.driverId ?? "yuexin_mcp_client";
    this.carrier = opts.carrier ?? "CMCC";
    this.mcpUrl = opts.mcpUrl ?? "https://ccms.zclick.cn:57263/mcp";
    this.apiKey = opts.apiKey;
    this.toolNames = {
      sendBatch: opts.toolNames?.sendBatch ?? "aim_send_batch",
      createTemplate: opts.toolNames?.createTemplate ?? "aim_create_template",
      queryReport: opts.toolNames?.queryReport ?? "aim_query_funnel_report",
    };
  }

  private async withClient<T>(fn: (client: Client) => Promise<T>): Promise<T> {
    const client = new Client({ name: "xingmai-5g-platform", version: "0.1.0" });
    const transport = new StreamableHTTPClientTransport(new URL(this.mcpUrl), {
      requestInit: this.apiKey
        ? { headers: { Authorization: `Bearer ${this.apiKey}` } }
        : undefined,
    });
    await client.connect(transport);
    try {
      return await fn(client);
    } finally {
      await client.close();
    }
  }

  async createAimTemplate(input: { name: string; title: string; summary: string; targetUrl: string }) {
    return this.withClient(async (client) => {
      const result = await client.callTool({
        name: this.toolNames.createTemplate,
        arguments: input,
      });
      return result;
    });
  }

  async sendBatch(batch: UnifiedSendBatch): Promise<UnifiedSendResult> {
    return this.withClient(async (client) => {
      const result = await client.callTool({
        name: this.toolNames.sendBatch,
        arguments: {
          batchId: batch.batchId,
          templateId: batch.aimTemplateId ?? "AIM_DEFAULT",
          mobiles: batch.items.map((i) => i.mobile),
        },
      });
      const msgIdMap: Record<string, string> = {};
      batch.items.forEach((it, idx) => {
        msgIdMap[it.parentMsgId] = `MCP-${batch.batchId}-${idx}`;
      });
      return {
        accepted: !result.isError,
        batchRef: `MCP-${batch.batchId}`,
        msgIdMap,
      };
    });
  }

  async queryFunnelReport(batchRef: string) {
    return this.withClient(async (client) => {
      return client.callTool({
        name: this.toolNames.queryReport,
        arguments: { batchRef },
      });
    });
  }

  async healthCheck() {
    const start = Date.now();
    try {
      await this.withClient(async (client) => {
        await client.listTools();
      });
      return { healthy: true, rttMs: Date.now() - start, detail: "MCP_CONNECTED" };
    } catch (e) {
      return {
        healthy: false,
        rttMs: Date.now() - start,
        detail: e instanceof Error ? e.message : "MCP_UNREACHABLE",
      };
    }
  }
}
