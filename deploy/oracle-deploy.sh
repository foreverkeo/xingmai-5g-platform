#!/usr/bin/env bash
set -euo pipefail

DOMAIN="${XM5G_DOMAIN:-xm5g.foreverkeo.com}"
HOST_PORT="${XM5G_HOST_PORT:-18085}"
REPO_URL="${XM5G_REPO_URL:-https://github.com/foreverkeo/xingmai-5g-platform.git}"
DEFAULT_APP_DIR="/opt/xingmai-5g-platform"

echo "================================================================"
echo "  星脉 5G 消息融合云通信平台 · Oracle 云主机一键部署脚本"
echo "  目标域名: https://${DOMAIN}  |  本机网关端口: 127.0.0.1:${HOST_PORT}"
echo "================================================================"

if [ "$(id -u)" -ne 0 ]; then
  echo "[ERROR] 请使用 root 或 sudo 运行本脚本，例如：sudo bash deploy/oracle-deploy.sh"
  exit 1
fi

ARCH="$(uname -m)"
echo "[1/7] 检测到系统架构: ${ARCH}"

# 内存不足 4GB 且无 Swap 时自动添加 2GB Swap，防止 Next.js 生产构建 OOM
MEM_MB="$(free -m | awk '/^Mem:/ {print $2}')"
SWAP_MB="$(free -m | awk '/^Swap:/ {print $2}')"
if [ "${MEM_MB}" -lt 4096 ] && [ "${SWAP_MB}" -lt 1024 ]; then
  echo "[1/7] 物理内存 ${MEM_MB}MB < 4096MB，正在创建 2GB Swap 文件..."
  if [ ! -f /swapfile ]; then
    (fallocate -l 2G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=2048 status=none)
    chmod 600 /swapfile
    mkswap /swapfile >/dev/null
    swapon /swapfile
    grep -q '/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  fi
fi

# 检查并安装 git
if ! command -v git >/dev/null 2>&1; then
  echo "[2/7] 正在安装 git..."
  if command -v apt-get >/dev/null 2>&1; then
    apt-get update && apt-get install -y git curl openssl
  elif command -v dnf >/dev/null 2>&1; then
    dnf install -y git curl openssl
  fi
fi

# 检查并安装 Docker + Compose 插件
if ! command -v docker >/dev/null 2>&1; then
  echo "[2/7] 未检测到 Docker，正在通过官方脚本安装..."
  curl -fsSL https://get.docker.com | sh
  systemctl enable --now docker
fi

if ! docker compose version >/dev/null 2>&1; then
  echo "[2/7] 未检测到 docker compose 插件，正在尝试安装..."
  if command -v apt-get >/dev/null 2>&1; then
    apt-get update && apt-get install -y docker-compose-plugin
  else
    echo "[ERROR] 请先安装 docker compose v2 插件后重试。"
    exit 1
  fi
fi

# 确定项目目录（若当前就在仓库根目录则原地部署，否则克隆/更新到 /opt/xingmai-5g-platform）
if [ -f "./docker-compose.prod.yml" ] && [ -f "./Dockerfile" ]; then
  APP_DIR="$(pwd)"
  echo "[3/7] 使用当前仓库目录: ${APP_DIR}"
  if [ -d "${APP_DIR}/.git" ] && [ "${XM5G_SKIP_PULL:-0}" != "1" ]; then
    git -C "${APP_DIR}" pull --ff-only || echo "[WARN] git pull 跳过（可能存在本地修改）"
  fi
else
  APP_DIR="${DEFAULT_APP_DIR}"
  if [ -d "${APP_DIR}/.git" ]; then
    echo "[3/7] 更新已有仓库: ${APP_DIR}"
    git -C "${APP_DIR}" fetch origin main
    git -C "${APP_DIR}" checkout main
    git -C "${APP_DIR}" pull --ff-only origin main
  else
    echo "[3/7] 克隆仓库至: ${APP_DIR}"
    git clone --depth 1 "${REPO_URL}" "${APP_DIR}"
  fi
fi

cd "${APP_DIR}"

# 生成 .env.prod（仅在不存在时生成，绝不覆盖既有密钥保护加密数据）
ENV_FILE="${APP_DIR}/.env.prod"
if [ ! -f "${ENV_FILE}" ]; then
  echo "[4/7] 首次部署，正在自动生成随机强密钥 ${ENV_FILE} ..."
  PG_PASS="$(openssl rand -hex 16)"
  AES_KEY="$(openssl rand -hex 16)" # 严格 16 字节 = 32 hex chars (AES-128-GCM)
  PEPPER="$(openssl rand -hex 24)"
  JWT_SEC="$(openssl rand -hex 32)"
  APP_SEC="$(openssl rand -hex 16)"

  cat > "${ENV_FILE}" <<EOF
# 星脉 5G 消息融合云通信平台 — 生产环境变量（请妥善备份，切勿提交到 Git）
PUBLIC_BASE_URL=https://${DOMAIN}
XM5G_HOST_PORT=${HOST_PORT}

# 数据库密码（由脚本随机生成）
POSTGRES_PASSWORD=${PG_PASS}

# 核心加密与会话密钥（AES_KEY_HEX 必须保持 32 位十六进制字符 = 16 字节）
AES_KEY_HEX=${AES_KEY}
HMAC_PEPPER=${PEPPER}
JWT_SECRET=${JWT_SEC}

# 演示沙箱开关（上线对外演示时保留 true；正式生产可设为 false 并置空 DEMO_2FA_CODE）
DEMO_MODE=true
DEMO_2FA_CODE=202700

# 北向 OpenAPI /api/v1/* 默认鉴权凭据
NORTHBOUND_APP_KEY=xm_zj_gat_2027
NORTHBOUND_APP_SECRET=xm_${APP_SEC}
EOF
  chmod 600 "${ENV_FILE}"
else
  echo "[4/7] 检测到已有 ${ENV_FILE}，保留原密钥与配置。"
fi

# 检查宿主机端口是否被其他非本栈进程占用
if command -v ss >/dev/null 2>&1; then
  if ss -tlnp 2>/dev/null | grep -q ":${HOST_PORT} "; then
    echo "[INFO] 检测到 ${HOST_PORT} 端口已监听（如系本栈旧容器属正常热更新）。"
  fi
fi

echo "[5/7] 正在构建多架构镜像并启动全部容器（首次构建约 3–6 分钟，请耐心等待）..."
docker compose -f docker-compose.prod.yml --env-file "${ENV_FILE}" up -d --build

echo "[6/7] 正在等待网关健康检查 http://127.0.0.1:${HOST_PORT}/health ..."
HEALTH_OK=0
for i in $(seq 1 40); do
  if curl -fsS --max-time 3 "http://127.0.0.1:${HOST_PORT}/health" >/dev/null 2>&1; then
    HEALTH_OK=1
    break
  fi
  sleep 3
done

if [ "${HEALTH_OK}" -ne 1 ]; then
  echo "[ERROR] 网关健康检查超时，请执行以下命令排查日志："
  echo "  cd ${APP_DIR} && docker compose -f docker-compose.prod.yml --env-file .env.prod logs --tail=80"
  exit 1
fi
echo "[6/7] 网关健康检查通过！"

# 自动配置宿主机 Caddy（如存在 /etc/caddy/Caddyfile）
CADDYFILE="/etc/caddy/Caddyfile"
if [ -f "${CADDYFILE}" ]; then
  if grep -qi "${DOMAIN}" "${CADDYFILE}"; then
    echo "[7/7] ${CADDYFILE} 已包含 ${DOMAIN}，跳过追加。"
  else
    BACKUP="${CADDYFILE}.bak.$(date +%Y%m%d%H%M%S)"
    cp "${CADDYFILE}" "${BACKUP}"
    echo "[7/7] 已备份 Caddyfile 至 ${BACKUP}，正在追加 ${DOMAIN} 反代配置..."
    cat >> "${CADDYFILE}" <<EOF

# === 星脉 5G 消息融合云通信平台 (auto-added by oracle-deploy.sh) ===
${DOMAIN} {
    encode zstd gzip

    @sse path /api/internal/events/stream*
    handle @sse {
        reverse_proxy 127.0.0.1:${HOST_PORT} {
            flush_interval -1
        }
    }

    handle {
        reverse_proxy 127.0.0.1:${HOST_PORT}
    }
}
EOF
    if command -v caddy >/dev/null 2>&1; then
      if caddy validate --config "${CADDYFILE}" --adapter caddyfile; then
        systemctl reload caddy || systemctl restart caddy
        echo "[7/7] Caddy 配置校验通过并已平滑热重载！"
      else
        echo "[ERROR] Caddy 配置校验失败，正在自动回滚 ${BACKUP} ..."
        cp "${BACKUP}" "${CADDYFILE}"
        echo "请手动检查 deploy/Caddyfile.xm5g 并合并至 ${CADDYFILE}。"
      fi
    else
      echo "[WARN] 未找到 caddy 命令，已写入配置，请手动 reload Caddy。"
    fi
  fi
else
  echo "[7/7] 未检测到 /etc/caddy/Caddyfile。若使用其它路径或面板，请参考 deploy/Caddyfile.xm5g 手动添加反代至 127.0.0.1:${HOST_PORT}。"
fi

echo ""
echo "================================================================"
echo "  部署成功！上线信息："
echo "  - 平台地址:      https://${DOMAIN}"
echo "  - OpenAPI 文档:  https://${DOMAIN}/docs"
echo "  - 健康检查:      http://127.0.0.1:${HOST_PORT}/health"
echo "  - 部署目录:      ${APP_DIR}"
echo "  - 密钥文件:      ${ENV_FILE}（务必离线备份）"
echo "----------------------------------------------------------------"
echo "  Cloudflare DNS 配置提示（若尚未添加）："
echo "  类型: A | 名称: XM5G | 内容: <您的 Oracle 云主机公网 IP>"
echo "  SSL/TLS 加密模式: Full 或 Full (Strict)"
echo "----------------------------------------------------------------"
echo "  演示账号（统一密码 Xingmai@2027，2FA 动态码 202700）："
echo "  editor_zhang / reviewer_chen / approver_wang / ops_li / sec_zhao / auditor_sun"
echo "================================================================"
