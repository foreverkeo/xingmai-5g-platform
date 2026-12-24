import supertest from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@xingmai/database";
import { DEMO_APP_KEY, DEMO_APP_SECRET, buildApiApp, computeHmacSignature } from "./index.js";

describe("Phase 4：Fastify 5 API、HMAC 防重放、RBAC 隔离、三审三校与融合报表", () => {
  let closeApp: () => Promise<void>;
  let agent: ReturnType<typeof supertest>;
  let editorToken = "";
  let reviewerToken = "";
  let approverToken = "";
  let opsToken = "";
  let createdIssueId = "";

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
});
