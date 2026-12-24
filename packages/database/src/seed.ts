import bcrypt from "bcryptjs";
import {
  CarrierCode,
  DriverMode,
  FallbackMode,
  IssueStatus,
  MessageFormat,
  UeLevel,
  UserRole,
  prisma,
  computeIssueDedupHash,
  encryptAes128Gcm,
  protectMobile,
} from "./index.js";

const DEFAULT_TENANT_ID = "tenant_zj_gat_2027";
const DEFAULT_CHATBOT_ID = "chatbot_zj_pasb";
const TEST_GROUP_ID = "grp_test_whitelist";
const PROD_GROUP_ID = "grp_prod_all_2027";

const OFFICIAL_MENU = {
  entries: [
    {
      displayText: "平安资讯",
      subEntries: [
        { displayText: "最新一期", action: { type: "urlAction", postbackData: "news_latest", url: "https://pasb.gat.zj.gov.cn/latest" } },
        { displayText: "反诈预警", action: { type: "urlAction", postbackData: "news_antifraud", url: "https://gat.zj.gov.cn/antifraud" } },
        { displayText: "警务动态", action: { type: "urlAction", postbackData: "news_police", url: "https://gat.zj.gov.cn/dynamics" } },
        { displayText: "往期回顾", action: { type: "urlAction", postbackData: "news_archive", url: "https://pasb.gat.zj.gov.cn/archive" } },
      ],
    },
    {
      displayText: "便民服务",
      subEntries: [
        { displayText: "政务公开", action: { type: "urlAction", postbackData: "svc_gov", url: "https://gat.zj.gov.cn/open" } },
        { displayText: "户政指引", action: { type: "urlAction", postbackData: "svc_huzheng", url: "https://gat.zj.gov.cn/huzheng" } },
        { displayText: "交管服务", action: { type: "urlAction", postbackData: "svc_traffic", url: "https://gat.zj.gov.cn/traffic" } },
        { displayText: "互动咨询", action: { type: "reply", postbackData: "svc_ask" } },
      ],
    },
    {
      displayText: "联系我们",
      subEntries: [
        { displayText: "报社官网", action: { type: "urlAction", postbackData: "ct_web", url: "https://pasb.gat.zj.gov.cn" } },
        { displayText: "线索投稿", action: { type: "reply", postbackData: "ct_submit" } },
        { displayText: "报警求助", action: { type: "dialerAction", postbackData: "ct_110", phoneNumber: "110" } },
        { displayText: "反诈热线", action: { type: "dialerAction", postbackData: "ct_96110", phoneNumber: "96110" } },
      ],
    },
  ],
};

const CARRIER_PREFIXES: Record<CarrierCode, string[]> = {
  CMCC: ["138", "139", "158", "188", "198"],
  CTCC: ["133", "153", "180", "189", "199"],
  CUCC: ["130", "131", "156", "186", "196"],
  CBN: ["192"],
};

const VENDORS = ["HUAWEI", "XIAOMI", "OPPO", "VIVO", "HONOR", "APPLE"] as const;

function buildMobile(carrier: CarrierCode, index: number): string {
  const prefixes = CARRIER_PREFIXES[carrier];
  const prefix = prefixes[index % prefixes.length];
  const tail = String(57100000 + index).slice(-8);
  return `${prefix}${tail}`;
}

async function main() {
  console.log("[seed] Initializing xingmai-5g-platform seed data...");

  // 1. 租户：浙江省公安厅新闻中心
  await prisma.tenant.upsert({
    where: { code: "zj_gat_news_2027" },
    update: {
      allowedDomains: ["gat.zj.gov.cn", "pasb.gat.zj.gov.cn", "foreverkeo.com", "127.0.0.1", "localhost"],
    },
    create: {
      id: DEFAULT_TENANT_ID,
      code: "zj_gat_news_2027",
      name: "浙江省公安厅新闻中心",
      annualQuota: 5880000,
      usedQuota: 40000,
      warnRatioYellow: 0.85,
      warnRatioRed: 0.95,
      allowedDomains: ["gat.zj.gov.cn", "pasb.gat.zj.gov.cn", "foreverkeo.com", "127.0.0.1", "localhost"],
    },
  });

  // 2. 6 类 RBAC 测试账号（统一演示密码 Xingmai@2027）
  const passwordHash = await bcrypt.hash("Xingmai@2027", 10);
  const seedUsers: Array<{
    id: string;
    username: string;
    realName: string;
    role: UserRole;
    mobile: string;
  }> = [
    { id: "usr_editor_zhang", username: "editor_zhang", realName: "张编辑（融媒采编）", role: UserRole.GOV_EDITOR, mobile: "13857100001" },
    { id: "usr_reviewer_chen", username: "reviewer_chen", realName: "陈处长（处室复审）", role: UserRole.GOV_REVIEWER, mobile: "13957100002" },
    { id: "usr_approver_wang", username: "approver_wang", realName: "王主任（分管终审）", role: UserRole.GOV_APPROVER, mobile: "18957100003" },
    { id: "usr_ops_li", username: "ops_li", realName: "李工（星脉运维）", role: UserRole.OPS_ADMIN, mobile: "18657100004" },
    { id: "usr_sec_zhao", username: "sec_zhao", realName: "赵科（安全保密）", role: UserRole.SEC_ADMIN, mobile: "19257100005" },
    { id: "usr_auditor_sun", username: "auditor_sun", realName: "孙审计（只读审计）", role: UserRole.AUDITOR, mobile: "13857100006" },
  ];

  for (const u of seedUsers) {
    const p = protectMobile(u.mobile);
    await prisma.sysUser.upsert({
      where: { username: u.username },
      update: { realName: u.realName, role: u.role },
      create: {
        id: u.id,
        tenantId: DEFAULT_TENANT_ID,
        username: u.username,
        realName: u.realName,
        passwordHash,
        role: u.role,
        mobileEnc: p.mobileEnc,
        mobileMask: p.mobileMask,
        totpEnabled: true,
        isActive: true,
      },
    });
  }

  // 3. IP 白名单
  const existingWl = await prisma.sysIpWhitelist.count({ where: { tenantId: DEFAULT_TENANT_ID } });
  if (existingWl === 0) {
    await prisma.sysIpWhitelist.createMany({
      data: [
        { tenantId: DEFAULT_TENANT_ID, cidr: "127.0.0.1/32", remark: "本地联调回环地址", enabled: true },
        { tenantId: DEFAULT_TENANT_ID, cidr: "10.0.0.0/8", remark: "政务内网专线网段", enabled: true },
        { tenantId: DEFAULT_TENANT_ID, cidr: "0.0.0.0/0", remark: "沙箱演示放行（生产环境请禁用）", enabled: true },
      ],
    });
  }

  // 4. 官方 Chatbot 与四网绑定
  await prisma.chatbot.upsert({
    where: { id: DEFAULT_CHATBOT_ID },
    update: { menuJson: OFFICIAL_MENU },
    create: {
      id: DEFAULT_CHATBOT_ID,
      tenantId: DEFAULT_TENANT_ID,
      brandName: "浙江省公安厅新闻中心",
      shortName: "平安时报",
      signature: "【浙江省公安厅新闻中心】",
      logoUrl: "/images/pasb-logo.svg",
      description: "浙江省公安厅新闻中心《平安时报》官方 5G 消息政务融媒号，权威发布平安浙江动态、反诈预警与便民服务。",
      homepageUrl: "https://pasb.gat.zj.gov.cn",
      servicePhone: "96110",
      menuJson: OFFICIAL_MENU,
      activeVersion: 1,
    },
  });

  const bindings: Array<{ carrier: CarrierCode; uri: string; cspId: string; status: string }> = [
    { carrier: CarrierCode.CMCC, uri: "sip:106805719999@botplatform.rcs.chinamobile.com", cspId: "XM_CMCC_CSP01", status: "APPROVED" },
    { carrier: CarrierCode.CTCC, uri: "sip:106805718888@maap.chinatelecom.cn", cspId: "XM_CTCC_CSP01", status: "APPROVED" },
    { carrier: CarrierCode.CUCC, uri: "sip:106805717777@maap.chinaunicom.cn", cspId: "XM_CUCC_CSP01", status: "APPROVED" },
    { carrier: CarrierCode.CBN, uri: "sip:106805711920@maap.cbn.cn", cspId: "XM_CBN_192", status: "PENDING" },
  ];
  for (const b of bindings) {
    await prisma.chatbotCarrierBinding.upsert({
      where: { chatbotId_carrier: { chatbotId: DEFAULT_CHATBOT_ID, carrier: b.carrier } },
      update: { auditStatus: b.status },
      create: {
        chatbotId: DEFAULT_CHATBOT_ID,
        carrier: b.carrier,
        chatbotUri: b.uri,
        cspId: b.cspId,
        credEnc: encryptAes128Gcm(`demo-token-${b.carrier}-2027`),
        auditStatus: b.status,
      },
    });
  }

  // 5. 四模南向通道配置（默认启用高仿真 Mock + 主备 + MCP + RPA）
  const channels: Array<{
    id: string;
    name: string;
    carrier: CarrierCode;
    driverMode: DriverMode;
    supportedFormats: MessageFormat[];
    endpointUrl: string;
    maxTps: number;
    weight: number;
    isBackup: boolean;
    rtt: number;
  }> = [
    {
      id: "ch_cmcc_primary",
      name: "中国移动 5G 消息直连主线（V2.1.21）",
      carrier: CarrierCode.CMCC,
      driverMode: DriverMode.DIRECT_API,
      supportedFormats: [MessageFormat.RCS_5G, MessageFormat.AIM_YUEXIN, MessageFormat.SMS_TEXT],
      endpointUrl: "https://hdn-csp-cgw.cmicmaap.com",
      maxTps: 6000,
      weight: 100,
      isBackup: false,
      rtt: 42,
    },
    {
      id: "ch_cmcc_backup",
      name: "中国移动聚合热备通道（甘霖智讯）",
      carrier: CarrierCode.CMCC,
      driverMode: DriverMode.AGGREGATOR_API,
      supportedFormats: [MessageFormat.RCS_5G, MessageFormat.AIM_YUEXIN, MessageFormat.SMS_TEXT],
      endpointUrl: "https://api.ganlin-agg.example.cn/v2/send",
      maxTps: 5000,
      weight: 50,
      isBackup: true,
      rtt: 58,
    },
    {
      id: "ch_ctcc_primary",
      name: "中国电信联合 MaaP 主线",
      carrier: CarrierCode.CTCC,
      driverMode: DriverMode.DIRECT_API,
      supportedFormats: [MessageFormat.RCS_5G, MessageFormat.AIM_YUEXIN, MessageFormat.VMS_VIDEO, MessageFormat.SMS_TEXT],
      endpointUrl: "https://maap.chinatelecom.cn/open/v1",
      maxTps: 5500,
      weight: 100,
      isBackup: false,
      rtt: 48,
    },
    {
      id: "ch_cucc_primary",
      name: "中国联通联合 MaaP 主线",
      carrier: CarrierCode.CUCC,
      driverMode: DriverMode.DIRECT_API,
      supportedFormats: [MessageFormat.RCS_5G, MessageFormat.AIM_YUEXIN, MessageFormat.VMS_VIDEO, MessageFormat.SMS_TEXT],
      endpointUrl: "https://maap.chinaunicom.cn/open/v1",
      maxTps: 5500,
      weight: 100,
      isBackup: false,
      rtt: 51,
    },
    {
      id: "ch_cbn_primary",
      name: "中国广电 192 跨网互通主线",
      carrier: CarrierCode.CBN,
      driverMode: DriverMode.DIRECT_API,
      supportedFormats: [MessageFormat.RCS_5G, MessageFormat.SMS_TEXT],
      endpointUrl: "https://maap.cbn.cn/izi/v1",
      maxTps: 5000,
      weight: 100,
      isBackup: false,
      rtt: 66,
    },
    {
      id: "ch_mcp_yuexin",
      name: "梦网天慧 5G 阅信 MCP 驱动",
      carrier: CarrierCode.CMCC,
      driverMode: DriverMode.MCP_CLIENT,
      supportedFormats: [MessageFormat.AIM_YUEXIN],
      endpointUrl: "https://ccms.zclick.cn:57263/mcp",
      maxTps: 4000,
      weight: 80,
      isBackup: false,
      rtt: 85,
    },
    {
      id: "ch_rpa_portal",
      name: "Playwright HITL 浏览器自动化执行器（Mode 4）",
      carrier: CarrierCode.CMCC,
      driverMode: DriverMode.BROWSER_RPA,
      supportedFormats: [MessageFormat.AIM_YUEXIN, MessageFormat.VMS_VIDEO],
      endpointUrl: "https://www.twise.cn",
      maxTps: 200,
      weight: 10,
      isBackup: true,
      rtt: 320,
    },
  ];

  for (const ch of channels) {
    await prisma.channelConfig.upsert({
      where: { id: ch.id },
      update: {},
      create: {
        id: ch.id,
        name: ch.name,
        carrier: ch.carrier,
        driverMode: ch.driverMode,
        supportedFormats: ch.supportedFormats,
        endpointUrl: ch.endpointUrl,
        credEnc: encryptAes128Gcm(`cred-${ch.id}`),
        maxTps: ch.maxTps,
        weight: ch.weight,
        isBackup: ch.isBackup,
        enabled: true,
        healthy: true,
        lastRttMs: ch.rtt,
      },
    });
  }

  // 6. 收件人组：测试白名单组 (isTest=true, 12人) & 全量发布组 (isTest=false, 1000人)
  await prisma.recipientGroup.upsert({
    where: { id: TEST_GROUP_ID },
    update: { totalCnt: 12 },
    create: {
      id: TEST_GROUP_ID,
      tenantId: DEFAULT_TENANT_ID,
      name: "内部核验测试白名单组（四网 12 号）",
      isTest: true,
      totalCnt: 12,
    },
  });

  await prisma.recipientGroup.upsert({
    where: { id: PROD_GROUP_ID },
    update: { totalCnt: 1000 },
    create: {
      id: PROD_GROUP_ID,
      tenantId: DEFAULT_TENANT_ID,
      name: "《平安时报》全量订阅读者组（演示 1,000 号 / 目标 40,000 号）",
      isTest: false,
      totalCnt: 1000,
    },
  });

  const existingTestMembers = await prisma.recipientMember.count({ where: { groupId: TEST_GROUP_ID } });
  if (existingTestMembers === 0) {
    const carrierSeq: CarrierCode[] = [CarrierCode.CMCC, CarrierCode.CTCC, CarrierCode.CUCC, CarrierCode.CBN];
    const testRows = Array.from({ length: 12 }, (_, idx) => {
      const carrier = carrierSeq[idx % 4];
      const mobile = buildMobile(carrier, 9000 + idx);
      const p = protectMobile(mobile);
      return {
        groupId: TEST_GROUP_ID,
        mobileHash: p.mobileHash,
        mobileEnc: p.mobileEnc,
        mobileMask: p.mobileMask,
        carrier,
      };
    });
    await prisma.recipientMember.createMany({ data: testRows, skipDuplicates: true });
  }

  // 生成 1,000 条四网模拟号码（50% 移动 / 22% 电信 / 20% 联通 / 8% 广电 192）
  const prodMembersData: Array<{
    groupId: string;
    mobileHash: string;
    mobileEnc: string;
    mobileMask: string;
    carrier: CarrierCode;
    mobilePlain: string;
  }> = [];

  for (let i = 0; i < 1000; i++) {
    const carrier =
      i < 500
        ? CarrierCode.CMCC
        : i < 720
        ? CarrierCode.CTCC
        : i < 920
        ? CarrierCode.CUCC
        : CarrierCode.CBN;
    const mobile = buildMobile(carrier, i + 1);
    const p = protectMobile(mobile);
    prodMembersData.push({
      groupId: PROD_GROUP_ID,
      mobileHash: p.mobileHash,
      mobileEnc: p.mobileEnc,
      mobileMask: p.mobileMask,
      carrier,
      mobilePlain: mobile,
    });
  }

  const existingProdMembers = await prisma.recipientMember.count({ where: { groupId: PROD_GROUP_ID } });
  if (existingProdMembers === 0) {
    await prisma.recipientMember.createMany({
      data: prodMembersData.map(({ mobilePlain: _ignored, ...row }) => row),
      skipDuplicates: true,
    });
  }

  // MNP 携号转网示例 (15 条)
  const existingMnp = await prisma.mnpRouting.count();
  if (existingMnp === 0) {
    await prisma.mnpRouting.createMany({
      data: prodMembersData.slice(0, 15).map((m, idx) => ({
        mobileHash: m.mobileHash,
        origCarrier: m.carrier,
        targetCarrier: idx % 3 === 0 ? CarrierCode.CTCC : idx % 3 === 1 ? CarrierCode.CUCC : CarrierCode.CMCC,
      })),
      skipDuplicates: true,
    });
  }

  // 黑名单样本 (8 条)
  const existingBlacklist = await prisma.blacklist.count({ where: { tenantId: DEFAULT_TENANT_ID } });
  if (existingBlacklist === 0) {
    await prisma.blacklist.createMany({
      data: prodMembersData.slice(992, 1000).map((m, idx) => ({
        tenantId: DEFAULT_TENANT_ID,
        mobileHash: m.mobileHash,
        scope: idx % 2 === 0 ? "GLOBAL" : "TENANT",
        source: idx % 2 === 0 ? "USER_TD" : "COMPLAINT",
      })),
      skipDuplicates: true,
    });
  }

  // 死号隔离池示例 (5 条)
  const existingQuarantine = await prisma.deadNumberQuarantine.count();
  if (existingQuarantine === 0) {
    await prisma.deadNumberQuarantine.createMany({
      data: prodMembersData.slice(987, 992).map((m, idx) => ({
        mobileHash: m.mobileHash,
        mobileMask: m.mobileMask,
        consecutiveFails: 3 + (idx % 2),
        lastErrCode: idx % 2 === 0 ? "MB:0066" : "STOP",
        status: idx < 3 ? "PENDING_REVIEW" : "PAUSED",
      })),
      skipDuplicates: true,
    });
  }

  // 终端 L1-L4 能力画像样本 (400 条)
  const existingProfiles = await prisma.ueCapabilityProfile.count();
  if (existingProfiles === 0) {
    const levels: UeLevel[] = [
      UeLevel.L1_RCS,
      UeLevel.L1_RCS,
      UeLevel.L1_RCS,
      UeLevel.L2_AIM,
      UeLevel.L3_VMS,
      UeLevel.L4_SMS,
    ];
    await prisma.ueCapabilityProfile.createMany({
      data: prodMembersData.slice(0, 400).map((m, idx) => ({
        mobileHash: m.mobileHash,
        level: levels[idx % levels.length],
        vendorBrand: VENDORS[idx % VENDORS.length],
        consecutiveRcsFail: levels[idx % levels.length] === UeLevel.L1_RCS ? 0 : 2,
        lastProbedAt: new Date(Date.now() - (idx % 45) * 86400_000),
      })),
      skipDuplicates: true,
    });
  }

  // 7. 示例期次：2027-001（已完成）与 2027-002（草稿）
  const issue1Card = {
    cardType: "SINGLE_CARD",
    cards: [
      {
        title: "平安时报 2027年第1期 | 全省冬季反诈守护行动全面启动",
        description:
          "浙江省公安厅新闻中心权威发布：聚焦岁末年初电信网络诈骗高发类型，梳理最新 AI 换脸、冒充客服等五类典型话术，守护群众钱袋子。",
        mediaUrl: "/images/pasb-cover-01.svg",
        mediaContentType: "image/svg+xml",
        height: "MEDIUM_HEIGHT",
        orientation: "VERTICAL",
        suggestions: [
          { type: "urlAction", displayText: "阅读全文", url: "https://pasb.gat.zj.gov.cn/2027/001", postbackData: "read_001" },
          { type: "dialerAction", displayText: "反诈热线", phoneNumber: "96110", postbackData: "call_96110" },
        ],
      },
    ],
    globalSuggestions: [],
  };

  const precheckOk = {
    allPassed: true,
    checkedAt: new Date().toISOString(),
    items: [
      { key: "url_reachable", label: "原链 HTTP 200 拨测", passed: true, detail: "HTTP 200 OK（沙箱政务白名单域名）" },
      { key: "domain_whitelist", label: "域名命中官方白名单", passed: true, detail: "pasb.gat.zj.gov.cn 已授权" },
      { key: "sensitive_words", label: "敏感词库 0 命中", passed: true, detail: "扫描标题/导读/兜底短信 0 命中" },
      { key: "up24_bytes", label: "UP 2.4 按钮 ≤25 Bytes", passed: true, detail: "最大按钮 12 Bytes（合规）" },
      { key: "sms_70_chars", label: "兜底短信 ≤70 字硬锁", passed: true, detail: "当前 66 字（剩余 4 字）" },
      { key: "annual_quota", label: "年度配额充足", passed: true, detail: "剩余 5,840,000 条（水位 0.68%）" },
    ],
  };

  const issue1Sha = computeIssueDedupHash({
    chatbotId: DEFAULT_CHATBOT_ID,
    title: "平安时报 2027年第1期 | 全省冬季反诈守护行动全面启动",
    summary: "聚焦岁末年初电信网络诈骗高发类型，权威发布典型预警与防范指引。",
    targetUrl: "https://pasb.gat.zj.gov.cn/2027/001",
    recipientGroupId: PROD_GROUP_ID,
  });

  await prisma.newsIssue.upsert({
    where: { tenantId_issueNo: { tenantId: DEFAULT_TENANT_ID, issueNo: "2027-001" } },
    update: {},
    create: {
      id: "issue_2027_001",
      tenantId: DEFAULT_TENANT_ID,
      chatbotId: DEFAULT_CHATBOT_ID,
      issueNo: "2027-001",
      templateType: "COMMERCIAL",
      title: "平安时报 2027年第1期 | 全省冬季反诈守护行动全面启动",
      summary: "聚焦岁末年初电信网络诈骗高发类型，权威发布典型预警与防范指引。",
      coverMediaUrl: "/images/pasb-cover-01.svg",
      targetUrl: "https://pasb.gat.zj.gov.cn/2027/001",
      shortUrl: "https://pasb.gat.zj.gov.cn/s/001",
      cardPayloadJson: issue1Card,
      aimTemplateId: "AIM_TPL_2027_001",
      vmsTemplateId: "VMS_TPL_2027_001",
      fallbackMode: FallbackMode.MODE_A,
      smsFallbackText: "【浙江省公安厅新闻中心】平安时报001期：全省冬季反诈行动启动，详见https://pasb.gat.zj.gov.cn/s/001",
      recipientGroupId: PROD_GROUP_ID,
      targetCount: 1000,
      contentSha256: issue1Sha,
      precheckJson: precheckOk,
      testVerifiedAt: new Date(Date.now() - 86400_000 * 2),
      testVerifiedBy: "usr_editor_zhang",
      editorId: "usr_editor_zhang",
      reviewerId: "usr_reviewer_chen",
      approverId: "usr_approver_wang",
      status: IssueStatus.COMPLETED,
      emergencyFastTrack: false,
    },
  });

  // 审批记录
  const existingApprovals = await prisma.issueApproval.count({ where: { issueId: "issue_2027_001" } });
  if (existingApprovals === 0) {
    await prisma.issueApproval.createMany({
      data: [
        {
          issueId: "issue_2027_001",
          stage: "REVIEW",
          operatorId: "usr_reviewer_chen",
          decision: "APPROVED",
          signCode: "REV-2027001-A",
          comment: "文字规范、链接安全，同意提交终审。",
        },
        {
          issueId: "issue_2027_001",
          stage: "APPROVE",
          operatorId: "usr_approver_wang",
          decision: "APPROVED",
          signCode: "APP-2027001-S",
          comment: "同意全量签发，进入冷静期后自动投递。",
        },
      ],
    });
  }

  // 短链批次
  await prisma.shortLinkBatch.upsert({
    where: { shortUrl: "https://pasb.gat.zj.gov.cn/s/001" },
    update: {},
    create: {
      issueId: "issue_2027_001",
      shortUrl: "https://pasb.gat.zj.gov.cn/s/001",
      targetUrl: "https://pasb.gat.zj.gov.cn/2027/001",
      genCount: 1000,
      parsedCnt: 248,
      expiresAt: new Date(Date.now() + 90 * 86400_000),
    },
  });

  // 为 2027-001 预置 1,000 条母单与子单（供融合报表与单号溯源即开即用）
  const existingTasks = await prisma.msgParentTask.count({ where: { issueId: "issue_2027_001" } });
  if (existingTasks === 0) {
    const baseTime = Date.now() - 86400_000;
    const parentRows: Array<{
      parentMsgId: string;
      tenantId: string;
      issueId: string;
      batchId: string;
      mobileHash: string;
      mobileEnc: string;
      mobileMask: string;
      carrier: CarrierCode;
      vendorBrand: string;
      fallbackMode: FallbackMode;
      directRouteLvl: UeLevel;
      finalChannel: MessageFormat | null;
      finalStatus: string;
      isFallback: boolean;
      fallbackReason: string | null;
      excludeReason: string | null;
      billCount: number;
      aimParsed: boolean;
      aimParsedAt: Date | null;
      exposedPv: number;
      clickedPv: number;
      submitTime: Date;
      deliverTime: Date | null;
    }> = [];
    const childRows: Array<{
      parentMsgId: string;
      attemptNo: number;
      channelFormat: MessageFormat;
      driverMode: DriverMode;
      channelConfigId: string;
      upstreamMsgId: string;
      sendStatus: string;
      parseStatus: string | null;
      rawErrCode: string;
      stdErrCode: string;
      deliverMs: number;
      sentAt: Date;
      receiptAt: Date;
      parsedAt: Date | null;
    }> = [];

    for (let i = 0; i < prodMembersData.length; i++) {
      const m = prodMembersData[i];
      const vendor = VENDORS[i % VENDORS.length];
      const parentMsgId = `PM-2027001-${String(i + 1).padStart(5, "0")}`;
      const submitTime = new Date(baseTime + i * 50);
      const chId =
        m.carrier === CarrierCode.CMCC
          ? "ch_cmcc_primary"
          : m.carrier === CarrierCode.CTCC
          ? "ch_ctcc_primary"
          : m.carrier === CarrierCode.CUCC
          ? "ch_cucc_primary"
          : "ch_cbn_primary";

      if (i >= 988) {
        // 12 条非正常剔除号（空停/黑名单）
        const reason = i >= 992 ? "EX_BLACK" : "EX_EMPTY";
        parentRows.push({
          parentMsgId,
          tenantId: DEFAULT_TENANT_ID,
          issueId: "issue_2027_001",
          batchId: "BATCH-2027001",
          mobileHash: m.mobileHash,
          mobileEnc: m.mobileEnc,
          mobileMask: m.mobileMask,
          carrier: m.carrier,
          vendorBrand: vendor,
          fallbackMode: FallbackMode.MODE_A,
          directRouteLvl: UeLevel.UNKNOWN,
          finalChannel: null,
          finalStatus: "EXCLUDED",
          isFallback: false,
          fallbackReason: null,
          excludeReason: reason,
          billCount: 0,
          aimParsed: false,
          aimParsedAt: null,
          exposedPv: 0,
          clickedPv: 0,
          submitTime,
          deliverTime: null,
        });
      } else if (i < 580) {
        // 58% 5G 消息直达
        const exposed = i % 3 !== 0 ? 1 + (i % 2) : 0;
        const clicked = exposed > 0 && i % 5 === 0 ? 1 : 0;
        parentRows.push({
          parentMsgId,
          tenantId: DEFAULT_TENANT_ID,
          issueId: "issue_2027_001",
          batchId: "BATCH-2027001",
          mobileHash: m.mobileHash,
          mobileEnc: m.mobileEnc,
          mobileMask: m.mobileMask,
          carrier: m.carrier,
          vendorBrand: vendor,
          fallbackMode: FallbackMode.MODE_A,
          directRouteLvl: UeLevel.L1_RCS,
          finalChannel: MessageFormat.RCS_5G,
          finalStatus: "DELIVRD",
          isFallback: false,
          fallbackReason: null,
          excludeReason: null,
          billCount: 1,
          aimParsed: false,
          aimParsedAt: null,
          exposedPv: exposed,
          clickedPv: clicked,
          submitTime,
          deliverTime: new Date(submitTime.getTime() + 1800),
        });
        childRows.push({
          parentMsgId,
          attemptNo: 1,
          channelFormat: MessageFormat.RCS_5G,
          driverMode: DriverMode.DIRECT_API,
          channelConfigId: chId,
          upstreamMsgId: `UP-RCS-${i + 1}`,
          sendStatus: "DELIVRD",
          parseStatus: null,
          rawErrCode: "DeliveredToTerminal",
          stdErrCode: "DELIVRD",
          deliverMs: 1200 + (i % 1500),
          sentAt: submitTime,
          receiptAt: new Date(submitTime.getTime() + 1800),
          parsedAt: null,
        });
      } else if (i < 835) {
        // 25.5% 5G 回落 -> 5G 阅信送达（含解析漏斗）
        const parsed = i % 10 < 8;
        const exposed = parsed && i % 4 !== 0 ? 1 : 0;
        const clicked = exposed > 0 && i % 6 === 0 ? 1 : 0;
        parentRows.push({
          parentMsgId,
          tenantId: DEFAULT_TENANT_ID,
          issueId: "issue_2027_001",
          batchId: "BATCH-2027001",
          mobileHash: m.mobileHash,
          mobileEnc: m.mobileEnc,
          mobileMask: m.mobileMask,
          carrier: m.carrier,
          vendorBrand: vendor,
          fallbackMode: FallbackMode.MODE_A,
          directRouteLvl: i % 3 === 0 ? UeLevel.L2_AIM : UeLevel.UNKNOWN,
          finalChannel: MessageFormat.AIM_YUEXIN,
          finalStatus: "DELIVRD",
          isFallback: true,
          fallbackReason: "FB_TERM",
          excludeReason: null,
          billCount: 1,
          aimParsed: parsed,
          aimParsedAt: parsed ? new Date(submitTime.getTime() + 3400) : null,
          exposedPv: exposed,
          clickedPv: clicked,
          submitTime,
          deliverTime: new Date(submitTime.getTime() + 3200),
        });
        childRows.push(
          {
            parentMsgId,
            attemptNo: 1,
            channelFormat: MessageFormat.RCS_5G,
            driverMode: DriverMode.DIRECT_API,
            channelConfigId: chId,
            upstreamMsgId: `UP-RCS-${i + 1}`,
            sendStatus: "FAILED",
            parseStatus: null,
            rawErrCode: "SVC1002",
            stdErrCode: "FB_TERM",
            deliverMs: 650,
            sentAt: submitTime,
            receiptAt: new Date(submitTime.getTime() + 650),
            parsedAt: null,
          },
          {
            parentMsgId,
            attemptNo: 2,
            channelFormat: MessageFormat.AIM_YUEXIN,
            driverMode: DriverMode.MCP_CLIENT,
            channelConfigId: "ch_mcp_yuexin",
            upstreamMsgId: `UP-AIM-${i + 1}`,
            sendStatus: "DELIVRD",
            parseStatus: parsed ? "PARSED" : "UNPARSED",
            rawErrCode: "0",
            stdErrCode: "DELIVRD",
            deliverMs: 2550,
            sentAt: new Date(submitTime.getTime() + 700),
            receiptAt: new Date(submitTime.getTime() + 3200),
            parsedAt: parsed ? new Date(submitTime.getTime() + 3400) : null,
          }
        );
      } else if (i < 979) {
        // 14.4% 兜底传统短信送达
        parentRows.push({
          parentMsgId,
          tenantId: DEFAULT_TENANT_ID,
          issueId: "issue_2027_001",
          batchId: "BATCH-2027001",
          mobileHash: m.mobileHash,
          mobileEnc: m.mobileEnc,
          mobileMask: m.mobileMask,
          carrier: m.carrier,
          vendorBrand: vendor,
          fallbackMode: FallbackMode.MODE_A,
          directRouteLvl: UeLevel.UNKNOWN,
          finalChannel: MessageFormat.SMS_TEXT,
          finalStatus: "DELIVRD",
          isFallback: true,
          fallbackReason: "FB_NET",
          excludeReason: null,
          billCount: 1,
          aimParsed: false,
          aimParsedAt: null,
          exposedPv: i % 5 === 0 ? 1 : 0,
          clickedPv: i % 15 === 0 ? 1 : 0,
          submitTime,
          deliverTime: new Date(submitTime.getTime() + 9200),
        });
        childRows.push(
          {
            parentMsgId,
            attemptNo: 1,
            channelFormat: MessageFormat.RCS_5G,
            driverMode: DriverMode.DIRECT_API,
            channelConfigId: chId,
            upstreamMsgId: `UP-RCS-${i + 1}`,
            sendStatus: "TIMEOUT",
            parseStatus: null,
            rawErrCode: "TIME_OUT",
            stdErrCode: "FB_NET",
            deliverMs: 5000,
            sentAt: submitTime,
            receiptAt: new Date(submitTime.getTime() + 5000),
            parsedAt: null,
          },
          {
            parentMsgId,
            attemptNo: 2,
            channelFormat: MessageFormat.SMS_TEXT,
            driverMode: DriverMode.DIRECT_API,
            channelConfigId: chId,
            upstreamMsgId: `UP-SMS-${i + 1}`,
            sendStatus: "DELIVRD",
            parseStatus: null,
            rawErrCode: "DELIVRD",
            stdErrCode: "DELIVRD",
            deliverMs: 4200,
            sentAt: new Date(submitTime.getTime() + 5050),
            receiptAt: new Date(submitTime.getTime() + 9200),
            parsedAt: null,
          }
        );
      } else {
        // 9 条最终失败（综合成功率 = 979 / 988 = 99.09% >= 98%）
        parentRows.push({
          parentMsgId,
          tenantId: DEFAULT_TENANT_ID,
          issueId: "issue_2027_001",
          batchId: "BATCH-2027001",
          mobileHash: m.mobileHash,
          mobileEnc: m.mobileEnc,
          mobileMask: m.mobileMask,
          carrier: m.carrier,
          vendorBrand: vendor,
          fallbackMode: FallbackMode.MODE_A,
          directRouteLvl: UeLevel.UNKNOWN,
          finalChannel: MessageFormat.SMS_TEXT,
          finalStatus: "FAILED",
          isFallback: true,
          fallbackReason: "FB_NET",
          excludeReason: null,
          billCount: 0,
          aimParsed: false,
          aimParsedAt: null,
          exposedPv: 0,
          clickedPv: 0,
          submitTime,
          deliverTime: null,
        });
        childRows.push({
          parentMsgId,
          attemptNo: 1,
          channelFormat: MessageFormat.SMS_TEXT,
          driverMode: DriverMode.DIRECT_API,
          channelConfigId: chId,
          upstreamMsgId: `UP-SMS-${i + 1}`,
          sendStatus: "FAILED",
          parseStatus: null,
          rawErrCode: "TIME_OUT",
          stdErrCode: "FB_NET",
          deliverMs: 8000,
          sentAt: submitTime,
          receiptAt: new Date(submitTime.getTime() + 8000),
          parsedAt: null,
        });
      }
    }

    await prisma.msgParentTask.createMany({ data: parentRows, skipDuplicates: true });
    await prisma.msgChildAttempt.createMany({ data: childRows });
  }

  // 2027-002 草稿期次
  const issue2Sha = computeIssueDedupHash({
    chatbotId: DEFAULT_CHATBOT_ID,
    title: "平安时报 2027年第2期 | 春运交通安全平安出行指南",
    summary: "发布全省高速易拥堵路段预判、雨雾天气行车提示与便民服务点位。",
    targetUrl: "https://pasb.gat.zj.gov.cn/2027/002",
    recipientGroupId: PROD_GROUP_ID,
  });
  await prisma.newsIssue.upsert({
    where: { tenantId_issueNo: { tenantId: DEFAULT_TENANT_ID, issueNo: "2027-002" } },
    update: {},
    create: {
      id: "issue_2027_002",
      tenantId: DEFAULT_TENANT_ID,
      chatbotId: DEFAULT_CHATBOT_ID,
      issueNo: "2027-002",
      templateType: "COMMERCIAL",
      title: "平安时报 2027年第2期 | 春运交通安全平安出行指南",
      summary: "发布全省高速易拥堵路段预判、雨雾天气行车提示与便民服务点位。",
      coverMediaUrl: "/images/pasb-cover-02.svg",
      targetUrl: "https://pasb.gat.zj.gov.cn/2027/002",
      shortUrl: "https://pasb.gat.zj.gov.cn/s/002",
      cardPayloadJson: {
        cardType: "SINGLE_CARD",
        cards: [
          {
            title: "平安时报 2027年第2期 | 春运交通安全平安出行指南",
            description: "发布全省高速易拥堵路段预判、雨雾天气行车提示与便民服务点位。",
            mediaUrl: "/images/pasb-cover-02.svg",
            mediaContentType: "image/svg+xml",
            height: "MEDIUM_HEIGHT",
            orientation: "VERTICAL",
            suggestions: [
              { type: "urlAction", displayText: "查看指南", url: "https://pasb.gat.zj.gov.cn/2027/002", postbackData: "read_002" },
              { type: "reply", displayText: "一键导航", postbackData: "nav_002" },
            ],
          },
        ],
        globalSuggestions: [],
      },
      fallbackMode: FallbackMode.MODE_A,
      smsFallbackText: "【浙江省公安厅新闻中心】平安时报002期：春运出行指南，详见https://pasb.gat.zj.gov.cn/s/002",
      recipientGroupId: PROD_GROUP_ID,
      targetCount: 1000,
      contentSha256: issue2Sha,
      precheckJson: precheckOk,
      editorId: "usr_editor_zhang",
      status: IssueStatus.DRAFT,
    },
  });

  // 初始防篡改审计日志
  const existingLogs = await prisma.sysAuditLog.count({ where: { tenantId: DEFAULT_TENANT_ID } });
  if (existingLogs === 0) {
    await prisma.sysAuditLog.createMany({
      data: [
        {
          tenantId: DEFAULT_TENANT_ID,
          userId: "usr_approver_wang",
          realName: "王主任（分管终审）",
          module: "APPROVAL",
          action: "ISSUE_FINAL_APPROVED",
          targetId: "issue_2027_001",
          clientIp: "10.12.8.15",
          durationMs: 42,
          result: "SUCCESS",
          detailJson: { issueNo: "2027-001", signCode: "APP-2027001-S" },
        },
        {
          tenantId: DEFAULT_TENANT_ID,
          userId: "usr_ops_li",
          realName: "李工（星脉运维）",
          module: "CHANNEL",
          action: "HEALTH_CHECK_OK",
          targetId: "ch_cmcc_primary",
          clientIp: "10.12.8.88",
          durationMs: 36,
          result: "SUCCESS",
          detailJson: { carrier: "CMCC", rttMs: 42 },
        },
      ],
    });
  }

  console.log("[seed] Seed completed successfully.");
}

main()
  .then(async () => {
    await prisma.$disconnect();
  })
  .catch(async (err) => {
    console.error("[seed] Failed:", err);
    await prisma.$disconnect();
    process.exit(1);
  });
