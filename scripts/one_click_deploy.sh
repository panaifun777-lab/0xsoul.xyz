#!/bin/sh
# 一键部署/迁移：在目标 VPS 上重建 0xsoul.xyz 网关容器。
# 用法：ssh root@新机 'bash -s' < scripts/one_click_deploy.sh
# 前提：/opt/0xsoul 已有代码 + .env + docker-compose.yml（见 VPS_MIGRATION_MANIFEST.md）
set -eu
REPO=/opt/0xsoul
cd "$REPO"

echo '=== 1/6 校验必备文件 ==='
for f in docker-compose.yml .env package.json; do
  [ -f "$f" ] || { echo "MISSING: $f"; exit 1; }
done
echo OK

echo '=== 2/6 拉取最新代码 ==='
git status --short | grep -q . && { echo 'WARN: 存在未提交改动，停止以避免覆盖。请先处理。'; git status --short; exit 1; }
git pull --ff-only origin main
echo "HEAD=$(git rev-parse --short HEAD)"

echo '=== 3/6 构建网关镜像 ==='
docker compose build gang-gateway

echo '=== 4/6 启动全部容器 ==='
docker compose up -d

echo '=== 5/6 健康检查 ==='
sleep 15
docker ps --format '{{.Names}} {{.Status}}'
[ "$(curl -s --max-time 10 -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/ || true)" = "200" ] || { echo 'WARN: 本地 3000 未返回 200（若经 Cloudflare 可能正常，请手工确认）'; }

echo '=== 6/6 线上验证 ==='
curl -s --max-time 15 https://0xsoul.xyz/v1/terminal/state | head -c 300 || true
echo ''
echo 'DEPLOY DONE. 请在 Cloudflare 面板确认 DNS A 记录指向本机公网 IP。'
