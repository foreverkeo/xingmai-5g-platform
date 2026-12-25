import supertest from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma, protectMobile } from "@xingmai/database";
import { DEMO_APP_KEY, DEMO_APP_SECRET, buildApiApp, computeHmacSignature } from "./index.js";

describe("Phase 4：Fastify 5 API、HMAC 防重放、RBAC 隔离、三审三校与融合报表", () => {
  let closeApp: () => Promise<void>;
  let agent: ReturnType<typeof supertest>;
  let editorToken = "";
  let reviewerToken = "";
  let approverToken = "";
  let opsToken = "";
  let createdIssueId = "";
  const createdGroupIds: string[] = [];
  const createdParentIds: string[] = [];
  const createdTdMobile = "13857199876";
  const createdHwTdMobile = "13957199888";

  beforeAll(async () => {
    const built = await buildApiApp();
    closeApp = built.close;
    agent = supertest(built.app.server);

    const login = async (username: string) => {
      const res = await agent
        .post("/api/internal/auth/login")
        .send({ username, password: "Xingmai@2027", totpCode: "202700" });
      expect(res.status).toBe(200);
      return res.body.token as string;
    };

    editorToken = await login("editor_zhang");
    reviewerToken = await login("reviewer_chen");
    approverToken = await login("approver_wang");
    opsToken = await login("ops_li");
  });

  afterAll(async () => {
    if (createdIssueId) {
      await prisma.issueApproval.deleteMany({ where: { issueId: createdIssueId } });
      await prisma.newsIssue.deleteMany({ where: { id: createdIssueId } });
    }
    if (createdGroupIds.length > 0) {
      await prisma.recipientMember.deleteMany({ where: { groupId: { in: createdGroupIds } } });
      await prisma.recipientGroup.deleteMany({ where: { id: { in: createdGroupIds } } });
    }
    if (createdParentIds.length > 0) {
      await prisma.msgChildAttempt.deleteMany({ where: { parentMsgId: { in: createdParentIds } } });
      await prisma.msgParentTask.deleteMany({ where: { parentMsgId: { in: createdParentIds } } });
    }
    await prisma.blacklist.deleteMany({
      where: {
        tenantId: "tenant_zj_gat_2027",
        mobileHash: { in: [protectMobile(createdTdMobile).mobileHash, protectMobile(createdHwTdMobile).mobileHash] },
        scope: "TENANT",
      },
    });
    await prisma.channelConfig.deleteMany({ where: { id: { in: ["ch_zhixun_sms_fallback", "ch_huiwang_5g_csp"] } } });
    await closeApp();
    await prisma.$disconnect();
  });

  it("Swagger UI /docs/json 应暴露完整 OpenAPI 3.0 契约", async () => {
    const res = await agent.get("/docs/json");
    expect(res.status).toBe(200);
    expect(res.body.openapi).toBe("3.0.3");
    expect(res.body.paths["/api/v1/auth/token"]).toBeTruthy();
    expect(res.body.paths["/api/v1/5gmsg/send"]).toBeTruthy();
    expect(res.body.paths["/api/v1/stats/query"]).toBeTruthy();
  });

  it("北向 /api/v1/* 应校验 HMAC-SHA256 签名并拦截 Nonce 重放与篡改签名", async () => {
    const path = "/api/v1/stats/query";
    const ts = String(Math.floor(Date.now() / 1000));
    const nonce = `n_${Date.now()}`;
    const sig = computeHmacSignature({
      secret: DEMO_APP_SECRET,
      method: "GET",
      path,
      timestamp: ts,
      nonce,
      rawBody: "",
    });

    // 正常验签通过
    const okRes = await agent
      .get(path)
      .set("X-App-Key", DEMO_APP_KEY)
      .set("X-Timestamp", ts)
      .set("X-Nonce", nonce)
      .set("X-Signature", sig);
    expect(okRes.status).toBe(200);
    expect(okRes.body.adjustedSuccessRate).toBeGreaterThanOrEqual(0.98);

    // 相同 Nonce 重放 -> 401
    const replayRes = await agent
      .get(path)
      .set("X-App-Key", DEMO_APP_KEY)
      .set("X-Timestamp", ts)
      .set("X-Nonce", nonce)
      .set("X-Signature", sig);
    expect(replayRes.status).toBe(401);
    expect(replayRes.body.error).toBe("NONCE_REPLAY");

    // 篡改签名 -> 401
    const badSig = await agent
      .get(path)
      .set("X-App-Key", DEMO_APP_KEY)
      .set("X-Timestamp", ts)
      .set("X-Nonce", `${nonce}_new`)
      .set("X-Signature", "deadbeef");
    expect(badSig.status).toBe(401);
    expect(badSig.body.error).toBe("INVALID_SIGNATURE");
  });

  it("护栏 7：GOV_EDITOR 访问 /api/internal/ops/monitor 必须返回 403", async () => {
    const denied = await agent
      .get("/api/internal/ops/monitor")
      .set("Authorization", `Bearer ${editorToken}`);
    expect(denied.status).toBe(403);

    const allowed = await agent
      .get("/api/internal/ops/monitor")
      .set("Authorization", `Bearer ${opsToken}`);
    expect(allowed.status).toBe(200);
    expect(allowed.body.metrics.length).toBe(4);
  });

  it("完整闭环：克隆 -> 未测试禁止提交 -> 测试核验 -> 互斥复审 -> 口令终审 -> 冷静期一键熔断", async () => {
    const cloneRes = await agent
      .post("/api/internal/gov/issues/clone")
      .set("Authorization", `Bearer ${editorToken}`);
    expect(cloneRes.status).toBe(200);
    createdIssueId = cloneRes.body.id;
    const issueNo = cloneRes.body.issueNo as string;
    const targetCount = cloneRes.body.targetCount as number;

    // 模拟编辑修改本期标题，避免命中上一轮测试的 24h SHA-256 防重锁
    await agent
      .put(`/api/internal/gov/issues/${createdIssueId}`)
      .set("Authorization", `Bearer ${editorToken}`)
      .send({ title: `平安时报 联调期次 ${issueNo} (${Date.now()})` });

    // 护栏 1：未测试核验提交审批 -> 400
    const blockedSubmit = await agent
      .post(`/api/internal/gov/issues/${createdIssueId}/submit`)
      .set("Authorization", `Bearer ${editorToken}`);
    expect(blockedSubmit.status).toBe(400);
    expect(blockedSubmit.body.error).toBe("TEST_VERIFICATION_REQUIRED");

    // 发送测试白名单解锁
    const testSend = await agent
      .post(`/api/internal/gov/issues/${createdIssueId}/test-send`)
      .set("Authorization", `Bearer ${editorToken}`);
    expect(testSend.status).toBe(200);

    // 提交复审
    const submitRes = await agent
      .post(`/api/internal/gov/issues/${createdIssueId}/submit`)
      .set("Authorization", `Bearer ${editorToken}`);
    expect(submitRes.status).toBe(200);
    expect(submitRes.body.status).toBe("PENDING_REVIEW");

    // 护栏 3：编辑本人复审 -> 403
    const selfReview = await agent
      .post(`/api/internal/gov/issues/${createdIssueId}/review`)
      .set("Authorization", `Bearer ${editorToken}`)
      .send({ decision: "APPROVED" });
    expect(selfReview.status).toBe(403);

    // 陈处长复审通过
    const okReview = await agent
      .post(`/api/internal/gov/issues/${createdIssueId}/review`)
      .set("Authorization", `Bearer ${reviewerToken}`)
      .send({ decision: "APPROVED" });
    expect(okReview.status).toBe(200);
    expect(okReview.body.status).toBe("PENDING_APPROVAL");

    // 护栏 3：复审人终审 -> 403
    const conflictApprove = await agent
      .post(`/api/internal/gov/issues/${createdIssueId}/approve`)
      .set("Authorization", `Bearer ${reviewerToken}`)
      .send({ decision: "APPROVED", confirmToken: `确认签发${issueNo}`, expectedTargetCount: targetCount });
    expect(conflictApprove.status).toBe(403);

    // 护栏 2：口令错误 -> 400
    const badTokenApprove = await agent
      .post(`/api/internal/gov/issues/${createdIssueId}/approve`)
      .set("Authorization", `Bearer ${approverToken}`)
      .send({ decision: "APPROVED", confirmToken: "wrong", expectedTargetCount: targetCount });
    expect(badTokenApprove.status).toBe(400);

    // 王主任正确口令终审 -> COOLING_DOWN
    const okApprove = await agent
      .post(`/api/internal/gov/issues/${createdIssueId}/approve`)
      .set("Authorization", `Bearer ${approverToken}`)
      .send({
        decision: "APPROVED",
        confirmToken: `确认签发${issueNo}`,
        expectedTargetCount: targetCount,
        coolingSeconds: 180,
      });
    expect(okApprove.status).toBe(200);
    expect(okApprove.body.issue.status).toBe("COOLING_DOWN");

    // 护栏 4：冷静期内一键熔断撤回 -> REVOKED
    const revokeRes = await agent
      .post(`/api/internal/gov/issues/${createdIssueId}/revoke`)
      .set("Authorization", `Bearer ${approverToken}`);
    expect(revokeRes.status).toBe(200);
    expect(revokeRes.body.revoked).toBe(true);
  });

  it("融合报表公式与 3 秒单号溯源抽屉校验", async () => {
    const overview = await agent
      .get("/api/internal/gov/reports/overview")
      .set("Authorization", `Bearer ${editorToken}`);
    expect(overview.status).toBe(200);
    const kpi = overview.body.kpi;
    expect(kpi.adjustedSuccessRate).toBeCloseTo(kpi.delivered / Math.max(1, kpi.total - kpi.excluded), 3);
    expect(overview.body.vendorFunnel.length).toBeGreaterThanOrEqual(4);

    const trace = await agent
      .get("/api/internal/gov/reports/trace?q=PM-2027001-00585")
      .set("Authorization", `Bearer ${editorToken}`);
    expect(trace.status).toBe(200);
    expect(trace.body.found).toBe(true);
    expect(trace.body.record.attempts.length).toBeGreaterThanOrEqual(1);
  });

  it("封面图上传应写入 S3/SeaweedFS 并可通过代理地址读取 PNG", async () => {
    const pngBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const pngBuffer = Buffer.from(pngBase64, "base64");

    const upRes = await agent
      .post("/api/internal/gov/media/upload")
      .set("Authorization", `Bearer ${editorToken}`)
      .attach("file", pngBuffer, { filename: "test-cover.png", contentType: "image/png" });

    expect(upRes.status).toBe(200);
    expect(upRes.body.mediaUrl).toMatch(/^\/api\/internal\/assets\//);
    expect(upRes.body.contentType).toBe("image/png");

    const assetRes = await agent.get(upRes.body.mediaUrl);
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers["content-type"]).toContain("image/png");
  });

  it("发送组模板下载、JSON 粘贴与 CSV 上传导入及脱敏明细校验", async () => {
    const tplRes = await agent
      .get("/api/internal/gov/recipient-groups/template")
      .set("Authorization", `Bearer ${editorToken}`);
    expect(tplRes.status).toBe(200);
    expect(tplRes.text).toContain("mobile,remark");

    // 1. JSON 粘贴导入（含重复、备注与非法行）
    const jsonRes = await agent
      .post("/api/internal/gov/recipient-groups/import")
      .set("Authorization", `Bearer ${editorToken}`)
      .send({
        name: `测试粘贴组-${Date.now()}`,
        rawText: "13857111001\n18957111002\n13857111001\ninvalid_num\n19257111003",
      });
    expect(jsonRes.status).toBe(200);
    const gid = jsonRes.body.group.id as string;
    createdGroupIds.push(gid);
    expect(jsonRes.body.group.totalCnt).toBe(3);
    expect(jsonRes.body.summary.validAdded).toBe(3);
    expect(jsonRes.body.summary.duplicatesSkipped).toBe(1);
    expect(jsonRes.body.summary.invalidCount).toBe(1);
    expect(jsonRes.body.summary.carrierBreakdown.CMCC).toBe(1);
    expect(jsonRes.body.summary.carrierBreakdown.CTCC).toBe(1);
    expect(jsonRes.body.summary.carrierBreakdown.CBN).toBe(1);

    // 2. Multipart CSV 上传追加（含表头、备注列、重复号与联通号）
    const csvBuf = Buffer.from(
      "\uFEFFmobile,remark\n13857111001,重复移动\n18657111004,联通新号\nbadphone,备注\n",
      "utf8"
    );
    const csvRes = await agent
      .post("/api/internal/gov/recipient-groups/import")
      .set("Authorization", `Bearer ${editorToken}`)
      .field("groupId", gid)
      .attach("file", csvBuf, { filename: "audience.csv", contentType: "text/csv" });
    expect(csvRes.status).toBe(200);
    expect(csvRes.body.group.totalCnt).toBe(4);
    expect(csvRes.body.summary.validAdded).toBe(1);
    expect(csvRes.body.summary.duplicatesSkipped).toBe(1);
    expect(csvRes.body.summary.invalidCount).toBe(1);

    // 3. 明细接口仅返回脱敏手机号
    const memRes = await agent
      .get(`/api/internal/gov/recipient-groups/${gid}/members`)
      .set("Authorization", `Bearer ${editorToken}`);
    expect(memRes.status).toBe(200);
    expect(memRes.body.total).toBe(4);
    expect(memRes.body.members.every((m: any) => m.mobileMask.includes("****"))).toBe(true);
    expect(memRes.body.members.every((m: any) => m.mobileEnc === undefined)).toBe(true);
  });

  it("智讯回调 /api/callbacks/zhixun/report 与 /mo 应更新母子单并自动拉黑 TD 号码", async () => {
    const parentMsgId = `PM-ZX-CB-${Date.now()}`;
    const uid = `zxuid${Date.now()}`;
    const p = protectMobile("13857199875");
    createdParentIds.push(parentMsgId);

    await prisma.msgParentTask.create({
      data: {
        parentMsgId,
        tenantId: "tenant_zj_gat_2027",
        issueId: "issue_2027_001",
        batchId: "B-ZX-CB",
        mobileHash: p.mobileHash,
        mobileEnc: p.mobileEnc,
        mobileMask: p.mobileMask,
        carrier: "CMCC",
        fallbackMode: "MODE_A",
        finalStatus: "PENDING",
        billCount: 0,
      },
    });
    await prisma.msgChildAttempt.create({
      data: {
        parentMsgId,
        attemptNo: 1,
        channelFormat: "SMS_TEXT",
        driverMode: "AGGREGATOR_API",
        channelConfigId: "ch_zhixun_sms_fallback",
        upstreamMsgId: uid,
        sendStatus: "ACCEPTED",
      },
    });

    const reportRes = await agent
      .post("/api/callbacks/zhixun/report")
      .send([
        {
          appkey: "testkey",
          desc: "DELIVRD",
          phone: "13857199875",
          report_time: "2026-12-25 10:00:00",
          status: "0",
          uid,
        },
      ]);
    expect(reportRes.status).toBe(200);
    expect(reportRes.body).toEqual({ code: "00000" });

    const parent = await prisma.msgParentTask.findUniqueOrThrow({ where: { parentMsgId } });
    expect(parent.finalStatus).toBe("DELIVRD");
    expect(parent.finalChannel).toBe("SMS_TEXT");
    expect(parent.billCount).toBe(1);

    const moRes = await agent
      .post("/api/callbacks/zhixun/mo")
      .send([
        {
          appkey: "testkey",
          deliver_time: "2026-12-25 10:05:00",
          extend: "001",
          msg: "TD",
          phone: createdTdMobile,
        },
      ]);
    expect(moRes.status).toBe(200);
    expect(moRes.body).toEqual({ code: "00000" });

    const bl = await prisma.blacklist.findFirst({
      where: {
        tenantId: "tenant_zj_gat_2027",
        mobileHash: protectMobile(createdTdMobile).mobileHash,
        scope: "TENANT",
      },
    });
    expect(bl?.source).toBe("USER_TD");
  });

  it("运维端智讯通道加密配置接口应保存密文且 GET 永不回显 appsecret", async () => {
    const putRes = await agent
      .put("/api/internal/ops/zhixun/config")
      .set("Authorization", `Bearer ${opsToken}`)
      .send({
        endpointUrl: "http://116.62.175.109:9090",
        appkey: "zx_demo_appkey_123",
        appcode: "zx_code_01",
        appsecret: "super_secret_never_return",
        extend: "001",
        enabled: true,
      });
    expect(putRes.status).toBe(200);
    expect(putRes.body.configured).toBe(true);
    expect(putRes.body.enabled).toBe(true);
    expect(putRes.body.appsecret).toBeUndefined();
    expect(JSON.stringify(putRes.body)).not.toContain("super_secret_never_return");

    const getRes = await agent
      .get("/api/internal/ops/zhixun/status")
      .set("Authorization", `Bearer ${opsToken}`);
    expect(getRes.status).toBe(200);
    expect(getRes.body.configured).toBe(true);
    expect(getRes.body.source).toBe("db");
    expect(getRes.body.appkeyMasked).toContain("****");
    expect(JSON.stringify(getRes.body)).not.toContain("super_secret_never_return");

    const dbRow = await prisma.channelConfig.findUniqueOrThrow({ where: { id: "ch_zhixun_sms_fallback" } });
    expect(dbRow.credEnc).toBeTruthy();
    expect(dbRow.credEnc).not.toContain("super_secret_never_return");
  });

  it("路线 A：汇网 5G 加密配置接口保存密文、不回显密码并返回 3 个回调地址", async () => {
    const putRes = await agent
      .put("/api/internal/ops/huiwang5g/config")
      .set("Authorization", `Bearer ${opsToken}`)
      .send({
        gatewayUrl: "http://121.37.9.66:8001/sms",
        userName: "942553",
        password: "hw_secret_never_expose",
        signName: "【浙江省公安厅新闻中心】",
        extcode: "08",
        autoRenew: true,
        enabled: true,
      });
    expect(putRes.status).toBe(200);
    expect(putRes.body.configured).toBe(true);
    expect(putRes.body.enabled).toBe(true);
    expect(putRes.body.autoRenew).toBe(true);
    expect(putRes.body.callbackTemplateUrl).toContain("/api/callbacks/huiwang5g/template");
    expect(putRes.body.callbackReportUrl).toContain("/api/callbacks/huiwang5g/report");
    expect(putRes.body.callbackUpstreamUrl).toContain("/api/callbacks/huiwang5g/upstream");
    expect(JSON.stringify(putRes.body)).not.toContain("hw_secret_never_expose");

    const getRes = await agent
      .get("/api/internal/ops/huiwang5g/status")
      .set("Authorization", `Bearer ${opsToken}`);
    expect(getRes.status).toBe(200);
    expect(getRes.body.source).toBe("db");
    expect(getRes.body.userNameMasked).toContain("****");
    expect(JSON.stringify(getRes.body)).not.toContain("hw_secret_never_expose");

    const dbRow = await prisma.channelConfig.findUniqueOrThrow({ where: { id: "ch_huiwang_5g_csp" } });
    expect(dbRow.credEnc).toBeTruthy();
    expect(dbRow.credEnc).not.toContain("hw_secret_never_expose");
  });

  it("路线 A：汇网 5G 模板审核推送 / 回执推送 / 上行 MO 推送回调闭环", async () => {
    expect(createdIssueId).toBeTruthy();
    const tplPush = await agent
      .post("/api/callbacks/huiwang5g/template")
      .send({
        templateId: 88099,
        status: "1",
        message: "审核通过",
        callData: createdIssueId,
      });
    expect(tplPush.status).toBe(200);
    expect(tplPush.body).toEqual({ code: 0, message: "ok" });

    const issue = await prisma.newsIssue.findUniqueOrThrow({ where: { id: createdIssueId } });
    const payload = issue.cardPayloadJson as Record<string, any>;
    expect(payload.huiwangTemplateId).toBe(88099);
    expect(payload.huiwangTemplateStatus).toBe("APPROVED");

    const parentMsgId = `PM-HW-CB-${Date.now()}`;
    const msgId = `9900${Date.now().toString().slice(-5)}`;
    const mobile = "13857199881";
    const p = protectMobile(mobile);
    createdParentIds.push(parentMsgId);

    await prisma.msgParentTask.create({
      data: {
        parentMsgId,
        tenantId: "tenant_zj_gat_2027",
        issueId: createdIssueId,
        batchId: "B-HW-CB",
        mobileHash: p.mobileHash,
        mobileEnc: p.mobileEnc,
        mobileMask: p.mobileMask,
        carrier: "CMCC",
        fallbackMode: "MODE_A",
        finalStatus: "PENDING",
        billCount: 0,
      },
    });
    await prisma.msgChildAttempt.create({
      data: {
        parentMsgId,
        attemptNo: 1,
        channelFormat: "RCS_5G",
        driverMode: "AGGREGATOR_API",
        channelConfigId: "ch_huiwang_5g_csp",
        upstreamMsgId: `${msgId}:${mobile}`,
        sendStatus: "ACCEPTED",
      },
    });

    const reportRes = await agent
      .post("/api/callbacks/huiwang5g/report")
      .send([
        {
          msgId: Number(msgId),
          phone: mobile,
          status: "DELIVRD",
          receiveTime: "2026-12-25 11:00:00",
          toSmsType: 1,
        },
      ]);
    expect(reportRes.status).toBe(200);
    expect(reportRes.body).toEqual({ code: 0, message: "ok" });

    const parent = await prisma.msgParentTask.findUniqueOrThrow({ where: { parentMsgId } });
    expect(parent.finalStatus).toBe("DELIVRD");
    expect(parent.finalChannel).toBe("SMS_TEXT");
    expect(parent.isFallback).toBe(true);
    expect(parent.billCount).toBe(1);

    const upRes = await agent
      .post("/api/callbacks/huiwang5g/upstream")
      .send([
        { content: "TD", phone: createdHwTdMobile, receiveTime: "2026-12-25 11:01:00", destId: "1068001" },
        { content: "1", phone: "13957199889", receiveTime: "2026-12-25 11:01:05", destId: "1068001" },
      ]);
    expect(upRes.status).toBe(200);
    expect(upRes.body).toEqual({ code: 0, message: "ok" });

    const bl = await prisma.blacklist.findFirst({
      where: {
        tenantId: "tenant_zj_gat_2027",
        mobileHash: protectMobile(createdHwTdMobile).mobileHash,
        scope: "TENANT",
      },
    });
    expect(bl?.source).toBe("USER_TD");

    const statusRes = await agent
      .get("/api/internal/ops/huiwang5g/status")
      .set("Authorization", `Bearer ${opsToken}`);
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.recentUpstream.some((s: any) => s.content === "1" && s.mobileMask.includes("****"))).toBe(true);
    expect(JSON.stringify(statusRes.body.recentUpstream)).not.toContain("13957199889");
  });
});
