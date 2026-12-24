# Oracle 云主机一键部署指南（`xm5g.foreverkeo.com`）

本部署套件专为 **Oracle Cloud ARM64（Ampere A1）与 AMD64** 双架构设计，并与您现有同机运行的 `3d.foreverkeo.com` / `music.foreverkeo.com`（Caddy + Cloudflare）**完全隔离、零端口冲突**：

- 所有中间件（PostgreSQL 16、Redis 7、SeaweedFS S3 对象存储）及前后端服务均只运行在内部 Docker 网络 `xingmai_prod_net`；
- 仅由统一 Nginx 网关 `xm5g-gateway` 绑定宿主机回环端口 **`127.0.0.1:18085`**；
- 宿主机 Caddy 将 `xm5g.foreverkeo.com` 反代到 `127.0.0.1:18085`（SSE 实时流已配置 `flush_interval -1` 与 `proxy_buffering off`）。

---

## 3 步快速上线

### 第 1 步：在 Cloudflare 添加 DNS 记录
在 Cloudflare 域名 `foreverkeo.com` 下新增记录：

| 类型 | 名称 | 内容 | 代理状态 |
| :--- | :--- | :--- | :--- |
| `A` | `XM5G`（即 `xm5g.foreverkeo.com`） | `<Oracle 云主机公网 IP>` | 已代理（橙云）或仅 DNS（灰云） |

> 建议 SSL/TLS 加密模式保持与 `3d.foreverkeo.com` 一致（**Full** 或 **Full (Strict)**）。

### 第 2 步：SSH 登录 Oracle 云主机并执行一行命令

```bash
curl -fsSL https://raw.githubusercontent.com/foreverkeo/xingmai-5g-platform/main/deploy/oracle-deploy.sh | sudo bash
```

脚本会自动完成：
1. 检测架构（`aarch64` / `x86_64`），若内存 `<4GB` 自动配置 2GB Swap；
2. 自动安装 `git`、`docker` 与 `docker compose`（如已安装则跳过）；
3. 拉取仓库至 `/opt/xingmai-5g-platform`；
4. 自动生成随机强密钥 `.env.prod`（含符合 AES-128-GCM 规范的 32 位 hex `AES_KEY_HEX`；重复执行不会覆盖已有密钥）；
5. 构建多架构镜像（内置 Chromium + Noto CJK 中文字体）并启动全部 7 个容器，自动完成数据库建表、防篡改审计触发器安装与种子数据初始化；
6. 自动备份 `/etc/caddy/Caddyfile`、追加 `xm5g.foreverkeo.com` 配置、`caddy validate` 校验通过后执行 `systemctl reload caddy` 平滑热重载（若失败自动回滚）。

> **若您的 Caddyfile 不在 `/etc/caddy/Caddyfile`**，请手动将 [`deploy/Caddyfile.xm5g`](./Caddyfile.xm5g) 的内容追加到您的 Caddy 配置后 reload。

### 第 3 步：打开浏览器验收
- 平台工作台：`https://xm5g.foreverkeo.com`
- 北向 OpenAPI 3.0 Swagger 文档：`https://xm5g.foreverkeo.com/docs`
- 统一演示密码：`Xingmai@2027` · 演示 2FA 动态码：`202700`
- 6 类账号：`editor_zhang`、`reviewer_chen`、`approver_wang`、`ops_li`、`sec_zhao`、`auditor_sun`

---

## 常用运维命令

所有命令均在 `/opt/xingmai-5g-platform` 下执行：

```bash
# 查看容器状态
docker compose -f docker-compose.prod.yml --env-file .env.prod ps

# 查看 API / 网关实时日志
docker compose -f docker-compose.prod.yml --env-file .env.prod logs -f api-server gateway

# 拉取 GitHub 最新代码并平滑重建升级（自动保留数据库与 .env.prod）
sudo bash deploy/oracle-deploy.sh

# 备份 PostgreSQL 数据库
docker exec xm5g-postgres pg_dump -U xingmai xingmai_5g | gzip > backup-$(date +%Y%m%d).sql.gz

# 修改配置（例如正式上线时关闭演示沙箱 DEMO_MODE=false）
vim .env.prod
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d api-server web-portal
```

## 安全提醒
- 请务必离线备份 `/opt/xingmai-5g-platform/.env.prod` 中的 `AES_KEY_HEX` 与 `HMAC_PEPPER`，丢失后数据库内既有加密手机号将无法解密还原。
- 正式对外交付时，建议将 `.env.prod` 中 `DEMO_MODE` 改为 `false` 并更换 `NORTHBOUND_APP_SECRET`、`DEMO_2FA_CODE`。
- 如需让 `xm5g-gateway` 使用其他本机端口（例如 `18085` 已被占用），在运行脚本前指定 `XM5G_HOST_PORT=18086` 即可。
