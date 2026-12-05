# VPS 迁移清单（生成于 2026-12-05）

> 用途：当前 VPS 到期或需迁移时，按此清单在新机器完整恢复 0xsoul.xyz 服务。
> 本文件不含任何密码、API key 或私钥，只记录位置与步骤。密钥从现有 env / owner 设备安全迁移。

## 1. 当前机器事实（只读核查）

| 项 | 值 |
|---|---|
| 公网 IP | `23.251.32.30` |
| 内网 IP | `10.0.59.12` |
| 主机名 | `ser703778215499`（⚠️ 与续费页面 `ser279561360244` 不一致，续费前必须核对 IP） |
| machine-id | `e379399fc954a3ef86df5743585200b3` |
| SSH host key | `SHA256:Inh/hzlPT1v08tazz4MUvbmgQY5qm9ewU6O1CytXPFQ` (ED25519) |
| OS | Ubuntu 22.04 LTS |
| CPU | 4 核 Intel Xeon Gold 6133 @ 2.50GHz |
| 内存/磁盘 | 7.8G（用 1.4G）/ 78G（用 22G，28%） |
| 负载 | 0.40 / 0.15 / 0.08（几乎空闲） |
| 运行时长 | 28 天 |
| GitHub HEAD | `2f9fdcc`（与 VPS 一致） |

## 2. 需要迁移的运行态

### 2.1 Docker 容器（5 个，全部 healthy）
```
gang-soul-gateway   0.0.0.0:3000->3000/tcp   # 主网关 + Zero-UI
gang-soul-quant     3000/tcp                # 量化引擎
gang-soul-mcp       3000/tcp                # MCP 守护
gang-soul-redis     6379/tcp                # Redis 持久化
cli-proxy-api       127.0.0.1:8317          # CLI 代理
```
镜像：`0xsoul-gang-gateway:latest`（由 `/opt/0xsoul/docker-compose.yml` 构建）。

### 2.2 代码与配置位置
- 代码仓库：`/opt/0xsoul`（git main，remote = GitHub `panaifun777-lab/0xsoul.xyz`）
- 环境配置：`/opt/0xsoul/.env`（含密钥，必须安全迁移，不进 git）
- compose environment 硬编码：`/opt/0xsoul/docker-compose.yml`（含 Turnkey API public key、owner pubkey、`SOLANA_NETWORK=devnet` 等）
- 数据卷：`gang-telemetry-data`（Docker volume，量化/审计数据）

### 2.3 密钥与凭据（只记位置，不记值）
- Turnkey agent API key：`/opt/0xsoul/.env` + `docker-compose.yml` environment（public key 可见，private key 在 env）
- owner 确认公钥：`CONFIRM_OWNER_PUBKEY`（compose environment）
- 1Panel 面板：`localhost:10086`，iptables 规则 `-A INPUT ! -s 127.0.0.1/32 -p tcp --dport 10086 -j DROP`（仅本机）
- GitHub token：VPS git 的 credential override（用于 push）
- Helius / GMGN / 其他 API key：见 `.env`

### 2.4 Nginx 站点（3 个）
```
/etc/nginx/sites-enabled/0xsoul
/etc/nginx/sites-enabled/cpa.0xsoul.xyz
/etc/nginx/sites-enabled/panel.0xsoul.xyz
/etc/nginx/conf.d/websocket_map.conf
```
- `panel.0xsoul.xyz` → 反代 localhost:10086（1Panel）
- 全部经 Cloudflare（Full 模式，源站 ssl 自签）

### 2.5 Cloudflare DNS（域名层，迁移时改 A/AAAA 记录即可）
- `0xsoul.xyz` / `panel.0xsoul.xyz` 均解析到 Cloudflare IPv6 `2606:4700:3035::6815:2422` / `2606:4700:3037::ac43:b859`（Cloudflare 代理，隐藏源站）
- ⚠️ Cloudflare API token 当前无 DNS 读取权限，迁移时需登录面板查 A 记录并改为新 IP
- 迁移只需改 Cloudflare DNS 指向新 IP + SSL 模式保持 Full

### 2.6 iptables 关键规则
```
-A INPUT ! -s 127.0.0.1/32 -p tcp --dport 10086 -j DROP   # 1Panel 仅本机
-A DOCKER ! -i <br-net> -o <br-net> -j DROP              # Docker 桥接隔离
```

## 3. 迁移步骤（目标：30 分钟内恢复）

1. **新机器准备**：Ubuntu 22.04，4 核 4G 起（建议 8G，构建峰值需要），安装 Docker + docker compose + nginx + git。
2. **拉代码**：`git clone https://github.com/panaifun777-lab/0xsoul.xyz.git /opt/0xsoul && cd /opt/0xsoul && git checkout <HEAD>`（用当前 HEAD）。
   ⚠️ 当前旧机的 `docker-compose.yml` 有未提交的 environment 改动（含 Turnkey/owner 配置），迁移时必须手动把这段 environment 合并到新机的 compose，不能只靠 git clone——`one_click_deploy.sh` 检测到脏工作区会主动停下，正是为了防止覆盖这份配置。
3. **恢复 env**：从安全备份恢复 `.env`；核对 `docker-compose.yml` 的 environment 密钥项（从旧机复制，注意不要提交 git）。
4. **构建启动**：`docker compose build gang-gateway && docker compose up -d`。
5. **恢复 nginx**：复制 4 个配置文件到对应目录，`nginx -t && systemctl reload nginx`。
6. **恢复 iptables**：复制规则（尤其 10086 仅本机、Docker 桥接隔离）。
7. **切 DNS**：Cloudflare 面板把 `0xsoul.xyz`、`panel.0xsoul.xyz`、`cpa.0xsoul.xyz` 的 A/AAAA 记录指向新 IP，保持 proxied + Full SSL。
8. **验证**：`curl https://0xsoul.xyz/` 200；`/v1/terminal/state` 返回 `arc.onchain.dataSource=onchain`；`gang_preview` 返回 `executionMode:mock`（devnet）；GitHub HEAD 与新机 HEAD 一致。

## 4. 不能"瞬间完成"的原因（诚实说明）

- DNS 传播：Cloudflare 改记录通常秒级生效，但本地 ISP 缓存可能几分钟
- 构建耗时：网关镜像 build 约 2–3 分钟（含 npm ci + tsc），不是秒级
- env/密钥迁移：必须人工安全搬运，不能明文过聊天
- 旧机到期前必须完成切换，否则有空窗期

## 5. 配置建议（4H4G 能不能跑）

- **运行时**内存只用 1.4G，4G 机器可以跑 5 个容器
- **但构建时** `npm ci` + `tsc` 峰值可能到 2–3G，4G 机器有 OOM 风险（无 swap）
- 建议：若迁移，选 **4 核 8G**（与当前同档）或 **4G + 2G swap**；不建议降到 2G
- 当前 50 元/月 CN2 4H8G，利用率 <20%，属于"留余量给构建和突发"，不算浪费
