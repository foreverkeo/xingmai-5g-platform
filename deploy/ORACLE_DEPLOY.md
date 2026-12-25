# Oracle 云主机一键部署指南（`xm5g.foreverkeo.com`）

本部署套件专为 **Oracle Cloud ARM64（Ampere A1）与 AMD64** 双架构设计，并与您现有同机运行的 `3d.foreverkeo.com` / `music.foreverkeo.com`（**Docker `caddy` 容器**或宿主机 systemd Caddy + Cloudflare）**完全隔离、零端口冲突**：

- 所有中间件（PostgreSQL 16、Redis 7、SeaweedFS S3 对象存储）及前后端服务均只运行在内部 Docker 网络 `xingmai_prod_net`；
- 统一 Nginx 网关 `xm5g-gateway` 在容器内网监听 **`xm5g-gateway:8085`**（供 Docker `caddy` 同网段反代），同时在宿主机仅绑定回环端口 **`127.0.0.1:18085`**（供宿主机 Caddy 或本机健康检查）；
- 部署脚本自动适配 Docker `caddy` 容器（接入网络 + 原位追加配置 + 校验热重载/inode 变更自动重启）与宿主机 systemd Caddy，SSE 实时流已配置 `flush_interval -1` 与 `proxy_buffering off`。

---

## 3 步快速上线

### 第 1 步：在 Cloudflare 添加 DNS 记录（先灰云，签完证书再橙云）
在 Cloudflare 域名 `foreverkeo.com` 下新增记录：

| 类型 | 名称 | 内容 | 代理状态 |
| :--- | :--- | :--- | :--- |
| `A` | `XM5G`（即 `xm5g.foreverkeo.com`） | `<Oracle 云主机公网 IP>` | **先选「仅 DNS（灰云）」**，HTTPS 正常打开后再切回「已代理（橙云）」 |

> - 首次签发 Let's Encrypt 证书时建议保持 **灰云**，避免 Cloudflare 橙云拦截 ACME 验证造成 525 死锁；切回橙云后 SSL/TLS 加密模式保持 **Full** 或 **Full (Strict)**。
> - 如希望橙云状态下新增任何 `*.foreverkeo.com` 子域名都能秒过 HTTPS，可在 Cloudflare 申请 15 年有效期 **Origin CA 通配符证书（`*.foreverkeo.com`）** 挂载进 Caddy。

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
6. 等待本机 `http://127.0.0.1:18085/health` 健康检查通过；
7. **自动检测并配置 Caddy**：
   - 优先检测运行中的 Docker `caddy` 容器（可通过 `XM5G_CADDY_CONTAINER` 指定容器名）：自动将 `caddy` 接入 `xm5g-gateway` 所在网络、以 **原位追加（保持 inode 不变）** 写入 `reverse_proxy xm5g-gateway:8085`、`caddy validate` 校验通过后热重载（失败自动原位回滚；若检测到单文件挂载 inode 变更则自动 `docker restart`）；
   - 未检测到 Docker `caddy` 容器时，自动回退宿主机 `/etc/caddy/Caddyfile`（反代 `127.0.0.1:18085`）；
8. **端到端 HTTPS + SNI 校验**：直接通过 `--resolve xm5g.foreverkeo.com:443:127.0.0.1` 请求 `https://xm5g.foreverkeo.com/health` 并区分受信任证书 / 自签证书 / 失败状态；若失败自动打印最近 20 行 Caddy 日志辅助排查。

> **若自动定位不到 Caddyfile 挂载路径**，请参考 [`deploy/Caddyfile.xm5g`](./Caddyfile.xm5g) 手动将配置追加到实际生效的 Caddyfile 并执行 reload。

### 第 3 步：打开浏览器验收
- 平台工作台：`https://xm5g.foreverkeo.com`
- 北向 OpenAPI 3.0 Swagger 文档：`https://xm5g.foreverkeo.com/docs`
- 统一演示密码：`Xingmai@2027` · 演示 2FA 动态码：`202700`
- 6 类账号：`editor_zhang`、`reviewer_chen`、`approver_wang`、`ops_li`、`sec_zhao`、`auditor_sun`

---

## 常见问题（Cloudflare 525 / Docker Caddy 最佳实践）

1. **Cloudflare 525（SSL handshake failed）怎么解决？**
   - 原因通常有两个：`xm5g.foreverkeo.com` 尚未加载进实际监听 443 的 Caddy，或者 Cloudflare 开启橙云代理拦住了 Caddy 首次申请 Let's Encrypt 证书。
   - **快速解法**：确认 DNS 先切为 **灰云（仅 DNS）** → 确认 `docker exec caddy grep -n xm5g /etc/caddy/Caddyfile` 已有配置并 reload → 刷新 `https://xm5g.foreverkeo.com` 拿到证书后再切回橙云。
   - **根治方案**：在 Cloudflare 后台签发 **Origin CA 通配符证书（`*.foreverkeo.com`）** 挂载进 Caddy（或使用带 `caddy-dns/cloudflare` 插件的镜像走 DNS-01）。
2. **统一共享 Docker 反代网络**
   - 建议创建一个公开命名的外部网络（如 `proxy_net`）并固定挂载 `caddy`；后续所有新项目只把入口容器加入 `proxy_net`，数据库/Redis 留在私有网，避免容器重建后断网。
3. **Caddy 改为“目录挂载 + 分文件 `import`”**
   - 避免使用单文件挂载 `Caddyfile:/etc/caddy/Caddyfile`（`vim` / `sed -i` 会替换 inode，导致容器内仍是旧文件、`caddy reload` 报 `config is unchanged`）。
   - 推荐挂载整个目录 `/opt/caddy/conf:/etc/caddy`，在主 `Caddyfile` 末尾写 `import /etc/caddy/sites/*.caddy`，每个项目独立维护一个 `.caddy` 文件，增删改互不干扰。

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
