#!/usr/bin/env bash
# remote-install.sh —— 在服务器上装恐怖副本生成器（由 deploy.mjs 通过 ssh 调用）
#
# 参数：<域名> <代码目录> <静态目录> <服务名> <端口> [cert|skip-cert]
# 幂等：重复跑不会重复插入 nginx 配置，也不会覆盖已存在的 .env。
#
# 关键点：
#   - nginx 配置装之前一定先备份现有同名文件，失败要能退回去
#   - .env 只创建一次；之后 key 只能在服务器上改，部署不会覆盖它
#   - 证书用 webroot（与 zhinuan/muse 同一套），不用 --nginx，避免 certbot 改我们的配置
set -euo pipefail

DOMAIN="${1:?域名缺失}"
SRV_DIR="${2:?代码目录缺失}"
WEB_DIR="${3:?静态目录缺失}"
SERVICE="${4:?服务名缺失}"
PORT="${5:?端口缺失}"
CERT_MODE="${6:-cert}"

STAGE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ACME_WEBROOT=/var/www/letsencrypt

say() { printf '%s\n' "$*"; }

# ── 1. 代码目录 ────────────────────────────────────────────────────────
say "-- [1/6] 代码与静态文件"
sudo install -d -o www-data -g www-data -m 0755 "$SRV_DIR" "$SRV_DIR/server" "$SRV_DIR/public"
sudo install -d -o www-data -g www-data -m 0755 "$WEB_DIR"

# 旧文件先清掉，避免删掉的模块残留在服务器上（清单永远等于本次上传的内容）
sudo find "$SRV_DIR/server" -maxdepth 1 -type f -name '*.mjs' -delete
sudo find "$SRV_DIR/public" -maxdepth 1 -type f -delete

sudo cp "$STAGE"/server/*.mjs "$SRV_DIR/server/"
sudo cp "$STAGE"/public/*    "$SRV_DIR/public/"
sudo chown -R www-data:www-data "$SRV_DIR/server" "$SRV_DIR/public"
sudo chmod 0644 "$SRV_DIR"/server/*.mjs "$SRV_DIR"/public/*

# 静态走 nginx 直出更快，但服务本身也能返回它们（本地调试时用）。
# 这里把 public 也放到 web 根下：nginx 配置里静态直接 alias，API 才进反代。
sudo cp -r "$STAGE"/public/. "$WEB_DIR"/
sudo chown -R www-data:www-data "$WEB_DIR"
say "   ✓ $SRV_DIR/server（$(ls -1 "$STAGE"/server/*.mjs | wc -l) 个模块）+ $WEB_DIR"

# ── 2. 环境文件（只建一次）─────────────────────────────────────────────
say "-- [2/6] 环境文件 /etc/horror/horror.env"
sudo install -d -m 0750 -o root -g www-data /etc/horror
if sudo test -f /etc/horror/horror.env; then
  say "   已存在，保留原值（要改 key 就在这里改）"
else
  # 默认从加一件那条通道借 LLM 配置：同一台机器、同一份 key，不重复维护
  LLM_KEY_VAL=""
  LLM_BASE_VAL="https://api.deepseek.com/v1"
  LLM_MODEL_VAL="deepseek-chat"
  if sudo test -f /etc/jiayijian/advice.env; then
    LLM_KEY_VAL=$(sudo sed -n 's/^LLM_KEY=//p'    /etc/jiayijian/advice.env | head -1)
    LLM_BASE_VAL=$(sudo sed -n 's/^LLM_BASE_URL=//p' /etc/jiayijian/advice.env | head -1)
    LLM_MODEL_VAL=$(sudo sed -n 's/^LLM_MODEL=//p'  /etc/jiayijian/advice.env | head -1)
    [ -z "$LLM_BASE_VAL" ]  && LLM_BASE_VAL="https://api.deepseek.com/v1"
    [ -z "$LLM_MODEL_VAL" ] && LLM_MODEL_VAL="deepseek-chat"
  fi
  sudo tee /etc/horror/horror.env >/dev/null <<EOF
# 恐怖副本生成器 —— 由 deploy.mjs 首次创建，之后部署不会覆盖
LLM_KEY=${LLM_KEY_VAL}
LLM_BASE_URL=${LLM_BASE_VAL}
LLM_MODEL=${LLM_MODEL_VAL}
# 每日总生成次数（一次约 3000 token，别开太大）
DAILY_CAP=200
# 每 IP 每小时次数
RATE_PER_IP=20
# 单次生成的最大输出 token
MAX_TOKENS=3200
TEMPERATURE=0.85
EOF
  sudo chown root:www-data /etc/horror/horror.env
  sudo chmod 0640 /etc/horror/horror.env
  if [ -n "$LLM_KEY_VAL" ]; then
    say "   ✓ 已创建，并沿用了加一件那条通道的 LLM_KEY / BASE / MODEL"
  else
    say "   ! 已创建，但 LLM_KEY 为空 —— 站能开，生成会返回 unconfigured"
    say "     填法：sudo sed -i 's|^LLM_KEY=.*|LLM_KEY=sk-xxx|' /etc/horror/horror.env && sudo systemctl restart $SERVICE"
  fi
fi

# ── 3. systemd unit ────────────────────────────────────────────────────
say "-- [3/6] systemd unit $SERVICE"
sudo cp "$STAGE/deploy/horror.service" "/etc/systemd/system/$SERVICE"
sudo systemctl daemon-reload
sudo systemctl enable "$SERVICE" >/dev/null 2>&1 || true
sudo systemctl restart "$SERVICE"
sleep 2
if ! sudo systemctl is-active --quiet "$SERVICE"; then
  say "   ✗ 服务没起来，最近日志："
  sudo journalctl -u "$SERVICE" -n 25 --no-pager || true
  exit 1
fi
say "   ✓ $SERVICE active"

# ── 4. nginx（先 80 让 ACME 能验证）────────────────────────────────────
say "-- [4/6] nginx 配置"
NGX_AVAIL=/etc/nginx/sites-available/$DOMAIN
NGX_ENAB=/etc/nginx/sites-enabled/$DOMAIN
sudo install -d -m 0755 "$ACME_WEBROOT"
sudo install -d -m 0755 -o www-data -g www-data "$ACME_WEBROOT/.well-known/acme-challenge"

# 证书还没签时，443 段会因找不到证书而 nginx -t 失败。
# 所以第一次先装一个「只有 80」的临时配置，签完再换完整版。
CERT_FILE=/etc/letsencrypt/live/$DOMAIN/fullchain.pem

if sudo test -f "$CERT_FILE"; then
  if sudo test -f "$NGX_AVAIL"; then
    sudo cp "$NGX_AVAIL" "/etc/nginx/sites-available/$DOMAIN.bak-$(date +%Y%m%d-%H%M%S)"
  fi
  sudo cp "$STAGE/deploy/nginx-horror.conf" "$NGX_AVAIL"
  say "   证书已存在，装完整配置（80 + 443）"
else
  say "   证书还没有，先装 80-only 配置以便 ACME 验证"
  sudo tee "$NGX_AVAIL" >/dev/null <<EOF
server {
    listen 80;
    listen [::]:80;
    server_name $DOMAIN;

    location ^~ /.well-known/acme-challenge/ {
        root $ACME_WEBROOT;
    }

    location / {
        return 301 https://\$host\$request_uri;
    }
}
EOF
fi

sudo ln -sfn "$NGX_AVAIL" "$NGX_ENAB"

if ! sudo nginx -t 2>&1 | tail -3; then
  say "   ✗ nginx 配置校验失败，撤销本次改动"
  sudo rm -f "$NGX_ENAB"
  sudo rm -f "$NGX_AVAIL"
  exit 1
fi
sudo systemctl reload nginx
say "   ✓ nginx 已重载"

# ── 5. 证书 ───────────────────────────────────────────────────────────
say "-- [5/6] 证书"
if sudo test -f "$CERT_FILE"; then
  say "   已存在，跳过签发（续期由 certbot.timer 负责）"
elif [ "$CERT_MODE" = "skip-cert" ]; then
  say "   --skip-cert：跳过（DNS 没生效时先跳到这步是正常的）"
else
  if ! getent hosts "$DOMAIN" >/dev/null; then
    say "   ✗ $DOMAIN 还没解析到本机，无法签证书。"
    say "     先去 DNSPod 加 A 记录 → 124.221.130.64，生效后重跑部署即可。"
    exit 1
  fi
  sudo certbot certonly --webroot -w "$ACME_WEBROOT" -d "$DOMAIN" \
    --non-interactive --agree-tos --register-unsafely-without-email --keep-until-expiring 2>&1 | tail -8
  if sudo test -f "$CERT_FILE"; then
    say "   ✓ 证书已签发"
    # 签完立刻装完整配置（80 + 443）
    sudo cp "$STAGE/deploy/nginx-horror.conf" "$NGX_AVAIL"
    if ! sudo nginx -t; then
      say "   ✗ 装完整配置后 nginx -t 失败"
      exit 1
    fi
    sudo systemctl reload nginx
    say "   ✓ 已切换到 80 + 443"
  else
    say "   ✗ 证书签发失败，站点仍只有 80（会 301 到 https 导致打不开）"
    exit 1
  fi
fi

# ── 6. 收尾 ───────────────────────────────────────────────────────────
say "-- [6/6] 收尾"
sudo rm -rf /tmp/horror-stage /tmp/horror.tgz
say "端口 $PORT 占用情况："
sudo ss -lntp 2>/dev/null | grep ":$PORT" || say "   （未监听？检查 $SERVICE 日志）"
say "完成。"
