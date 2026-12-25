import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  CmccDirectDriver,
  CtccCuccMaapDriver,
  MockFourNetDriver,
  MockSandboxRegistry,
  YuexinMcpDriver,
  ZhixunSmsDriver,
  Huiwang5gCspDriver,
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

describe("Mode 2：智讯三网文本短信兜底驱动（ZhixunSmsDriver）", () => {
  it("应严格按 MD5(appkey+appsecret+timestamp) 生成 32 位小写签名并支持分批与 uid 映射", async () => {
    const chunkSizes: number[] = [];
    const seenAuth: any[] = [];
    const driver = new ZhixunSmsDriver({
      endpoint: "http://116.62.175.109:9090",
      appkey: "testkey",
      appcode: "testcode",
      appsecret: "testsecret",
      extend: "001",
      fetchFn: (async (url: any, init: any) => {
        const body = JSON.parse(init.body);
        seenAuth.push({ url: String(url), appkey: body.appkey, appcode: body.appcode, sign: body.sign, timestamp: body.timestamp });
        chunkSizes.push(body.sms.length);
        return new Response(
          JSON.stringify({
            code: "00000",
            desc: "提交成功",
            result: body.sms.map((s: any, i: number) => ({
              status: "00000",
              phone: s.phone,
              desc: "提交成功",
              uid: `UID-${chunkSizes.length}-${i}`,
            })),
          }),
          { status: 200 }
        );
      }) as typeof fetch,
    });

    const fixedTs = "1520496753938";
    const expectedSign = crypto.createHash("md5").update("testkeytestsecret1520496753938", "utf8").digest("hex");
    expect(driver.computeSign(fixedTs)).toBe(expectedSign);
    expect(driver.computeSign(fixedTs)).toMatch(/^[0-9a-f]{32}$/);

    const items = Array.from({ length: 1250 }, (_, i) => ({
      parentMsgId: `PM-${i}`,
      mobile: `138571${String(i).padStart(5, "0")}`,
    }));
    const res = await driver.sendBatch({
      batchId: "ZX-1250",
      issueId: "I-ZX",
      chatbotUri: "sip:bot",
      format: "SMS_TEXT",
      smsFallbackText: "【浙江省公安厅新闻中心】测试短信",
      rcsTimeoutSeconds: 0,
      items,
    });

    expect(res.accepted).toBe(true);
    expect(chunkSizes).toEqual([1000, 250]);
    expect(Object.keys(res.msgIdMap).length).toBe(1250);
    expect(res.msgIdMap["PM-0"]).toBe("UID-1-0");
    expect(res.msgIdMap["PM-1000"]).toBe("UID-2-0");
    expect(seenAuth[0].url).toBe("http://116.62.175.109:9090/sms/distinct/v1");
    expect(seenAuth[0].sign).toBe(
      crypto.createHash("md5").update(`testkeytestsecret${seenAuth[0].timestamp}`, "utf8").digest("hex")
    );
  });

  it("应支持同内容群发 /sms/batch/v1 与余额查询 /sms/balance/v1", async () => {
    const driver = new ZhixunSmsDriver({
      appkey: "k1",
      appcode: "c1",
      appsecret: "s1",
      fetchFn: (async (url: any, init: any) => {
        const u = String(url);
        const body = JSON.parse(init.body);
        if (u.endsWith("/sms/batch/v1")) {
          expect(body.phone).toBe("13800000001,13800000002");
          return new Response(
            JSON.stringify({
              code: "00000",
              desc: "提交成功",
              uid: "BATCH-UID-1",
              result: [
                { status: "00000", phone: "13800000001", desc: "提交成功" },
                { status: "00000", phone: "13800000002", desc: "提交成功" },
              ],
            }),
            { status: 200 }
          );
        }
        if (u.endsWith("/sms/balance/v1")) {
          return new Response(
            JSON.stringify({ appkey: "k1", balance: "50", balance_time: "2026-12-25 10:00:00" }),
            { status: 200 }
          );
        }
        return new Response("{}", { status: 404 });
      }) as typeof fetch,
    });

    const batchRes = await driver.sendSameContentBatch({
      phones: ["13800000001", "13800000002"],
      msg: "【测试】你好",
    });
    expect(batchRes.accepted).toBe(true);
    expect(batchRes.uids).toEqual(["BATCH-UID-1"]);
    expect(batchRes.results.length).toBe(2);

    const bal = await driver.queryBalance();
    expect(bal.balance).toBe(50);
    expect(bal.balanceTime).toBe("2026-12-25 10:00:00");
    expect((await driver.healthCheck()).healthy).toBe(true);
  });

  it("应正确解析状态报告/上行退订及 F0050 无数据响应", async () => {
    let reportEmpty = false;
    let moEmpty = false;
    const driver = new ZhixunSmsDriver({
      appkey: "k1",
      appcode: "c1",
      appsecret: "s1",
      fetchFn: (async (url: any) => {
        const u = String(url);
        if (u.endsWith("/sms/report/v1")) {
          if (reportEmpty) {
            return new Response(JSON.stringify({ code: "F0050", desc: "无数据" }), { status: 200 });
          }
          return new Response(
            JSON.stringify([
              { appkey: "k1", desc: "DELIVRD", phone: "15200000006", report_time: "2026-12-25 01:01:46", status: "0", uid: "uid_ok" },
              { appkey: "k1", desc: "UNDELIV", phone: "15200000007", report_time: "2026-12-25 01:01:49", status: "2", uid: "uid_fail" },
            ]),
            { status: 200 }
          );
        }
        if (u.endsWith("/sms/mo/v1")) {
          if (moEmpty) {
            return new Response(JSON.stringify({ code: "F0050", desc: "无数据" }), { status: 200 });
          }
          return new Response(
            JSON.stringify([
              { appkey: "k1", deliver_time: "2026-12-25 01:35:41", extend: "123", msg: "TD", phone: "13900000200" },
              { appkey: "k1", deliver_time: "2026-12-25 01:36:00", extend: "", msg: "收到谢谢", phone: "13900000201" },
            ]),
            { status: 200 }
          );
        }
        return new Response("{}", { status: 404 });
      }) as typeof fetch,
    });

    const reports = await driver.pullReports(200);
    expect(reports.length).toBe(2);
    expect(reports[0].sendStatus).toBe("DELIVRD");
    expect(reports[0].stdErrCode).toBe("DELIVRD");
    expect(reports[0].deliveredFormat).toBe("SMS_TEXT");
    expect(reports[0].upstreamMsgId).toBe("uid_ok");
    expect(reports[1].sendStatus).toBe("FAILED");
    expect(reports[1].rawErrCode).toBe("UNDELIV");

    reportEmpty = true;
    expect(await driver.pullReports(200)).toEqual([]);

    const mos = await driver.pullMo(200);
    expect(mos.length).toBe(2);
    expect(mos[0].isUnsubscribe).toBe(true);
    expect(mos[1].isUnsubscribe).toBe(false);

    moEmpty = true;
    expect(await driver.pullMo(200)).toEqual([]);
  });

  it("应对 F0014 IP 白名单与 F0025 签名未报备抛出清晰错误", async () => {
    const mk = (code: string, desc: string) =>
      new ZhixunSmsDriver({
        appkey: "k1",
        appcode: "c1",
        appsecret: "s1",
        fetchFn: (async () => new Response(JSON.stringify({ code, desc, result: [] }), { status: 200 })) as typeof fetch,
      });

    await expect(
      mk("F0014", "请求ip不在白名单内").sendBatch({
        batchId: "B-IP",
        issueId: "I-1",
        chatbotUri: "sip:bot",
        format: "SMS_TEXT",
        smsFallbackText: "测试",
        rcsTimeoutSeconds: 0,
        items: [{ parentMsgId: "P1", mobile: "13800000001" }],
      })
    ).rejects.toThrow(/F0014.*白名单/);

    await expect(
      mk("F0025", "内容签名未报备/无签名").sendSameContentBatch({
        phones: ["13800000001"],
        msg: "无签名测试",
      })
    ).rejects.toThrow(/F0025.*签名/);
  });
});

describe("Route A：汇网 5G 消息 CSP HTTP API 统一三网驱动（Huiwang5gCspDriver）", () => {
  it("应严格按 MD5(userName+timestamp+MD5(password)) 双层签名并支持模板创建与审核查询", async () => {
    const calls: Array<{ url: string; body: any }> = [];
    const driver = new Huiwang5gCspDriver({
      gatewayUrl: "http://121.37.9.66:8001/sms",
      userName: "942553",
      password: "SecretPassword",
      signName: "【浙江省公安厅新闻中心】",
      fetchFn: (async (url: any, init: any) => {
        const u = String(url);
        const body = JSON.parse(init.body);
        calls.push({ url: u, body });
        if (u.endsWith("/api/csp/createTemplate")) {
          return new Response(JSON.stringify({ code: 0, message: "ok", templateId: 88001 }), { status: 200 });
        }
        if (u.endsWith("/api/csp/getTemplateStatus")) {
          return new Response(
            JSON.stringify({ code: 0, message: "审核通过", status: "1", callData: "issue_1" }),
            { status: 200 }
          );
        }
        return new Response("{}", { status: 404 });
      }) as typeof fetch,
    });

    const ts = 1735100000000;
    const pwdMd5 = crypto.createHash("md5").update("SecretPassword", "utf8").digest("hex");
    const expectedSign = crypto.createHash("md5").update(`942553${ts}${pwdMd5}`, "utf8").digest("hex");
    expect(driver.computeSign(ts)).toBe(expectedSign);
    expect(driver.computeSign(ts)).toMatch(/^[0-9a-f]{32}$/);

    const created = await driver.createTemplate({
      name: "2027-001",
      body: [{ title: "平安时报", text: "反诈预警", mediaType: "image/png", fileUrl: "https://example.com/a.png" }],
      toSms: "【浙江省公安厅新闻中心】反诈预警",
      callData: "issue_1",
    });
    expect(created.templateId).toBe(88001);
    expect(calls[0].url).toBe("http://121.37.9.66:8001/sms/api/csp/createTemplate");
    expect(calls[0].body.signName).toBe("【浙江省公安厅新闻中心】");

    const status = await driver.getTemplateStatus(88001);
    expect(status.status).toBe("1");
    expect(status.callData).toBe("issue_1");
  });

  it("sendPlainText 应按 <=10000 切片，sendBatch 应支持模板群发并映射 msgId:mobile", async () => {
    const plainChunkSizes: number[] = [];
    let massFallcode: number | undefined;
    let seq = 100;
    const driver = new Huiwang5gCspDriver({
      gatewayUrl: "http://121.37.9.66:8001/sms",
      userName: "u1",
      password: "p1",
      fetchFn: (async (url: any, init: any) => {
        const u = String(url);
        const body = JSON.parse(init.body);
        if (u.endsWith("/api/csp/sendPlainText")) {
          plainChunkSizes.push(body.phoneList.length);
          seq++;
          return new Response(JSON.stringify({ code: 0, message: "ok", msgId: seq }), { status: 200 });
        }
        if (u.endsWith("/api/csp/sendMessageMass")) {
          massFallcode = body.fallcode;
          return new Response(JSON.stringify({ code: 0, message: "ok", msgId: 90001 }), { status: 200 });
        }
        return new Response("{}", { status: 404 });
      }) as typeof fetch,
    });

    const phones = Array.from({ length: 12500 }, (_, i) => `13857${String(i).padStart(6, "0")}`);
    const plainRes = await driver.sendPlainText({ content: "【测试】内容", phoneList: phones });
    expect(plainRes.accepted).toBe(true);
    expect(plainChunkSizes).toEqual([10000, 2500]);
    expect(plainRes.msgIds.length).toBe(2);

    const batchRes = await driver.sendBatch({
      batchId: "HW-B1",
      issueId: "I-1",
      chatbotUri: "sip:bot",
      format: "RCS_5G",
      cardPayload: { huiwangTemplateId: 88001 },
      smsFallbackText: "【测试】兜底",
      rcsTimeoutSeconds: 60,
      items: [
        { parentMsgId: "PM-1", mobile: "13857100001" },
        { parentMsgId: "PM-2", mobile: "13857100002" },
      ],
    });
    expect(massFallcode).toBe(1);
    expect(batchRes.msgIdMap["PM-1"]).toBe("90001:13857100001");
    expect(batchRes.msgIdMap["PM-2"]).toBe("90001:13857100002");
  });

  it("应支持余额查询、回执 toSmsType 0/1/2 与 UT:0027 异常号映射及上行解析", async () => {
    const driver = new Huiwang5gCspDriver({
      gatewayUrl: "http://121.37.9.66:8001/sms",
      userName: "u1",
      password: "p1",
      fetchFn: (async (url: any) => {
        const u = String(url);
        if (u.endsWith("/api/csp/getBalance")) {
          return new Response(JSON.stringify({ code: 0, message: "ok", balance: 12345 }), { status: 200 });
        }
        if (u.endsWith("/api/csp/getReport")) {
          return new Response(
            JSON.stringify({
              code: 0,
              message: "ok",
              data: [
                { msgId: 101, phone: "13800000001", status: "DELIVRD", receiveTime: "2026-12-25 10:00:00", toSmsType: 0 },
                { msgId: 102, phone: "13800000002", status: "DELIVRD", receiveTime: "2026-12-25 10:00:01", toSmsType: 1 },
                { msgId: 103, phone: "13800000003", status: "DELIVRD", receiveTime: "2026-12-25 10:00:02", toSmsType: 2 },
                { msgId: 104, phone: "13800000004", status: "UT:0027", receiveTime: "2026-12-25 10:00:03", toSmsType: 0 },
              ],
            }),
            { status: 200 }
          );
        }
        if (u.endsWith("/api/csp/getUpstream")) {
          return new Response(
            JSON.stringify({
              code: 0,
              message: "ok",
              data: [
                { content: "TD", phone: "13800000005", receiveTime: "2026-12-25 10:01:00", destId: "1068001" },
                { content: "1", phone: "13800000006", receiveTime: "2026-12-25 10:01:05", destId: "1068001" },
              ],
            }),
            { status: 200 }
          );
        }
        return new Response("{}", { status: 404 });
      }) as typeof fetch,
    });

    const hc = await driver.healthCheck();
    expect(hc.healthy).toBe(true);
    expect(hc.detail).toBe("BALANCE_12345");

    const reports = await driver.pullReports(2000);
    expect(reports[0].deliveredFormat).toBe("RCS_5G");
    expect(reports[0].upstreamMsgId).toBe("101:13800000001");
    expect(reports[1].deliveredFormat).toBe("SMS_TEXT");
    expect(reports[2].deliveredFormat).toBe("VMS_VIDEO");
    expect(reports[3].stdErrCode).toBe("EX_ABNORMAL");
    expect(reports[3].sendStatus).toBe("FAILED");

    const up = await driver.pullUpstream(2000);
    expect(up[0].isUnsubscribe).toBe(true);
    expect(up[1].isUnsubscribe).toBe(false);
    expect(up[1].content).toBe("1");
  });

  it("应对错误码 2 / 10 / 16 / 25 抛出带中文说明的错误", async () => {
    const mk = (code: number, message = "") =>
      new Huiwang5gCspDriver({
        gatewayUrl: "http://121.37.9.66:8001/sms",
        userName: "u1",
        password: "p1",
        fetchFn: (async () => new Response(JSON.stringify({ code, message }), { status: 200 })) as typeof fetch,
      });

    await expect(mk(2).queryBalance()).rejects.toThrow(/\[2\].*鉴权错误/);
    await expect(mk(10).queryBalance()).rejects.toThrow(/\[10\].*IP/);
    await expect(mk(16).queryBalance()).rejects.toThrow(/\[16\].*时间戳/);
    await expect(mk(25).sendPlainText({ content: "无签名", phoneList: ["13800000001"] })).rejects.toThrow(/\[25\].*【】/);
  });
});
