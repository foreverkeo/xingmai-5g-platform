# 星脉 5G 消息融合云通信平台（Xingmai 5G Platform）

面向政务融媒（首期服务 **2027 年浙江省公安厅新闻中心《平安时报》5G 消息服务项目**）的一体化 5G 消息融合云通信平台，内置 `tenant_id` 多租户扩展能力。

完整工程规范见 [`docs/ENGINEERING_SPEC.md`](./docs/ENGINEERING_SPEC.md)。

## 核心特性

- **四网全覆盖与三级智能回落**：覆盖中国移动 / 中国电信 / 中国联通 / 中国广电（192 号段与 MNP 携号转网），支持 `MODE_A`（5G 60s → 阅信 → 短信）、`MODE_B`（5G 60s → 阅信 → 视频短信 → 短信）、`MODE_C`（突发警情 5G 15s → 短信），结合终端 L1–L4 能力画像“一步直投 + 30 天低频重探”。
- **Redis Lua 终态互斥锁**：确保同一母单 `billCount` 恒为 0 或 1，绝不重复计费；剔除非正常状态号码（空/停/销/黑名单），连续 3 期自动进入死号隔离池。
- **七道政务防误操作安全护栏**：测试组物理双锁、强摘要确认与复核口令、三审三校互斥锁死、3–5 分钟冷静期一键熔断、24 小时 SHA-256 防重提交、发前 6 项红绿灯体检、`/gov` 与 `/ops` 最小权限物理隔离。
- **四模南向通道 SPI（`packages/channel-spi`）**：
  1. `DIRECT_API`：中国移动 V2.1.21 直连驱动、电信/联通联合 MaaP 驱动、广电 192 适配骨架
  2. `AGGREGATOR_API`：标准 HTTP JSON 第三方聚合平台驱动
  3. `MCP_CLIENT`：基于 `@modelcontextprotocol/sdk` 的梦网天慧阅信 MCP 驱动
  4. `BROWSER_RPA`：Playwright 人机协同（HITL）自动化执行器，全程审计录屏、遇验证码/高危确认自动挂起等待人工接管，并支持 AI DOM 自愈对比审核
- **双视角工作台（`apps/web-portal`）**：
  - 政务编发端 `/gov/*`：三步极简编发、三审三校与冷静期熔断、5G/回落/解析/曝光/点击同表融合报表与单号 3 秒溯源、品牌与 3×4 菜单预览
  - 星脉运维中台 `/ops/*`：四网监控与切流、四模通道/MNP/画像/死号隔离池、浏览器 Agent 实时人工接管台、四网报备追踪、安全审计与合同终止销毁向导
- **安全与审计合规**：手机号 AES-128-GCM 加密 + HMAC-SHA256 盲索引 + 脱敏展示三列存储；数据库触发器强制 `SysAuditLog` 只追加防篡改（留存 ≥180 天）。

## Monorepo 结构

```text
xingmai-5g-platform/
├── docker-compose.yml        # PostgreSQL 16 + Redis 7 + MinIO
├── apps/
│   ├── web-portal/           # Next.js 15 双视角前端（:3000）
│   ├── api-server/           # Fastify 5 业务中台与北向 OpenAPI（:4000, /docs）
│   ├── dispatch-worker/      # 七道护栏 + 三级智能回落状态机 + BullMQ 队列引擎
│   └── browser-agent/        # Mode 4 Playwright HITL 浏览器自动化 Worker
├── packages/
│   ├── shared-types/         # Zod Schema、UP 2.4 25B 校验、70 字锁、四网错误码字典
│   ├── database/             # Prisma Schema（20 模型）、AES-128-GCM、Seed 种子数据
│   └── channel-spi/          # ChannelDriver 契约与四模南向驱动实现（含高仿真四网 Mock）
└── docs/
    ├── ENGINEERING_SPEC.md   # 完整主工程规范
    └── openapi.yaml          # 自动导出的北向 OpenAPI 3.0 契约
```

## 快速启动

```bash
cp .env.example .env
docker compose up -d
pnpm install
pnpm db:generate
pnpm db:push
pnpm db:seed
pnpm typecheck
pnpm test
pnpm build
```

## Oracle 云主机一键部署（`xm5g.foreverkeo.com`）

兼容 ARM64 (Ampere A1) 与 AMD64，自动适配 Docker `caddy` 容器（同网段 `xm5g-gateway:8085`）与宿主机 systemd Caddy（`127.0.0.1:18085`）：

```bash
curl -fsSL https://raw.githubusercontent.com/foreverkeo/xingmai-5g-platform/main/deploy/oracle-deploy.sh | sudo bash
```

完整 3 步上线与运维指南见 [`deploy/ORACLE_DEPLOY.md`](./deploy/ORACLE_DEPLOY.md)。

### 演示账号（统一密码：`Xingmai@2027`，演示 2FA 动态码：`202700`）

| 用户名 | 角色 | 可访问端 | 说明 |
| :--- | :--- | :--- | :--- |
| `editor_zhang` | `GOV_EDITOR` | `/gov/*` | 新闻中心编辑 |
| `reviewer_chen` | `GOV_REVIEWER` | `/gov/*` | 处室复审 |
| `approver_wang` | `GOV_APPROVER` | `/gov/*` | 分管领导终审 |
| `ops_li` | `OPS_ADMIN` | `/ops/*` | 星脉运维管理员 |
| `sec_zhao` | `SEC_ADMIN` | `/ops/*` | 安全保密员 |
| `auditor_sun` | `AUDITOR` | `/gov/reports`, `/ops/security` | 审计员（只读） |
