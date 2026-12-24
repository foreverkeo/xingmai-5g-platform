import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  CmccDirectDriver,
  CtccCuccMaapDriver,
  MockFourNetDriver,
  MockSandboxRegistry,
  YuexinMcpDriver,
} from "./index.js";

describe("Mode 1：中国移动 V2.1.21 直连驱动与电联 MaaP 驱动", () => {
  it("应严格按 Basic BASE64(cspid:SHA256(cspToken+Date)) 生成鉴权头", () => {
    const driver = new CmccDirectDriver({ cspId: "XM_CSP_01", cspToken: "SECRET_TOKEN" });
    const fixedDate = "Thu, 24 Dec 2026 12:00:00 GMT";
    const headers = driver.buildAuthHeaders(fixedDate);
    const expectedSha = crypto
      .createHash("sha256")
      .update(`SECRET_TOKEN${fixedDate}`)
      .digest("hex");
    const expectedB64 = Buffer.from(`XM_CSP_01:${expectedSha}`).toString("base64");
    expect(headers.Date).toBe(fixedDate);
    expect(headers.Authorization).toBe(`Basic ${expectedB64}`);
  });

  it("群发应自动按单批 <=100 号码切片并正确解析状态报告", async () => {
    const calls: number[] = [];
    const driver = new CmccDirectDriver({
      cspId: "XM_CSP_01",
      cspToken: "TOK",
      fetchFn: (async (_url: any, init: any) => {
        const body = JSON.parse(init.body);
        calls.push(body.destinationAddress.length);
        return new Response(JSON.stringify({ messageId: "CMCC-BATCH-99" }), { status: 200 });
      }) as typeof fetch,
    });

    const items = Array.from({ length: 245 }, (_, i) => ({
      parentMsgId: `PM-${i}`,
      mobile: `1385710${String(i).padStart(4, "0")}`,
    }));
    const res = await driver.sendBatch({
      batchId: "B245",
      issueId: "I1",
      chatbotUri: "sip:106805719999@botplatform.rcs.chinamobile.com",
      format: "RCS_5G",
      smsFallbackText: "兜底测试短信",
      rcsTimeoutSeconds: 60,
      items,
    });
    expect(res.accepted).toBe(true);
    expect(calls).toEqual([100, 100, 45]);
    expect(Object.keys(res.msgIdMap).length).toBe(245);

    const parsed = driver.parseReceipt({
      messageId: "CMCC-BATCH-99",
      deliveryInfoList: [
        { address: "tel:+8613857100001", errorCode: "DeliveredToTerminal", vendor: "HUAWEI" },
        { address: "tel:+8613857100002", errorCode: "SVC1002" },
        { address: "tel:+8613857100003", errorCode: "MB:0066" },
      ],
    });
    expect(parsed[0].stdErrCode).toBe("DELIVRD");
    expect(parsed[1].stdErrCode).toBe("FB_TERM");
    expect(parsed[2].stdErrCode).toBe("EX_ABNORMAL");
  });

  it("电信/联通 MaaP 应缓存 accessToken", async () => {
    let tokenHits = 0;
    const driver = new CtccCuccMaapDriver("CTCC", {
      endpoint: "https://maap.mock.cn",
      appId: "app1",
      appKey: "key1",
      fetchFn: (async (url: any) => {
        if (String(url).includes("/oauth/token")) {
          tokenHits++;
          return new Response(JSON.stringify({ accessToken: "TOK_1", expiresIn: 7200 }), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch,
    });
    await driver.getAccessToken();
    await driver.getAccessToken();
    expect(tokenHits).toBe(1);
  });
});

describe("Mode 3 与高仿真四网 Mock 40,000 条并发压测", () => {
  it("Mock 驱动应完成 40,000 条四网模拟并满足 >=98% 成功率与故障注入", async () => {
    const registry = new MockSandboxRegistry();
    const carriers = ["CMCC", "CTCC", "CUCC", "CBN"] as const;
    let totalValid = 0;
    let totalDelivered = 0;
    const start = Date.now();

    for (const c of carriers) {
      const driver = new MockFourNetDriver(c, registry);
      const count = 10000;
      const items = Array.from({ length: count }, (_, i) => ({
        parentMsgId: `${c}-${i}`,
        mobile: `13857${String(i).padStart(6, "0")}`,
      }));
      const rcsRes = await driver.sendBatch({
        batchId: `STRESS-${c}`,
        issueId: "I-STRESS",
        chatbotUri: "sip:bot",
        format: "RCS_5G",
        rcsTimeoutSeconds: 60,
        items,
      });
      const fallbackItems: typeof items = [];
      for (const rc of rcsRes.simulatedReceipts ?? []) {
        if (rc.stdErrCode === "EX_ABNORMAL") continue;
        totalValid++;
        if (rc.stdErrCode === "DELIVRD") {
          totalDelivered++;
        } else {
          fallbackItems.push({ parentMsgId: rc.parentMsgId!, mobile: rc.mobile! });
        }
      }
      if (fallbackItems.length > 0) {
        const smsRes = await driver.sendBatch({
          batchId: `STRESS-SMS-${c}`,
          issueId: "I-STRESS",
          chatbotUri: "sip:bot",
          format: "SMS_TEXT",
          rcsTimeoutSeconds: 0,
          items: fallbackItems,
        });
        for (const rc of smsRes.simulatedReceipts ?? []) {
          if (rc.stdErrCode === "DELIVRD") totalDelivered++;
        }
      }
    }

    const elapsedMs = Date.now() - start;
    const successRate = totalDelivered / totalValid;
    expect(totalValid).toBeGreaterThan(39000);
    expect(successRate).toBeGreaterThanOrEqual(0.98);
    expect(elapsedMs).toBeLessThan(10000);

    // 故障注入校验
    registry.update("CMCC", { injectFault: true });
    const cmcc = new MockFourNetDriver("CMCC", registry);
    const faultRes = await cmcc.sendBatch({
      batchId: "FAULT-1",
      issueId: "I-F",
      chatbotUri: "sip:bot",
      format: "RCS_5G",
      rcsTimeoutSeconds: 60,
      items: [{ parentMsgId: "PM-F", mobile: "13857100001" }],
    });
    expect(faultRes.simulatedReceipts?.[0].stdErrCode).toBe("RT_RETRY");
    expect((await cmcc.healthCheck()).healthy).toBe(false);
  });

  it("YuexinMcpDriver 应正确初始化并暴露标准属性", () => {
    const mcp = new YuexinMcpDriver({ mcpUrl: "https://ccms.zclick.cn:57263/mcp" });
    expect(mcp.mode).toBe("MCP_CLIENT");
    expect(mcp.supportedFormats).toEqual(["AIM_YUEXIN"]);
  });
});
