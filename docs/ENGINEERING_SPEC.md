# 星脉 5G 消息融合云通信平台 — Antigravity 可执行工程规范与 AI Agent 开发指南

> **文档定位**：本规范为可直接交由 **Antigravity（AI 编程 Agent）** 分阶段执行的 Master Engineering Specification（主工程规范）。涵盖项目硬性约束、技术栈锁定、Monorepo 骨架、Prisma 数据建模与 AES-128 加密、三级智能回落状态机、七道政务防误操作护栏、四模南向通道 SPI（含移动 V2.1.21、四网 Mock、MCP 阅信驱动及 Playwright 人机协同浏览器驱动）、双视角前端交互原型、北向 OpenAPI 契约以及 6 阶段分步执行 Prompt 与验收门禁。

## 1. 项目总览与硬性验收指标

### 1.1 业务背景与建设目标
本平台为独立全栈自研的一体化 5G 消息融合云通信平台（**方案 B**），首期深度服务**2027 年浙江省公安厅新闻中心《平安时报》5G 消息服务项目**，同时内置 `tenant_id` 多租户扩展能力以便后续复用于其他政企客户。

设计融合了以下四方输入的核心精华：
1. **投标商务技术文件硬指标**：40,000 目标号码、全年 147 期《平安时报》、年度总量上限 588 万条、覆盖中国移动/中国电信/中国联通/中国广电（含 192 号段与携号转网）、单网发送速率 ≥5,000 条/秒（四网聚合 ≥20,000 条/秒）、剔除非正常状态后综合发送成功率 ≥98%、三级智能回落、政务三审三校、七道防误操作护栏、180 天+防篡改日志与半年据实结算。
2. **传统短信中台底座能力**（参考甘霖智讯实施方案）：无状态 API 接收、Redis 队列削峰、通道组主备/分流权重、MNP 携号转网库、黑白名单、故障自动切备、IP 白名单 + 2FA + AES-128。
3. **四网运营商协议基线**：以《中国移动 5G 行业消息接入层接口规范 V2.1.21》为蓝本，兼容中国电信/中国联通联合 MaaP 规范（`appId`/`appKey` 换 `accessToken`）、传统短信长连接协议（CMPP 2.0/3.0、SMGP 3.0、SGIP 1.2）以及中国广电 192 号段跨网互通路由。
4. **梦网天慧平台（`twise.cn`）实测借鉴**：吸收其**手机厂商级传播效果漏斗**（生成数 → 解析数/解析率 → 曝光 PV/UV → 点击 PV/UV）、**发送状态与解析状态解耦**、**AI 辅助排版与商用/测试模板双属性**、**短链批次生命周期管理**、**异步导出任务管理器**，以及**原生 MCP 协议对接**思路。

### 1.2 首期 MVP 范围与核心交付标准
- **可演示、可联调、全闭环**：完整跑通《平安时报》“一键克隆 → 三要素编辑与 6 项体检 → 真机测试双锁 → 三审三校互斥签发 → 3–5 分钟冷静期一键熔断 → 四网并发模拟/沙箱发送 → 三级智能回落 → 5G/回落/解析/点击同表融合报表与结算导出”全流程。
- **四模南向可插拔**：首期内置高仿真四网 Mock 驱动（支持 4 万条并发压测与故障注入演示）、中国移动 V2.1.21 标准驱动骨架、梦网阅信 MCP 驱动骨架及 Playwright 人机协同（HITL）浏览器自动化驱动框架。

## 2. 技术栈锁定与 Monorepo 工程骨架

### 2.1 锁定技术栈（严禁 AI Agent 擅自引入冲突依赖）

| 层级 | 锁定技术选型 | 核心约束说明 |
| :--- | :--- | :--- |
| **包管理与构建** | `pnpm 9+` + `Turborepo` + `TypeScript 5.6+` | 开启 `strict: true`，全仓共享类型与 Zod Schema |
| **前端双工作台** | `Next.js 15 (App Router)` + `React 19` + `Tailwind CSS` + `shadcn/ui` + `Lucide Icons` + `ECharts 5` | 禁止混用 Ant Design / Element UI；表单强制使用 `react-hook-form` + `@hookform/resolvers/zod` |
| **后端 API 服务** | `Fastify 5` + `TypeScript` + `@fastify/swagger` | 高吞吐、低内存，自动导出 OpenAPI 3.0 YAML |
| **异步调度与状态机** | `BullMQ` + `ioredis` (Redis 7) | 承载高并发发送队列、冷静期延迟任务、15s/60s 回落超时器、Lua 终态互斥锁 |
| **浏览器自动化执行器** | `Playwright (TypeScript)` | 独立 Worker 服务，支持无头/有头切换、全流程录屏、实时截图推送与 HITL 人工接管 |
| **数据持久与存储** | `PostgreSQL 16` + `Prisma ORM` + `MinIO (S3)` | 仅用标准 SQL 与 JSONB（保留二期切换 MySQL 8.0 兼容）；`msg_parent_tasks` / `msg_child_attempts` 支持按月分区 |
| **测试与质量门禁** | `Vitest` + `Supertest` + `ESLint` | 状态机、七道护栏、70 字锁与防重计费必须达到 100% 核心分支单元测试覆盖 |
| **二期高并发扩展位** | `Go 1.23+` 独立长连接网关（预留） | 消费同一 Redis Stream/BullMQ 队列，承载生产级 CMPP/SGIP/SMGP 二进制长连接 |

### 2.2 Monorepo 目录结构规范

```text
xingmai-5g-platform/
├── docker-compose.yml              # PostgreSQL 16 + Redis 7 + MinIO 本地一键开发环境
├── package.json                    # pnpm workspace root + scripts (dev/build/test/typecheck)
├── turbo.json
├── apps/
│   ├── web-portal/                 # Next.js 15 双视角前端
│   │   └── src/
│   │       ├── app/
│   │       │   ├── login/          # 统一安全登录（IP白名单 + 2FA 验证码）
│   │       │   ├── (gov)/gov/      # 政务编发端（G1编发 / G2审批 / G3融合报表 / G4品牌菜单）
│   │       │   └── (ops)/ops/      # 星脉运维中台（O1监控 / O2通道画像 / O3浏览器接管 / O4报备 / O5安全审计）
│   │       ├── components/
│   │       │   ├── ui/             # shadcn/ui 基础组件
│   │       │   ├── phone-preview/  # 《平安时报》手机真机四态模拟器（5G/阅信/视信/短信+深浅模式）
│   │       │   ├── precheck-bar/   # 6项发前自动体检红绿灯组件
│   │       │   └── sandbox-bar/    # 演示模式一键压测/故障注入/HITL触发悬浮条
│   │       └── middleware.ts       # 服务端路由守卫（强制隔离 /gov 与 /ops 角色权限）
│   ├── api-server/                 # Fastify 5 业务中台与北向 OpenAPI
│   │   └── src/
│   │       ├── plugins/            # hmacAuth / rbacGuard / auditLogger / sseHub
│   │       ├── routes/v1/          # 对外标准 RESTful API (/api/v1/*)
│   │       └── routes/internal/    # 内部前端 API (/api/internal/gov/*, /ops/*, /events/stream)
│   ├── dispatch-worker/            # BullMQ 消费引擎
│   │   └── src/
│   │       ├── pipelines/          # 发前清洗、MNP路由、画像一步直投、冷静期延迟触发
│   │       ├── state-machine/      # 三级回落状态机 + Redis Lua 终态互斥锁 + 死号隔离检测
│   │       └── reporters/          # 异步回执回调（5次指数退避）+ 异步导出任务处理器
│   └── browser-agent/              # Mode 4 浏览器自动化 Worker
│       └── src/
│           ├── engine/             # Playwright 会话池、录屏、截图流、HITL 挂起/恢复控制器
│           ├── healing/            # DOM / Accessibility Tree 采集与 AI 选择器自愈建议生成器
│           └── scripts/            # 各外部后台确定性操作脚本（报备/批次上传/报表收割）
├── packages/
│   ├── shared-types/               # 单一事实来源：Zod Schema、DTO、UP 2.4 字节校验、70字计算器、错误码字典
│   ├── database/                   # Prisma Schema、AES-128-GCM 加密工具、HMAC-SHA256 盲索引、Seed 种子数据
│   └── channel-spi/                # 四模南向 ChannelDriver 接口 + Mock / 移动V2.1.21 / MCP / RPA 驱动实现
└── docs/                           # 架构图、OpenAPI 导出文件与压测报告
```

## 3. 安全加密规范与核心数据库建模（Prisma）

### 3.1 敏感数据加密与防篡改审计红线
1. **手机号与内容双列加密**：
   - `mobile_enc`：AES-128-GCM 随机 IV 加密存储（格式：`iv_hex:authTag_hex:cipher_hex`）。
   - `mobile_hash`：`HMAC-SHA256(pepper, mobile)` 盲索引，用于精准查询、去重、黑名单与 MNP 匹配，绝不明文落库。
   - `mobile_mask`：默认界面脱敏展示（如 `138****0001`）；导出明文必须经双人审批记录入库。
2. **只追加防篡改审计日志**：`sys_audit_logs` 表通过数据库角色权限收回 `UPDATE` 与 `DELETE`，所有登录、编发、审批、熔断、导出、通道切换与浏览器人工放行均通过中间件强制写入，留存周期 ≥180 天。

### 3.2 核心 `prisma/schema.prisma` 模型定义

```prisma
generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

enum UserRole {
  GOV_EDITOR    // 新闻中心编辑（仅编发与发测试组）
  GOV_REVIEWER  // 处室复审（不可审本人提交）
  GOV_APPROVER  // 分管领导终审（不可审本人提交或复审）
  OPS_ADMIN     // 星脉运维管理员
  SEC_ADMIN     // 安全保密员（白名单/明文导出复核/销毁）
  AUDITOR       // 审计员（只读审计日志与报表）
}

enum CarrierCode {
  CMCC // 中国移动
  CTCC // 中国电信
  CUCC // 中国联通
  CBN  // 中国广电 (192)
}

enum DriverMode {
  DIRECT_API     // Mode 1: 运营商直连协议 (移动V2.1.21 / 电信联通MaaP / 二期CMPP等)
  AGGREGATOR_API // Mode 2: 第三方聚合平台开放API
  MCP_CLIENT     // Mode 3: 标准 MCP over HTTP 驱动 (如梦网天慧阅信 MCP)
  BROWSER_RPA    // Mode 4: Playwright + HITL人工接管 + AI DOM自愈
}

enum MessageFormat {
  RCS_5G     // 5G消息 (GSMA UP 2.4)
  AIM_YUEXIN // 5G阅信 (AIM增强短信)
  VMS_VIDEO  // 视频短信 (5G视信)
  SMS_TEXT   // 传统短信 (<=70字锁)
}

enum FallbackMode {
  MODE_A // 日常经济高效型: 5G(60s) -> 阅信 -> 短信
  MODE_B // 重大宣传视觉增强型: 5G(60s) -> 阅信 -> 视频短信 -> 短信
  MODE_C // 突发警情极速兜底型: 5G(15s) -> 短信
}

enum UeLevel {
  L1_RCS
  L2_AIM
  L3_VMS
  L4_SMS
  UNKNOWN
}

enum IssueStatus {
  DRAFT
  TEST_VERIFIED
  PENDING_REVIEW
  PENDING_APPROVAL
  COOLING_DOWN   // 3-5分钟冷静期（可一键熔断）
  REVOKED        // 已熔断撤回
  DISPATCHING
  COMPLETED
  REJECTED
}

model Tenant {
  id              String   @id @default(cuid())
  code            String   @unique // 如 "zj_gat_news_2027"
  name            String   // "浙江省公安厅新闻中心"
  annualQuota     Int      @default(5880000)
  usedQuota       Int      @default(0)
  warnRatioYellow Float    @default(0.85)
  warnRatioRed    Float    @default(0.95)
  allowedDomains  String[] // ["gat.zj.gov.cn", "pasb.gat.zj.gov.cn"]
  createdAt       DateTime @default(now())
}

model SysUser {
  id           String   @id @default(cuid())
  tenantId     String
  username     String   @unique
  realName     String
  passwordHash String   // bcrypt/argon2
  role         UserRole
  mobileEnc    String
  mobileMask   String
  totpEnabled  Boolean  @default(true)
  isActive     Boolean  @default(true)
  createdAt    DateTime @default(now())
}

model SysIpWhitelist {
  id        String   @id @default(cuid())
  tenantId  String
  cidr      String   // 支持单IP或CIDR
  remark    String?
  enabled   Boolean  @default(true)
  createdAt DateTime @default(now())
}

// Append-Only 防篡改审计日志（留存 >=180 天）
model SysAuditLog {
  id           String   @id @default(cuid())
  tenantId     String
  userId       String?
  realName     String?
  module       String   // COMPOSE / APPROVAL / REPORT_EXPORT / CHANNEL / RPA_HITL / DESTROY
  action       String
  targetId     String?
  clientIp     String
  userAgent    String?
  durationMs   Int      @default(0)
  result       String   // SUCCESS / BLOCKED / FAILED
  detailJson   Json?
  createdAt    DateTime @default(now())

  @@index([tenantId, createdAt])
  @@index([module, action])
}

model Chatbot {
  id              String   @id @default(cuid())
  tenantId        String
  brandName       String   // "浙江省公安厅新闻中心"
  shortName       String?  // "平安时报"
  signature       String   // "【浙江省公安厅新闻中心】"
  logoUrl         String
  description     String
  homepageUrl     String
  servicePhone    String?
  menuJson        Json     // UP 2.4 3x4 固定菜单（入库前校验 <=25 Bytes）
  activeVersion   Int      @default(1)
  updatedAt       DateTime @updatedAt
}

model ChatbotCarrierBinding {
  id          String      @id @default(cuid())
  chatbotId   String
  carrier     CarrierCode
  chatbotUri  String      // 如 sip:106805719999@botplatform.rcs.chinamobile.com
  cspId       String?
  credEnc     String?     // AES加密存储 cspToken / appId+appKey
  auditStatus String      // PENDING / APPROVED / REJECTED
  rejectNote  String?
  updatedAt   DateTime    @updatedAt

  @@unique([chatbotId, carrier])
}

model NewsIssue {
  id                  String       @id @default(cuid())
  tenantId            String
  chatbotId           String
  issueNo             String       // 如 "2027-001"
  templateType        String       @default("COMMERCIAL") // COMMERCIAL / TEST (借鉴twise)
  title               String
  summary             String
  coverMediaUrl       String
  targetUrl           String       // 官方电子报原链
  shortUrl            String?      // 压缩后官方短链
  cardPayloadJson     Json         // UP 2.4 单/多卡片完整结构
  aimTemplateId       String?      // 绑定 5G 阅信模板ID
  vmsTemplateId       String?      // 绑定 视频短信模板ID
  fallbackMode        FallbackMode @default(MODE_A)
  smsFallbackText     String       // 硬约束 <=70字（含签名与短链）
  recipientGroupId    String
  targetCount         Int          @default(0)
  contentSha256       String       // 24小时防重复提交哈希（护栏5）
  precheckJson        Json         // 6项红绿灯自动体检结果快照（护栏6）
  testVerifiedAt      DateTime?    // 测试白名单核验时间（护栏1物理双锁）
  testVerifiedBy      String?
  editorId            String
  reviewerId          String?
  approverId          String?
  status              IssueStatus  @default(DRAFT)
  emergencyFastTrack  Boolean      @default(false) // 突发警情绿通跳过冷静期
  coolingUntil        DateTime?    // 3-5分钟冷静期截止时间（护栏4）
  scheduledAt         DateTime?
  createdAt           DateTime     @default(now())
  updatedAt           DateTime     @updatedAt

  @@unique([tenantId, issueNo])
  @@index([contentSha256, createdAt])
}

model IssueApproval {
  id          String   @id @default(cuid())
  issueId     String
  stage       String   // REVIEW (复审) / APPROVE (终审)
  operatorId  String
  decision    String   // APPROVED / REJECTED
  signCode    String?  // 电子签发单号
  comment     String?
  createdAt   DateTime @default(now())

  @@index([issueId])
}

model RecipientGroup {
  id        String   @id @default(cuid())
  tenantId  String
  name      String
  isTest    Boolean  @default(false) // true=内部测试白名单, false=全量发布组（护栏1物理隔离）
  totalCnt  Int      @default(0)
  createdAt DateTime @default(now())
}

model RecipientMember {
  id         String      @id @default(cuid())
  groupId    String
  mobileHash String
  mobileEnc  String
  mobileMask String
  carrier    CarrierCode
  createdAt  DateTime    @default(now())

  @@unique([groupId, mobileHash])
}

// 母单表（防重计费核心：同一母单 billCount 恒为 0 或 1）
model MsgParentTask {
  parentMsgId     String         @id // 全局唯一 UUID/Snowflake
  tenantId        String
  issueId         String
  batchId         String
  mobileHash      String
  mobileEnc       String
  mobileMask      String
  carrier         CarrierCode
  vendorBrand     String?        // 终端厂商（HUAWEI/XIAOMI/OPPO/VIVO/HONOR/APPLE，借鉴twise效果漏斗）
  fallbackMode    FallbackMode
  directRouteLvl  UeLevel        @default(UNKNOWN) // 一步直投命中等级
  finalChannel    MessageFormat?
  finalStatus     String         // PENDING / DELIVRD / EXCLUDED / FAILED
  isFallback      Boolean        @default(false)
  fallbackReason  String?
  excludeReason   String?        // EX_EMPTY / EX_STOP / EX_BLACK / EX_FMT
  billCount       Int            @default(0) // 终态成功置 1，其余为 0
  // 借鉴 twise.cn 传播效果漏斗指标
  aimParsed       Boolean        @default(false)
  aimParsedAt     DateTime?
  exposedPv       Int            @default(0)
  clickedPv       Int            @default(0)
  submitTime      DateTime       @default(now())
  deliverTime     DateTime?

  @@index([issueId, finalStatus])
  @@index([mobileHash, submitTime])
  @@index([submitTime])
}

// 子单尝试表（3秒全链路溯源 + 发送态/解析态解耦）
model MsgChildAttempt {
  id              String        @id @default(cuid())
  parentMsgId     String
  attemptNo       Int           // 1, 2, 3, 4
  channelFormat   MessageFormat
  driverMode      DriverMode
  channelConfigId String
  upstreamMsgId   String?
  sendStatus      String        // ACCEPTED / DELIVRD / FAILED / TIMEOUT
  parseStatus     String?       // 阅信专用：PENDING / PARSED / UNPARSED（借鉴twise）
  rawErrCode      String?
  stdErrCode      String?       // 归一化错误码
  deliverMs       Int?
  sentAt          DateTime      @default(now())
  receiptAt       DateTime?
  parsedAt        DateTime?

  @@index([parentMsgId])
  @@index([upstreamMsgId])
}

model UeCapabilityProfile {
  mobileHash         String   @id
  level              UeLevel  @default(UNKNOWN)
  vendorBrand        String?
  consecutiveRcsFail Int      @default(0)
  lastProbedAt       DateTime @default(now())
  updatedAt          DateTime @updatedAt
}

model DeadNumberQuarantine {
  mobileHash       String   @id
  mobileMask       String
  consecutiveFails Int      @default(0)
  lastErrCode      String
  status           String   @default("PENDING_REVIEW") // PENDING_REVIEW / PAUSED / RELEASED
  updatedAt        DateTime @updatedAt
}

model MnpRouting {
  mobileHash    String      @id
  origCarrier   CarrierCode
  targetCarrier CarrierCode
  updatedAt     DateTime    @updatedAt
}

model Blacklist {
  id         String   @id @default(cuid())
  tenantId   String
  mobileHash String
  scope      String   // GLOBAL / TENANT / CHATBOT
  source     String   // USER_TD / COMPLAINT / THIRD_PARTY
  createdAt  DateTime @default(now())

  @@unique([tenantId, mobileHash, scope])
}

model ChannelConfig {
  id               String          @id @default(cuid())
  name             String
  carrier          CarrierCode
  driverMode       DriverMode
  supportedFormats MessageFormat[]
  endpointUrl      String?
  credEnc          String?         // AES加密凭证
  maxTps           Int             @default(5000)
  weight           Int             @default(100)
  isBackup         Boolean         @default(false)
  enabled          Boolean         @default(true)
  healthy          Boolean         @default(true)
  lastRttMs        Int?
  updatedAt        DateTime        @updatedAt
}

model BrowserRpaJob {
  id              String   @id @default(cuid())
  channelConfigId String
  jobType         String   // CHATBOT_FILING / BATCH_SEND / RECEIPT_HARVEST
  refId           String?  // 关联 issueId 或 chatbotId
  status          String   // QUEUED / RUNNING / WAITING_HUMAN_INTERVENTION / DOM_HEALING / COMPLETED / FAILED
  hitlReason      String?  // CAPTCHA / 2FA / FINAL_SEND_CONFIRM
  latestSnapUrl   String?  // MinIO 实时截图 URL
  videoUrl        String?  // 全流程审计录屏 URL
  healingDiffJson Json?    // AI DOM 自愈建议（oldSelector vs newSelector）
  createdAt       DateTime @default(now())
  updatedAt       DateTime @updatedAt
}

model ShortLinkBatch {
  id         String   @id @default(cuid())
  issueId    String
  shortUrl   String   @unique
  targetUrl  String
  genCount   Int      @default(0)
  parsedCnt  Int      @default(0)
  expiresAt  DateTime
  createdAt  DateTime @default(now())
}

model ExportTask {
  id              String    @id @default(cuid())
  tenantId        String
  requesterId     String
  approverId      String?   // 明文导出双人审批人
  includePlain    Boolean   @default(false)
  filterJson      Json
  status          String    // PENDING_APPROVAL / PROCESSING / READY / EXPIRED
  fileUrl         String?
  fileSha256      String?
  expiresAt       DateTime? // 默认24小时自动失效
  createdAt       DateTime  @default(now())
}
```

## 4. 核心业务引擎确定性规范

### 4.1 三级智能回落与降本增效状态机

```mermaid
stateDiagram-v2
    [*] --> PRECHECK: "接收母单 (parentMsgId)"
    PRECHECK --> EXCLUDED: "黑名单 / 死号隔离池 / 格式非法"
    PRECHECK --> ROUTE_DIRECT: "画像 L2-L4 且距上次探测 < 30天 (一步直投)"
    PRECHECK --> SEND_RCS: "画像 L1 或 未知 / 满30天低频重探"

    SEND_RCS --> LOCK_DELIVRD: "回执 DELIVRD (UP2)"
    SEND_RCS --> EXCLUDED: "回执 EX_ABNORMAL (空/停/销/黑名单)"
    SEND_RCS --> FALLBACK_ROUTER: "回执 FB_TERM / FB_NET / 超时(60s或15s)"

    ROUTE_DIRECT --> SEND_AIM: "模式A/B 且画像 L2"
    ROUTE_DIRECT --> SEND_VMS: "模式B 且画像 L3"
    ROUTE_DIRECT --> SEND_SMS: "模式C 或画像 L4"

    FALLBACK_ROUTER --> SEND_AIM: "模式A/B 下一级为 5G阅信"
    FALLBACK_ROUTER --> SEND_VMS: "模式B 阅信失败转视频短信"
    FALLBACK_ROUTER --> SEND_SMS: "兜底传统短信 (<=70字硬锁)"

    SEND_AIM --> LOCK_DELIVRD: "回执 DELIVRD"
    SEND_AIM --> FALLBACK_ROUTER: "终端不支持解析 / 超时"
    SEND_VMS --> LOCK_DELIVRD: "回执 DELIVRD"
    SEND_VMS --> SEND_SMS: "视信失败 / 超时"
    SEND_SMS --> LOCK_DELIVRD: "回执 DELIVRD"
    SEND_SMS --> FINAL_FAILED: "最终失败"

    LOCK_DELIVRD --> [*]: "Redis Lua 终态锁 billCount=1，撤销后续定时器"
    EXCLUDED --> [*]: "计入非正常剔除，不计入分母"
    FINAL_FAILED --> [*]: "计入失败分母，留存全链路轨迹"
```

### 4.2 关键算法与防重计费控制（Redis Lua）

1. **终态互斥锁（防重计费核心）**：
   - Key：`lock:msg:final:{parentMsgId}`（TTL 72h）。
   - 逻辑：任意层级收到 `DELIVRD` 时执行原子 Lua 脚本——若当前值非 `DELIVRD`，则写入 `DELIVRD`、返回 `1`（允许更新 DB `billCount = 1` 并立即调用 `bullmqQueue.remove(fb_timer:{parentMsgId}:*)` 取消后续回落定时器）；若已是 `DELIVRD`，直接返回 `0` 丢弃重复终态，确保同一母单绝不双计费。
2. **三套场景模式参数**：
   - `MODE_A`（日常经济，默认）：`[RCS_5G (60s), AIM_YUEXIN (30s), SMS_TEXT]`
   - `MODE_B`（重大宣传）：`[RCS_5G (60s), AIM_YUEXIN (30s), VMS_VIDEO (45s), SMS_TEXT]`
   - `MODE_C`（突发警情）：`[RCS_5G (15s), SMS_TEXT]`
3. **四网异构错误码归一化字典**：

| 归一化动作 | 典型原生错误码示例 | 状态机动作 | 成功率口径处理 |
| :--- | :--- | :--- | :--- |
| `DELIVRD` | 移动 `DeliveredToTerminal`/`DeliveredToNetwork`、`DELIVRD`、`0` | 锁定终态 `billCount=1` | 计入成功分子 |
| `FB_TERM` | 移动 `SVC1000~`、`TERM_NO_RCS`、`USER_NOT_REG` | **0 延迟**触发下一级回落，更新画像缓存 | 母单等待回落终态 |
| `FB_NET` | `TIME_OUT`、`EXPIRED`、等待计时器超时 | 超时到达后触发下一级回落 | 母单等待回落终态 |
| `EX_ABNORMAL` | `MB:0066`、`INVALID_NUM`、`STOP`、`TD_USER`、`BLACKLIST` | **立即终止不回落**；连续 3 期自动入死号隔离池 | 计入非正常剔除（不入分母） |
| `RT_RETRY` | 移动 `SVC3000~`/`4000~`、`GW_DISCONN`、`FLOW_CTRL`、`503` | 毫秒级切至热备通道重试，**不盲目回落** | 若最终失败计入分母 |

### 4.3 政务发布“七道防误操作安全护栏”硬校验清单

| 护栏 | 名称 | 前后端确定性校验规则 |
| :--- | :--- | :--- |
| **护栏 1** | 测试组与全量组物理双锁 | `NewsIssue.testVerifiedAt === null` 时，API 硬拒绝提交全量审批，前端按钮置灰 |
| **护栏 2** | 强摘要弹窗 + 复核口令 | 终审签发接口强制要求 Body 携带 `confirmToken` 与 `expectedTargetCount` 精确匹配 |
| **护栏 3** | 编发与三审三校互斥锁死 | 后端强制校验 `operatorId !== issue.editorId` 且终审时 `operatorId !== issue.reviewerId` |
| **护栏 4** | 3–5 分钟冷静期一键熔断 | 终审通过默认写入 BullMQ 延迟任务（默认 300s，应急绿通可设为 0）；冷静期内 `POST /revoke` 立即撤销队列并标记 `REVOKED` |
| **护栏 5** | 24 小时 SHA-256 防重提交 | 计算 `SHA256(chatbotId + title + summary + targetUrl + recipientGroupId)` 写入 Redis `dedup:issue:{hash}`（TTL 86400s），命中直接报错 `409 Conflict` |
| **护栏 6** | 发前 6 项红绿灯自动体检 | ① URL HTTP 200 拨测 ② 域名命中 `Tenant.allowedDomains` ③ 敏感词库 0 命中 ④ UP 2.4 按钮/菜单 UTF-8 字节 ≤25 Bytes ⑤ 兜底 SMS（含签名+短链）≤70 字 ⑥ `usedQuota + targetCount <= annualQuota` |
| **护栏 7** | 最小权限隐藏高危配置 | `GOV_*` 角色仅允许访问 `/gov/*` 与 `/api/internal/gov/*`，访问 `/ops/*` 返回 403 |

## 5. 四模南向通道 SPI 与协议适配规范（`packages/channel-spi`）

### 5.1 统一 `ChannelDriver` 接口契约

```typescript
import type { CarrierCode, DriverMode, MessageFormat } from '@xingmai/shared-types';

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
  sendStatus: 'DELIVRD' | 'FAILED' | 'TIMEOUT';
  deliveredFormat?: MessageFormat;
  parseStatus?: 'PARSED' | 'UNPARSED'; // 5G阅信专用
  vendorBrand?: string;                // 终端厂商（用于效果漏斗）
  rawErrCode: string;
  stdErrCode: 'DELIVRD' | 'FB_TERM' | 'FB_NET' | 'EX_ABNORMAL' | 'RT_RETRY';
  receiptAt: Date;
}

export interface ChannelDriver {
  readonly driverId: string;
  readonly mode: DriverMode;
  readonly carrier: CarrierCode;
  readonly supportedFormats: MessageFormat[];

  checkCapability?(mobiles: string[], aimTemplateId?: string): Promise<Array<{ mobile: string; rcsSupported: boolean; aimSupported: boolean }>>;
  uploadMedia?(input: { fileName: string; mimeType: string; buffer: Buffer; sha256: string }): Promise<{ mediaUrl: string; thumbnailUrl?: string; tid: string }>;
  sendBatch(batch: UnifiedSendBatch): Promise<{ accepted: boolean; batchRef: string; msgIdMap: Record<string, string>; hitlJobId?: string }>;
  revokeMessage?(upstreamMsgId: string, mobile: string): Promise<boolean>;
  parseReceipt?(rawPayload: unknown): UnifiedReceipt[];
  pollReceipts?(batchRef: string): Promise<UnifiedReceipt[]>;
  healthCheck(): Promise<{ healthy: boolean; rttMs: number; detail?: string }>;
}
```

### 5.2 四模驱动具体实现要求
1. **Mode 1 (`DIRECT_API`)**：
   - **中国移动（严格对齐附件 V2.1.21）**：华东南接入域名 `https://hdn-csp-cgw.cmicmaap.com`；请求头 `Authorization: Basic BASE64(cspid:SHA256(cspToken+Date))`；群发路径 `/messaging/group/v1/outbound/{chatbotURI}/requests`（单批 ≤100 号码）；能力验证 `/ue/v2/capability/5gmsg/{chatbotURI}`；支持 `shortMessageSupported`、`multimediaMessageSupported`、`temporaryStoredTime` 字段及 `PUT .../status` 撤回接口。
   - **中国电信 / 中国联通**：实现联合 MaaP 规范（`appId`+`appKey` 缓存刷新 `accessToken`）；传统短信二期由 Go Worker 挂载 SMGP 3.0 / SGIP 1.2。
   - **中国广电（192）**：按 192 号段独立通道池配置，支持 MaaP 跨网互通（Mx/Ici/Izi）及聚合网关降级。
2. **Mode 2 (`AGGREGATOR_API`)**：标准 HTTP JSON 适配器，支持对接甘霖智讯等第三方短信/视信/5G 通道，通过配置化字段映射器归一化状态码。
3. **Mode 3 (`MCP_CLIENT`)**：基于 `@modelcontextprotocol/sdk` 实现标准 MCP over HTTP 客户端，支持直连梦网天慧阅信 MCP 服务（`https://ccms.zclick.cn:57263/mcp`），用于 5G 阅信模板创建、状态查询与厂商级效果复盘数据同步。
4. **Mode 4 (`BROWSER_RPA`)**：
   - `dispatch-worker` 识别目标通道为 `BROWSER_RPA` 时，自动聚合为批次 CSV/XLSX 交给 `apps/browser-agent`。
   - Playwright 全程开启 `recordVideo` 审计录屏；遇到滑块验证码（如 `twise.cn` 登录验证）、短信 2FA 或最终“点击全量发送”按钮时，自动挂起为 `WAITING_HUMAN_INTERVENTION`，截图推至 MinIO 并经 SSE 通知 `/ops/browser-console` 人工接管。
   - 元素选择器失效时，捕获精简 DOM/Accessibility Tree 交由 LLM 生成新选择器候选方案并存入 `healingDiffJson`，**必须经运维在界面点击“试跑验证并生效”后才更新脚本**，严禁无人工确认盲点发送。
5. **高仿真四网 Mock 驱动（MVP 演示核心）**：支持通过 `/api/internal/ops/sandbox` 实时调节各网模拟成功率、RCS 开通率、回执延迟（1s/5s/20s/超时）及单网故障注入，可在本地流畅演练 40,000 条并发发送与三级回落。

## 6. 双视角前端页面与北向 OpenAPI 契约

### 6.1 政务编发端 `/gov/*`（4 大极简页面）
- **`/gov/compose`（三步极简编发工作台）**：左侧 60% 表单（Step 1 一键克隆递增期号 → Step 2 仅改头图/导读/链接 + 模式 A/B/C 切换 + 70 字硬锁计数器 + AI 版式适配按钮 → Step 3 发送测试白名单核验与提交审批）；右侧 40% 固定 `<PhonePreviewer />`（切换 5G 卡片 / 5G 阅信 / 视频短信 / 传统短信 + 深浅色模式）；底部常驻 `<PrecheckBar />` 6 项红绿灯体检条。
- **`/gov/approvals`（三审三校待办与冷静期）**：展示待复审/终审列表 + 只读四态手机预览；强制互斥锁死本人审批；终审触发红边强摘要确认弹窗 + 复核口令；顶部实时显示 3–5 分钟冷静期倒计时横幅与红色“一键紧急撤回”按钮。
- **`/gov/reports`（融合报表与半年结算）**：顶部 4 张 KPI 卡（588 万配额 85%/95% 水位条、综合成功率 ≥98% 红线、5G 直达占比、智能降本节省条数）；主体为 **5G + 三级回落 + 厂商级解析/曝光/点击漏斗同表报表** + ECharts 趋势图；支持按手机号抽屉查看 `parentMsgId → childMsgId` 全链路时间轴，导出接入异步导出任务管理器（默认脱敏，明文走双人审批）。
- **`/gov/brand`（品牌与 3×4 菜单预览）**：展示【浙江省公安厅新闻中心】LOGO、签名、3×4 固定菜单手机交互原型与四网审核状态，支持提交变更申请。

### 6.2 星脉运维中台 `/ops/*`（5 大专业页面）
- **`/ops/monitor`**：四网独立速率卡片（目标 5,000/s）、RTT 延时、5s/10s/30s 回执时效 ECharts 图、主备一键切流 + 演示沙箱控制抽屉。
- **`/ops/channels`**：四模通道 CRUD 与权重配置、MNP 携号转网库导入、L1–L4 终端能力画像分布、连续 3 期死号隔离池复核释放。
- **`/ops/browser-console`**：浏览器 Agent 任务队列 + **HITL 人工接管工作区**（实时网页截图、验证码输入框、确认放行/中止按钮）+ **AI DOM 自愈对比审核卡** + 审计录屏回放。
- **`/ops/chatbot-filing`**：四网 Chatbot、菜单与签名并行报备进度追踪（支持一键触发 Mode 4 自动填报）。
- **`/ops/security`**：IP 白名单、2FA 策略、180 天+防篡改操作日志多维检索、合同终止“加密返还打包 + 不可逆销毁确认书生成”向导。

### 6.3 对外标准化 OpenAPI（`/api/v1/*`）与实时 SSE
- **鉴权头**：`X-App-Key`、`X-Timestamp`（±300s）、`X-Nonce`（5 分钟防重）、`X-Signature`（`HMAC-SHA256(METHOD\nPATH\nTS\nNONCE\nSHA256(BODY))`）。
- **7 个标准对外端点**：`POST /api/v1/auth/token`、`POST /api/v1/5gmsg/media/upload`、`POST /api/v1/5gmsg/send`、`POST /api/v1/5gmsg/report/query`、`POST {customerCallbackUrl}`（异步回执，失败退避重试 5 次）、`GET /api/v1/stats/query`、`POST /api/v1/stats/export`。
- **内部 SSE 事件流**：`GET /api/internal/events/stream`，推送 `ISSUE_COOLING_TICK`、`BATCH_PROGRESS`、`CARRIER_ALERT`、`RPA_HITL_REQUIRED`。

## 7. Antigravity 6 阶段可执行开发指令集（Copy-Paste Prompts）

在 Antigravity 中新建项目目录并放入本规范文件后，**严格按以下 6 个阶段顺序**逐段向 Antigravity 下发指令；每一阶段必须通过对应验收门禁（Gate）后再进入下一阶段。

### Phase 0：Monorepo 脚手架与本地基础设施
> **发给 Antigravity 的 Prompt**：
> 请严格按照本规范第 2 节初始化 `xingmai-5g-platform` Monorepo（pnpm + Turborepo + TypeScript strict）。创建 `docker-compose.yml`（包含 PostgreSQL 16、Redis 7、MinIO），并初始化 `apps/web-portal`（Next.js 15 + Tailwind + shadcn/ui + ECharts）、`apps/api-server`（Fastify 5）、`apps/dispatch-worker`、`apps/browser-agent` 以及 `packages/shared-types`、`packages/database`、`packages/channel-spi`。配置根 `package.json` 的 `dev`、`build`、`typecheck`、`test` 脚本。完成后运行 `pnpm install && pnpm typecheck` 确保零报错。

- **验收门禁 Gate 0**：`docker compose up -d` 正常启动三大中间件，`pnpm typecheck` 通过。

### Phase 1：共享契约、数据库 Schema 与加密/审计底座
> **发给 Antigravity 的 Prompt**：
> 按照本规范第 3 节实现 `packages/shared-types` 和 `packages/database`：
> 1. 在 `packages/shared-types` 中用 Zod 定义 UP 2.4 富媒体卡片 Schema、固定菜单校验函数（一级≤3、二级≤5、UTF-8 字节≤25 Bytes、父级互斥）、传统短信 70 字硬拦截计算器（含签名与短链）、四网归一化错误码枚举与北向 API DTO。
> 2. 在 `packages/database` 中写入第 3.2 节的完整 `prisma/schema.prisma`，实现 AES-128-GCM 加解密与 HMAC-SHA256 盲索引工具模块，以及 `seed.ts`（预置“浙江省公安厅新闻中心”租户、6 类 RBAC 测试账号、官方 Chatbot 与 3×4 菜单、2027-001 示例期次、内部测试白名单及 1,000 条四网模拟号码）。
> 3. 运行 Prisma 迁移、Seed 脚本，并为字节校验、70 字拦截与加解密编写 Vitest 单元测试。

- **验收门禁 Gate 1**：数据库表与种子数据成功初始化，核心校验函数单测 100% 通过。

### Phase 2：核心领域引擎（七道护栏 + 三级智能回落状态机）
> **发给 Antigravity 的 Prompt**：
> 按照本规范第 4 节实现 `apps/dispatch-worker`：
> 1. 实现“七道防误操作安全护栏”校验服务（测试组双锁、口令确认、三审三校互斥、3–5 分钟冷静期 BullMQ 延迟任务与一键撤回、24 小时 SHA-256 防重提交、6 项红绿灯体检）。
> 2. 实现三级智能回落状态机：包含发前黑名单/死号隔离池/MNP 路由、L1–L4 终端画像缓存“一步直投 + 30 天重探”、模式 A/B/C 路由表、BullMQ 回落超时定时器（60s/15s）、Redis Lua 终态互斥锁（确保 `billCount` 恒 ≤1），以及连续 3 期空停号自动入隔离池逻辑。
> 3. 编写完备的 Vitest 集成测试，覆盖：5G 直达、5G 超时转阅信、阅信失败转短信、双回执并发到达防重计数、空号不回落且剔除、冷静期一键熔断。

- **验收门禁 Gate 2**：所有状态机分支与并发防重锁 Vitest 测试 100% 绿灯通过。

### Phase 3：四模南向通道 SPI（高仿真 Mock + 移动 V2.1.21 + MCP + Playwright HITL）
> **发给 Antigravity 的 Prompt**：
> 按照本规范第 5 节实现 `packages/channel-spi` 与 `apps/browser-agent`：
> 1. 实现高仿真四网 Mock 驱动（支持动态配置四网成功率、RCS 开通率、厂商分布、回执延迟与断连故障注入），作为 MVP 演示默认通道。
> 2. 按《中国移动 5G 行业消息接入层接口规范 V2.1.21》实现 `CmccDirectDriver`（含 `Basic BASE64(cspid:SHA256(cspToken+Date))` 鉴权、群发分批≤100、能力验证 v2、撤回与状态报告解析），并预留电信/联通 `AccessToken` 驱动与广电 192 适配骨架。
> 3. 基于 `@modelcontextprotocol/sdk` 实现 `YuexinMcpDriver`（Mode 3，支持配置 MCP Server URL 与工具调用映射）。
> 4. 在 `apps/browser-agent` 中实现基于 Playwright 的 `BrowserRpaDriver`（Mode 4），包含批次 CSV 打包、全流程录屏、遇到验证码/确认弹窗时挂起为 `WAITING_HUMAN_INTERVENTION` 并上传截图等待人工指令恢复的完整闭环，以及 DOM 采集自愈接口骨架。

- **验收门禁 Gate 3**：Mock 驱动可模拟 40,000 条四网并发与三级回落；Playwright Worker 可成功演示“打开目标页 → 挂起等待人工接管 → 恢复执行 → 生成录屏”。

### Phase 4：后端业务 API、北向 OpenAPI 与安全中间件
> **发给 Antigravity 的 Prompt**：
> 按照本规范第 6.3 节实现 `apps/api-server`：
> 1. 实现 IP 白名单中间件、2FA 登录鉴权（测试环境提供固定演示动态码开关）、RBAC 路由隔离守卫、Append-Only 审计日志自动记录拦截器，以及对外 `/api/v1/*` 的 HMAC-SHA256 签名鉴权插件。
> 2. 实现 7 个标准对外 OpenAPI 端点（接入 `@fastify/swagger` 自动生成 `/docs` 文档）与全部内部端点（`/api/internal/gov/*`、`/api/internal/ops/*`、`/api/internal/ops/sandbox/*`）。
> 3. 实现 `GET /api/internal/events/stream` SSE 实时推送中心（推送冷静期倒计时、发送进度、通道告警与 RPA 人工接管事件）及异步导出任务管理器（生成带 SHA-256 摘要的 CSV/XLSX）。

- **验收门禁 Gate 4**：访问 `/docs` 可见完整 OpenAPI 3.0 文档；Supertest 覆盖鉴权拦截、三审三校互斥与融合报表公式验证。

### Phase 5：双视角前端工作台与演示沙箱联调
> **发给 Antigravity 的 Prompt**：
> 按照本规范第 2.1 节 Design Tokens 与第 6.1–6.2 节实现 `apps/web-portal`：
> 1. 先独立构建 `<PhonePreviewer />`（支持 5G 富媒体卡片 / 5G 阅信 / 视频短信 / 传统短信四态预览 + 深浅色切换 + 3×4 菜单交互）与 `<PrecheckBar />`（6 项自动体检红绿灯）。
> 2. 实现政务编发端 `/gov/*`（`G1` 三步极简编发工作台、`G2` 三审三校与冷静期一键熔断、`G3` 5G/回落/解析/曝光/点击同表融合报表与单号 3 秒溯源抽屉、`G4` 品牌与菜单预览）。
> 3. 实现星脉运维中台 `/ops/*`（`O1` 四网监控大屏、`O2` 四模通道/MNP/画像/死号隔离池、`O3` 浏览器 Agent 实时人工接管台与 DOM 自愈审核卡、`O4` 四网报备追踪、`O5` 安全审计与合同终止销毁向导）。
> 4. 在右上角加入测试环境专属 `<SandboxBar />`，支持一键演示“4 万条并发发送”“移动主通道故障秒切备线”“触发浏览器 Agent 滑块验证码人工接管”。全栈联调并跑通 `pnpm build`。

- **验收门禁 Gate 5**：使用不同角色账号登录，验证 `/gov` 与 `/ops` 物理隔离，完整走通一次《平安时报》编发→测试→三审三校→冷静期→四网模拟发送→三级回落→同表融合报表导出全流程，零控制台报错。
