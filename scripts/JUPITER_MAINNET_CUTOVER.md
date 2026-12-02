# Jupiter 真实买币切主网执行清单（已实测，待 owner 授权）

> 状态：**P0 安全修复已完成；第 2 步 ALLOW 策略已加。待 owner 充值 + 切网**：
> 实测日期：2026-11-24；更新：2026-12-02（纳入 P0 修复后的新配置项）。
> 所有命令在 VPS `/opt/0xsoul` 与 tk CLI `0xsoul-user`/`0xsoul-agent` profile 下验证。

## 切主网前 P0 配置确认表（2026-12-02 新增，逐条核对）

| # | 项 | 切网值 / 验证方式 | 状态 |
|---|---|---|---|
| 1 | 钱包 mainnet gas | `AGENT_WALLET_ADDRESS` 余额 > 0（需 owner 转 0.02–0.05 SOL） | [ ] |
| 2 | swap 总开关 | `JUPITER_SWAP_ENABLED=1`（compose environment） | [ ] |
| 3 | 网络标识 | `SOLANA_NETWORK=mainnet`（网关已同时认 `mainnet`/`mainnet-beta`） | [ ] |
| 4 | 目标币小数位 | `TARGET_TOKEN_DECIMALS=<真实值>`（默认 6；9 位币必须设 9，否则 1% 硬顶偏差 1000 倍） | [ ] |
| 5 | SOL/USD 价锚 | `SOL_USD_PRICE=<主网价>`（不再硬编码 210） | [ ] |
| 6 | 链上持仓 provider | 网关注入 `setHoldingsProvider`，读不到链上持仓时 fail-closed；preview 应返回 `holdingsDataSource:'onchain'` | [ ] |
| 7 | Jupiter data 校验 | 新增 `swapDataReflectsQuote`，报价 outAmount 与交易 data 不符即拒；`buildJupiterSwap` 干跑应返回非空 | [ ] |
| 8 | tk 超时 | `TURNKEY_TK_TIMEOUT_MS`（默认 30s），轮询不再永久悬挂 | [ ] |
| 9 | Turnkey 策略 | `jupiter-swap-backstop-v1`（见第 2 步）已创建，勿重复 | [x] |
| 10 | owner 手机确认 | `CONFIRM_OWNER_PUBKEY` 已配；owner 私钥在手机上；STRONG 档需 `secondFactor` | [ ] |

每一步失败都 fail-closed，不要为通过而关确认锁/持仓校验/白名单。

## 执行进度（2026-11-24）

- [x] 新 ALLOW 策略已创建：`jupiter-swap-backstop-v1`，policyId `c42500a9-bfed-49d3-95de-03e31c62cb62`。
      条件与 consensus 见第 1 节；已验证能匹配真实 mainnet swap（pending）。
      加策略后线上 `gang_preview` 仍 `executionMode:mock / liveSwap:false`，现有 devnet 行为不变。
- [ ] 阻塞 1：owner 向 `AGENT_WALLET_ADDRESS` 转 0.02–0.05 SOL mainnet（当前余额 0）。
- [ ] 阻塞 2/3：改 compose + .env、重建容器、owner 手机确认准备。

## 0. 硬性阻塞（执行前必须解决）

1. **Turnkey 钱包 mainnet 余额 = 0 lamports**（devnet = 489,995,000 = 0.49 SOL）。
   切主网后无法支付 gas，任何 swap 都会在广播阶段失败。
   → 需 owner 向 `AGENT_WALLET_ADDRESS` 转入小额 mainnet SOL（建议 0.02–0.05 SOL 起，覆盖 gas + 一笔测试交易）。
2. **docker-compose.yml 硬编码 `SOLANA_NETWORK=devnet`**（第 31 行 environment），
   改 `.env` 不生效。`.env` 里还有两条冲突的 `SOLANA_NETWORK`（第 12 行 devnet、第 71 行 mainnet），
   必须一并清理，否则读取顺序不确定。
3. **owner 手机确认私钥**：确认锁 `CONFIRM_OWNER_PUBKEY` 已配（compose 第 25 行），
   但对应的 owner 签名私钥必须在 owner 手机上，网关不持有。真实买币属 STRONG 档（金额≥阈值），
   需 `secondFactor` 二次复核。

## 1. 已验证可行的部分（不需要再试）

- `buildJupiterSwap()` 在 `JUPITER_SWAP_ENABLED=1 + SOLANA_NETWORK=mainnet` 干跑成功：
  minOut=68220，顶层程序 = ComputeBudget / ATA / System / SPL Token / Jupiter v6，全部落在白名单内。
- Turnkey 策略条件（**实测 pending，可匹配真实 swap**）：
  ```
  wallet.id == '<WALLET_ID>' &&
  solana.tx.program_keys.all(p, p in [
    '11111111111111111111111111111111',
    '<SPL_TOKEN_PROGRAM>',
    '<TOKEN_2022_PROGRAM>',
    '<ASSOCIATED_TOKEN_PROGRAM>',
    'ComputeBudget111111111111111111111111111111',
    '<JUPITER_V6_PROGRAM>'
  ]) &&
  solana.tx.spl_transfers.count() == 0
  ```
  consensus: `approvers.filter(user, user.id in ['<AGENT_USER_ID>', '<OWNER_USER_ID>']).count() >= 2`
  （`<...>` 占位符用脚本里已验证的真实值替换；探针策略 `jup-swap-backstop-probe` 已删除，未留存。）
- 关键：**不能**复用 `setup_spl_policy.sh` 的旧条件（含 `spl_transfers.count() > 0`），
  实测真实 Jupiter swap 的 `spl_transfers.count() == 0`，旧条件会拒绝一切真实 swap。

## 2. 执行顺序（owner 确认后逐条执行，每步验证）

1. owner 转 0.02–0.05 SOL 到 `AGENT_WALLET_ADDRESS`，用 `getBalance` 确认 > 0。
2. ~~用 tk CLI 创建上面的 ALLOW 策略~~ **已完成**：`jupiter-swap-backstop-v1`
   （policyId `c42500a9-bfed-49d3-95de-03e31c62cb62`），`policy list` 已核对。无需重复创建。
3. 改 `docker-compose.yml`（先 `grep -n` 核对行号，可能已漂移）：
   - `SOLANA_NETWORK=devnet` → `mainnet`
   - 新增 `JUPITER_SWAP_ENABLED=1`
   - 新增 `TARGET_TOKEN_DECIMALS=<目标币真实小数位>`
   - `SOL_USD_PRICE` 若 env 中缺失则新增（价目表依赖它）
   - 清理 `.env` 里重复的 `SOLANA_NETWORK`（只保留一条 mainnet）。
   逐行 diff 核对后再执行下一步。
4. `docker compose build gang-gateway && docker compose up -d --force-recreate gang-gateway`。
5. 验证：容器日志出现 `live swap signer ENABLED`；`gang_preview` 返回
   `executionMode: turnkey-jupiter-swap`、`priceDataSource: jupiter`、
   `preview.liveSwap` 存在且含 minOut/programs、
   `preview.holdingsDataSource:'onchain'`（链上持仓读成功）、
   `preview.tokenDecimalsAssumed` = 你设置的小数位。任一项不符立即停，不要继续买币。
6. **第一笔真实买币必须小额**：`solAmount ≤ 0.005 SOL`，owner 手机批准 + secondFactor，
   观察 `/v1/confirm/status` 的 `signingActivities` 到 `BROADCASTED` 并拿到 txid，
   在 Solana Explorer 核对成交价与 minOut。确认无误后再逐步放大到 1.5 SOL 硬顶内。

## 3. 安全边界（不可越过）

- 网关永远不代批；owner 批准必须发生在 Turnkey 侧（手机/App）。
- 单笔 1.5 SOL 硬顶、1% 持仓硬顶、60s 报价 TTL、三档确认锁全部保持开启。
- Turnkey 策略只做粗粒度 backstop；目标 mint / minOut / 滑点 / 顶层程序白名单由网关层保证，
  任何一层失败都 fail-closed，绝不伪造成交。
- 本清单不含任何私钥/API key；所有密钥仍在既有 env 与 owner 设备上。
- P0 新增的三道闸门（instruction data 校验、链上持仓 provider、程序白名单）任何一道 fail-closed 都不要绕过。
- 不要为了"让它通过"临时关掉确认锁、持仓校验或程序白名单——那等于把资金暴露给掉包交易。
