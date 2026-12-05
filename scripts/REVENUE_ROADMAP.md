# 0xsoul.xyz 营收路线图（30 天，诚实版）

> 文档性质：只读代码审计 + 可执行方案。本次只新建本文档，不改代码、不提交 git。
> 代码基线：本地仓库 `D:/桌面迁移_2026-11-07/0X.soul`，GitHub HEAD `99ff0ec`（VPS/GitHub 已同步）。
> 计价口径：金额以 **USDC** 计；工时按 1 名熟悉本仓库的工程师「人日」估算；收入区间是保守预期，不含融资/补贴。
> **2026-12-05 更新（signals 真实化已上线）**：`buildAlphaSignals()` 已改为只交付真实链上数据、按档位足额校验、无真实数据返回 503 不收费（提交 `7d25604`）。线上实测：ARC 链上读数可用（真实 supply 0.001），但 bonding curve 程序 ID `GangLaunchpad111...` 是占位符、链上账户不存在，curve 数据仍为 seed。因此**当前仅 1 条真实数据可用，只有 STANDARD_ALPHA（1 条/$0.1）档可售，PREMIUM/WHALE/INSTITUTIONAL 档会 fail-closed 拒绝收费**。这是正确行为；要开放高价档，必须先部署真实 bonding curve 程序或接入更多真实数据源。

---

## 0. 结论先行

1. **今天不能正当地收到第一笔钱。** x402 端点确实能返回 402 发票，但付款后拿到的是 `buildAlphaSignals()` 里**两条写死的示例信号**（`src/gateway/server.ts:868-891`）；MCP 的 4 个只读工具是 seed 演示数据且公开免费；`/v1/mcp` 没有计费中间件；营收台账 `ProtocolRevenueLedger` 只被测试引用，网关未接线。技术上可能转账成功，但那是「收钱交演示数据」，不可持续。
2. **30 天内最快见钱的是路径 C（托管/咨询）**：把现有 runbook 打包成可售交付，首单 **$500–$1500**，不依赖陌生流量，也不依赖数据产品先做真。
3. **可规模化的产品收入主线是路径 A（真实 alpha 信号）+ 路径 B（MCP 付费 API）**：两者都必须先把 seed 换真，合计 **7–13 人日**；本月现实收入 **$0–$300**，不要按四位数做计划。
4. **「收钱」和「买币切 mainnet」是两件事。** 收 USDC 只需要验款 RPC 指向 mainnet + 收款地址是自有钱包，**不需要** agent 交易钱包充值、不需要 `JUPITER_SWAP_ENABLED=1`、不需要 owner 手机批准买币。收款侧可以今天就核查，买币侧等充值到位再切。
5. **技术上最容易先变真实的工具是 `gang_info`（1–2 人日）；商业上必须先修 `/v1/signals/alpha`**，因为那才是收费端点，现在卖的是假数据。

### 「今天能否收钱」分场景判定

| 场景 | 代码事实 | 判定 |
| :--- | :--- | :--- |
| 陌生人按 `/llms.txt` 转 mainnet SOL 买 alpha 信号 | 若 `X402_ONCHAIN=1` 且收款地址是自有钱包，链上确实能到账；但返回恒定 2 条硬编码信号，且价目表声明的 `signalCount` 为 1/2/3/5（`src/x402/pricing.ts:53-78`）与实际 2 条不符 | **技术能收，产品不能卖** |
| 生产未设 `X402_ONCHAIN=1`（内存模式） | `verifyPayment()` 不读链，任意签名字符串都通过（`src/x402/middleware.ts:136-183`） | 数据白送 + 假账，等于没收款 |
| 未配置 `GANG_PROTOCOL_FEE_RECEIVER_SOLANA` | 收款方默认为 `11111111111111111111111111111111` 系统程序（`src/gateway/server.ts:297-299`、`src/x402/middleware.ts:75-77`） | 打进去等于销毁 |
| 用 USDC 档付款 | USDC mint 写死为主网 `EPjF...CW4cRT`（`src/x402/onchain_verifier.ts:36`），验款 RPC 跟随 `SOLANA_NETWORK`（`server.ts:302-315`）；当前 devnet 查不到主网 USDC 交易 | 验款失败，需 mainnet RPC |
| 让 MCP 工具付费 | `/v1/mcp` 直接转 `handleJsonRpc`，无鉴权无计费（`server.ts:603-627`）；`/llms.txt:455-456` 明确声明 read-only 工具 PUBLIC | 收不到 |
| 财务对账 | `totalRevenueSol` 只是内存计数（`middleware.ts:69,166,257`）；`ProtocolRevenueLedger` 仅在 `tests/e2e_revenue.test.ts:20` 使用 | 无统一营收台账 |

**最小可行付费产品（MVP）定义**：一个真实、可复算、按档位足量交付的数据端点 + 一个确认为自有的收款地址 + 一份公开价格/退款说明 + 一条能触达首个付费用户的渠道。四者缺一不可，当前四项全缺或待确认。

---

## 1. 现状诚实评估

### 1.1 已具备（有代码支撑，可复用）

| 能力 | 证据 | 状态 |
| :--- | :--- | :--- |
| x402 价目表 | `GET /v1/x402/prices` 返回四档 0.1/0.25/1/5 USDC、SOL 动态折算（`server.ts:692-707`、`pricing.ts:53-78`） | 在线 200 |
| 付费入口骨架 | `GET /v1/signals/alpha` 未付费返回 402 + 发票，带 `?tier=`/`?asset=usdc`（`server.ts:709-786`） | 在线 402 |
| 链上验款器 | 校验交易存在/成功/金额/收款方/付款方/时间窗/防重放，可注入 query，纯函数易测（`onchain_verifier.ts:200-282,294-367`） | 已实现，仓库有 `tests/e2e_x402_onchain.test.ts` |
| 双资产结算 | SOL 系统转账 + USDC SPL（6 位精度、ATA 推导）（`middleware.ts:217-234,245-254`） | 已实现 |
| 支付状态持久化 | `PaymentStore` 内存/Redis 双实现，Redis 不可达安全回退（`store.ts:41-56,288-305`） | 已实现，依赖 `REDIS_URL` 是否配置 |
| 防重放 + 限流 | 签名集合持久化；alpha 端点 60 次/分钟（`server.ts:715-730`） | 已实现 |
| 付款背书 | `attestation` 把 `thoughtHash` 与付款不可抵赖绑定（`server.ts:772-775,352-356`） | 已实现，是真实卖点 |
| MCP 工具 | 代码定义 11 个本地工具 + 默认 5 个联邦工具 = 16（`mcp/server.ts:153-300`、`server.ts:477-479`）；仅少数为 live 状态 | 在线，但 4 个只读工具为 seed |
| 交易安全链 | 两阶段 preview→execute、1.5 SOL / 1% 硬顶、三档确认锁（`mcp/server.ts:699-920`） | 已实现 |
| 真实买币链路 | Jupiter quote/swap + Turnkey HSM + owner 批准后广播（`jupiter_quote.ts:84-175`、`server.ts:162-194`、`mcp/server.ts:741-772`） | devnet 下 mock，mainnet 阻塞见第 4 节 |
| ARC 链上读数 | 真实 `totalSupply`，已修为 onchain（真实 supply 0.001）（`server.ts:261-286`） | 已在线，可作为真实数据卖点之一 |

> 口径提醒：`/llms.txt:467` 仍写「8 production tools」，与实际 16 个不符，对外文档需同步，否则客户会觉得产品不严谨。
> 报价提醒：`feeSol: 0.005` 只是展示字段（`server.ts:344`），实际扣款按四档 USDC 锚折算；0.005 SOL ≈ 0.43 USDC（按默认 $86.36），**不够**买 WHALE($1) / INSTITUTIONAL($5) 档。对外必须统一按 USDC 报价。

### 1.2 缺口（决定今天收不到钱）

1. **付费数据不真实（P0）**：`buildAlphaSignals()` 返回 2 条写死信号——0x.SOUL `WHALE_ACCUMULATION` 置信度 0.92、SOL `BREAKOUT_MOMENTUM` 置信度 0.78（`server.ts:869-891`），`generatedAt` 随请求时间变但内容永不变。花 $5 买「机构级 5 条」实际只拿 2 条固定示例。
2. **没有付费入口/计费（P0）**：`/v1/mcp` 无鉴权无扣费，read-only 工具 PUBLIC，没有 API key、订阅、配额面板。
3. **没有客户获取（P0）**：`/llms.txt` 是技术说明书，不是销售页；没有定价页、注册/试用、案例、发单渠道。
4. **没有营收台账（P1）**：x402 回执只写 `PaymentStore`，`ProtocolRevenueLedger` 未接网关，无法回答「这个月到底收了多少」。
5. **mainnet 未切（P1）**：agent 钱包 mainnet 余额仍为 0（用户称已充值，但 `scripts/JUPITER_MAINNET_CUTOVER.md:29,34-36` 记录的阻塞未消除）；compose 硬编码 `SOLANA_NETWORK=devnet`（该文件 `:37-39`）。
6. **收款地址与验款模式待确认（P0，今天就能查）**：默认收款方是系统程序；`X402_ONCHAIN=1` 是否设置未知。这两项不确认，任何「能收钱」的说法都不成立。
7. **数据产品仍 seed（P1）**：`gang_tokens`/`gang_info`/`gang_portfolio`/`gang_notes` 的返回值都被 `stamp(..., 'seed', '演示数据…不得用于真实资金决策')` 标注（`mcp/server.ts:639-697,956-988`）。执行类 `gang_launch`、`gang_execute` 默认 SIMULATED/mock。

---

## 2. 最快变现路径（30 天内）

### 总览

| 路径 | 卖什么 | 谁会买 | 定价 | 工时 | 首月诚实收入 | 依赖 mainnet 买币？ |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **C 托管/咨询** | 帮客户部署 agent 网关 + 月度运维 | 缺工程/安全能力的链上项目方、小量化团队 | 部署 $500–$1500 一次性；托管 $100–$300/月；咨询 $80–$150/h | 2–3 人日打包 + 3–5 人日/单 | **$0–$1500（0–1 单）** | 否 |
| **A 真实 alpha 信号** | `/v1/signals/alpha` 真实信号，带 attestation | 链上 agent 开发者、meme 交易 bot 作者、量化研究员 | 沿用四档 0.1/0.25/1/5 USDC，按 1/2/3/5 条交付 | 7–10 人日 | $0–$100；有现成用户池可 $100–$300 | 否（只需验款 RPC 指 mainnet） |
| **B MCP 付费 API** | 真实化后的 `gang_info`/`gang_tokens`/`gang_notes` 按次或订阅 | Cursor/Claude 用户、trading agent 团队 | 按次 $0.05–$0.25；订阅 $19/$49/$149 每月 | 3–5 人日计费 + 5–8 人日数据真实化 | $0–$200；5 用户×$19=$95/月，10×$49=$490/月 | 否 |

### 路径 A：x402 付费 signals/alpha 的真实数据源升级

- **卖什么**：`WHALE_ACCUMULATION` / `BREAKOUT_MOMENTUM` / `HOLD_LINE_DEFENSE` 三类真实信号，附 `attestation` 可被买方复算验证，严格按 `tier.signalCount` 返回 1/2/3/5 条。
- **谁会买**：把信号喂给自动交易 agent 的开发者；需要「鲸鱼流入 + 买入区间」的 meme 交易者。结合用户核心策略铁律，产品要内置**3–4 分钟决策窗口、快进快出提示**，并**零容忍拒绝貔貅（只买不能卖）、老鼠仓（dev 私仓/rat）、瞬间抽底池**——这三条是硬拒绝规则，不是扣分项，也是差异化卖点。
- **定价**：沿用现有四档（`pricing.ts:53-78`）：STANDARD $0.1/1 条、PREMIUM $0.25/2 条、WHALE $1/3 条、INSTITUTIONAL $5/5 条。**必须先修**当前恒返回 2 条的错配。可选新增「$1 / 10 次试吃包」降低首次付费门槛。
- **技术缺口与数据源**：
  - 鲸鱼/智能资金流入：链上大额 SOL/SPL 转账流。可直接复用 `src/gateway/sse_indexer_daemon.ts:56-135`——它已用 Anchor `EventParser` 解析 `AgentTradeEvent`（含 `thoughtNote`、`solAmount`、`isBuy`）与 `CurveGraduatedEvent`，只需把 `recentEventsBuffer` 扩成信号计算输入；历史回补用 `getSignaturesForAddress` + `getTransaction`。
  - 价格/冲击：Jupiter Lite `GET https://lite-api.jup.ag/swap/v1/quote`（`src/price/jupiter_quote.ts:26,84-175`），keyless 0.5 RPS，生产用 `JUPITER_API_KEY` 提额。
  - 毕业进度：`readBondingCurveOnChain()` 已在网关定时刷新（`server.ts:226-254,838-845`），需把 `GANG_PROGRAM_ID`/`TARGET_MINT` 从占位符指向真实程序与 mint。
  - 可选增强：GMGN smart-money 追单数据（需 API key），非 MVP 依赖。
  - 置信度必须由可复算规则产出，并记录到 `thoughtHash`，否则 `attestation` 失去意义。
- **工时**：真实信号引擎 5–8 人日 + 档位对齐/文档/端到端验款测试 2 人日 = **7–10 人日**。
- **诚实收入**：上线首月 **$0–$100**（无分发）；若已有 agent 用户池并主动推送，$100–$300。单次 $0.1–$5 是微支付，要做到 $1000/月需 200 笔 $5 或 10000 笔 $0.1——**本月不具备这个量**。

### 路径 B：MCP 工具作为付费 API

- **卖什么**：把 4 个只读工具真实化后收费；执行类工具维持沙盒，不碰客户资金。
- **谁会买**：在 Cursor/Claude/Cline 里挂 MCP 的开发者、需要稳定链上数据给 agent 的团队。
- **具体收费方案**（二选一，建议 B2 为主、B1 为辅）：
  - **B1 x402 按次**：在 `POST /v1/mcp` 前加 x402 校验——读 `x-payment-nonce`/`x-payment-signature`，复用 `X402PaymentEngine` + 现有 `PaymentStore`，`tools/call` 前验款、成功后才执行。新档建议：`gang_info` $0.05、`gang_tokens` $0.1、`gang_notes` $0.25。
  - **B2 API key 订阅**：新增 `Authorization: Bearer <key>` 鉴权与配额表（复用 `PaymentStore.rateLimit`/karma 字段），三档 $19/月（1000 次）、$49/月（5000 次）、$149/月（不限量 + 优先支持）。经常性收入比微支付更可预期。
- **技术缺口**：
  - `/v1/mcp` 目前零鉴权（`server.ts:603-627`）；`/llms.txt:455-456` 声明只读工具 PUBLIC——要收费必须改声明并提前公告，否则老用户会觉得被背刺。
  - 计费只能对**真实数据**收。当前 4 个只读工具是 seed（`mcp/server.ts:639-697,956-988`），先做真再收费。
  - 需要一张 API key 签发/吊销表和一个「剩余配额」查询端点（可用 `PaymentStore` 扩展，1 人日）。
- **工时**：计费中间件 + API key + 配额 3–5 人日；数据真实化 5–8 人日（见第 3 节）；合计 **8–13 人日**。
- **诚实收入**：首个付费用户通常来自熟人/社区，$0–$200/月是正常水平。$19×5=$95/月、$49×10=$490/月是**达到 5/10 个付费用户之后**的数字，不是上线即有的数字。

### 路径 C：托管/咨询（最快落袋）

- **卖什么**：帮客户把「x402 收款 + MCP 网关 + Turnkey HSM 确认锁 + SSE 索引器」部署到他们自己的 VPS/链上账户，含 2 周支持和月度运维。
- **谁会买**：想做链上 agent 但缺工程/安全能力的项目方、小量化团队；他们自己从零搭这套要踩的坑正好是我们已经踩过的（见 `JUPITER_MAINNET_CUTOVER.md` 的 P0 清单）。
- **定价**：部署 $500–$1500 一次性；托管 $100–$300/月；按小时咨询 $80–$150/h。**先报 1 单 $500 的低门槛价换首个案例和好评**，比报 $1500 卡住更划算。
- **技术缺口**：把散落在 `scripts/JUPITER_MAINNET_CUTOVER.md`、`VPS_MIGRATION_MANIFEST.md`、`STEP1_SETUP_GUIDE.md`、`CONFIRM_E2E_GUIDE.md` 的手工步骤打包成一键 compose + 验收清单（2–3 人日）。多租户要隔离 env、钱包、收款地址（当前是单钱包单收款地址模型）；**坚持客户自有 Turnkey 账户，我方不持有、不代批私钥**。
- **工时**：2–3 人日打包销售材料，首单交付 3–5 人日。
- **诚实收入**：首月 **$0–$1500**（0–1 单）。**这是 30 天内最可能收到第一笔真金白银的路径**，因为它不依赖陌生客户、不依赖数据产品成熟度。

---

## 3. 数据产品化：seed → 真实

### 优先级总表

| 优先级 | 工具 | 现状（代码） | 接什么数据源（具体方案） | 工时 |
| :--- | :--- | :--- | :--- | :--- |
| **P0（商业）** | `signals/alpha`（非 MCP 四件套，但唯一收费端点） | 2 条硬编码（`server.ts:869-891`） | 转账流 + Jupiter quote + bonding curve PDA + 可选 GMGN；按 tier 足量返回；置信度可复算 | 5–8 人日 |
| **P0（技术最容易）** | `gang_info` | 已有 onchain 注入：`onchainFields` 标记 curve 字段为真（`mcp/server.ts:667-697`） | 把 `GANG_PROGRAM_ID`/`TARGET_MINT` 指向真实地址；用 `readBondingCurveOnChain()` 读 PDA；用 `getJupiterQuote(token→wSOL, 1e6)` 替换 `SEED_PRICE=0.000000038`（`mcp/server.ts:719-735`） | **1–2 人日** |
| **P1** | `gang_notes` | `initMockNotesAndPortfolios()` 写死 2 条 note（`mcp/server.ts:587-609,978-988`） | 复用 `sse_indexer_daemon.ts:80-130` 的 `onLogs` + `EventParser` 解出的 `thoughtNote`，把 `recentEventsBuffer` 作为 notes 源；历史用 `getSignaturesForAddress`+`getTransaction` 补；需先把 indexer 的占位 `PROGRAM_ID` 指向真实程序 | 2–3 人日 |
| **P1** | `gang_portfolio` | `mockPortfolios` 写死（`mcp/server.ts:956-976`） | `holdingsProvider` 已实现，读 `AGENT_WALLET_ADDRESS` 的 SPL token accounts（`server.ts:102-122`）；接 Jupiter 价格算 `currentValueSol`；成本基准需落库或从交易历史重算 | 3–5 人日 |
| **P2** | `gang_tokens` | 演示列举，1 条硬编码 token（`mcp/server.ts:639-665`） | 用 launchpad 事件流（`AgentTradeEvent`/`CurveGraduatedEvent`）或 Helius / Yellowstone gRPC 全量 program 订阅建 token 表：新币、毕业进度、24h 量 | 5–8 人日 |

**结论**：技术上最容易先变真实的是 **`gang_info`**（已有链上注入通道和 reader，只差指向真实程序 + 接 Jupiter 价）；但商业上必须先修 **`signals/alpha`**，否则收费端点卖的仍是演示数据。

### 可用数据源清单（已有代码 vs 需新增）

- **已落地、可直接复用**：Solana RPC 连接与网络选择（`server.ts:204-219`，env `SOLANA_MAINNET_RPC`/`SOLANA_DEVNET_RPC`）；`getParsedTokenAccountsByOwner`（`server.ts:107-117`）；Jupiter Lite quote（`jupiter_quote.ts:26,84-175`）；Anchor IDL `src/gateway/idl/gsoul_bonding_curve.json`（`sse_indexer_daemon.ts:12`）；ARC onchain 读数（`server.ts:261-286`）。
- **需新增**：Helius Enhanced Transactions API 或 Yellowstone gRPC——用于大额转账、memo/`--note` 思考流、貔貅/老鼠仓/撤池检测；GMGN smart money（可选，需 API key）；成本基准与信号反馈的持久化表（也可用 Redis，已有 `PaymentStore`/`REDIS_URL`）。
- **策略红线必须写进信号引擎**（用户核心铁律，不是加分项）：貔貅、老鼠仓、瞬间抽空底池三类命中即**直接拒绝推送**；推送标配「3–4 分钟黄金窗口、快进快出」退出提示；每次反馈与市场变化要沉淀成规则（持续学习）。

---

## 4. mainnet 切换与营收的关系

### 4.1 不切 mainnet 能不能收钱？

**分两层回答：**

- **收钱侧（x402 验款）**：要收到有价值的钱，验款 RPC **必须指向 mainnet**。
  - SOL：RPC 指 devnet 时只能验到 devnet SOL（测试币，无价值）。
  - USDC：`USDC_MAINNET_MINT` 是主网 mint（`onchain_verifier.ts:36`），验款器用同一个 RPC 查交易（`server.ts:302-315`）；devnet 上查不到主网 USDC 转账 → `verifyPaymentOnChain` 返回 `Transaction not found on-chain`。**所以「x402 USDC 支付依赖 mainnet」的答案是：依赖 mainnet RPC，但不依赖 agent 交易钱包切网。**
  - 例外：内存模式（`X402_ONCHAIN` 未设）不读链，能返回数据但钱不会到收款地址——这不是收钱，是白送。
- **买币侧（Jupiter swap）**：要真实买币才需要 `JUPITER_SWAP_ENABLED=1` + `SOLANA_NETWORK=mainnet` + agent 钱包有 mainnet SOL + owner 手机确认。**这条线可以晚于收款侧**，不阻塞先收第一笔钱。

**因此：先做收款侧 mainnet RPC + 收款地址核查（1–2 小时），再并行推进买币侧切网。**

### 4.2 切 mainnet 的前置条件

依据 `scripts/JUPITER_MAINNET_CUTOVER.md`（该文件行号为基准）：

1. **充值（阻塞 1，未解除）**：向 `AGENT_WALLET_ADDRESS` 转 **0.02–0.05 SOL mainnet**，用 `getBalance` 确认 > 0（`:11,29,34-36,68`）。用户称已充值，但核实结果 mainnet 余额仍为 0——**必须先验证，不能只信口头**。
2. **配置（阻塞 2/3）**：`docker-compose.yml` 第 31 行硬编码 `SOLANA_NETWORK=devnet`，改 `.env` 不生效；需改 `SOLANA_NETWORK=mainnet`、加 `JUPITER_SWAP_ENABLED=1`、加 `TARGET_TOKEN_DECIMALS=<真实值>`、加/校准 `SOL_USD_PRICE`、清理 `.env` 中重复的 `SOLANA_NETWORK`（`:37-39,71-77`）。
3. **Turnkey 策略**：`jupiter-swap-backstop-v1`（policyId `c42500a9-bfed-49d3-95de-03e31c62cb62`）已创建，**不要重复创建**（`:19,26,69-70`）。
4. **owner 确认**：`CONFIRM_OWNER_PUBKEY` 已配，但签名私钥须在 owner 手机；真实买币属 STRONG 档需 `secondFactor`（`:20,40-42`）。
5. **安全闸门保持 fail-closed**：链上持仓 provider、交易 data 与报价一致性校验、顶层程序白名单、1.5 SOL/1% 硬顶、三档确认锁，任何一项不满足都不要放行（`:16-17,88-96`）。
6. **首笔真实买币 ≤0.005 SOL**，等 `/v1/confirm/status` 的 `signingActivities` 到 `BROADCASTED` 并拿 txid 在 Explorer 核对（`:84-86`）。

### 4.3 收款侧今天就能做的核查清单（1–2 小时）

1. `GANG_PROTOCOL_FEE_RECEIVER_SOLANA` 是否为**自有 mainnet 钱包**（默认 `111111...` 会让付款销毁）。
2. `X402_ONCHAIN=1` 是否已设置；`GET /v1/terminal/state` 里 `x402.mode` 是否为 `onchain`。
3. 验款 RPC（`SOLANA_MAINNET_RPC`）是否指向 mainnet 且可访问。
4. `REDIS_URL` 是否可达，确保防重放跨重启持久。
5. 用 0.1 USDC 做一笔真实小额测试付款，核对回执 + `attestation` 能否用公开盐复算。
6. 统一对外报价为 USDC，不再展示会误导的 `feeSol 0.005`。

---

## 5. 本月每周执行计划（Week 1–4）

| 周 | 交付物 | 类型 | 验收标准 | 工时 |
| :--- | :--- | :--- | :--- | :--- |
| **W1** | ① 收款侧核查报告（收款地址/验款模式/RPC/Redis）；② 修正 `signalCount` 与档位错配、`feeSol` 口径；③ 路径 C 销售包：一页服务说明 + runbook + 报价单 | **基础建设**（解锁收款） | 0.1 USDC 测试付款成功，回执与 attestation 可复算；销售包可发出 | 3–4 人日 |
| **W2** | ① 向 5–10 个潜在客户发出托管/咨询报价；② `signals/alpha` 真实数据源 v0（转账流 + Jupiter + curve），按 tier 返回正确条数，内置貔貅/老鼠仓/抽池硬拒绝 | **C 产生收入**（若成交 $500–$1500）；A 基础建设 | 内部连续 24h 产出真实信号；无重复硬编码值 | 5–6 人日 |
| **W3** | ① alpha 端点公开付费文档（价格/发票/验款/退款），发布到 agent 社区；② `/v1/mcp` x402 + API key 计费骨架，先对 `gang_info` 收费 | **A 产生收入**（目标 1–10 笔，$0–$100）；B 基础建设 | 有至少 1 笔陌生用户真实付款调用；计费前后配额正确扣减 | 5–6 人日 |
| **W4** | ① `gang_info`/`gang_notes` 转真实；② 买币侧 mainnet 切换（**仅在充值确认后**按 cutover 文档执行）；③ 把 x402 回执接入营收台账；④ 本月复盘 | 基础建设 + 可能产生收入（$0–$200） | MCP 工具 `dataSource` 从 `seed` 变 `onchain`；台账能回答「本月收了多少 USDC」 | 5–7 人日 |

### 月末收入预期（诚实区间）

- **最可能：$0–$300** —— 1 笔咨询/托管小单，或零星信号调用。
- **中性：$300–$1500** —— 1 单 $500–$1500 托管 + 少量 API 收入。
- **乐观：$1500–$3000** —— 前提是已有可触达客户池且数据和文档按时上线。
- **不应作为计划：$10,000+/月** —— 那需要现成付费用户池和稳定流量，当前没有证据支持。

---

## 6. 关键风险与红线

1. 内存模式下不得宣称「收款成功」；任何 `X402_ONCHAIN` 未开的部署都视为演示环境。
2. 不得用 seed/演示数据收费——退款和口碑损失远大于那几美元。
3. 收款地址必须确认是自有钱包；默认系统程序地址会直接销毁付款。
4. 多客户托管不得共用 Turnkey 私钥/账户；坚持客户自有账户、我方只做集成。
5. mainnet 切换不得关闭确认锁、持仓校验或程序白名单来「让测试通过」（`JUPITER_MAINNET_CUTOVER.md:88-96`）。
6. 用户核心策略铁律必须产品化：3–4 分钟窗口快进快出、貔貅/老鼠仓/抽池零容忍、持续学习沉淀规则。

---

## 证据索引（本次读取的源文件）

- `src/gateway/server.ts`：x402 路由、`/v1/signals/alpha`、`buildAlphaSignals()`、验款模式与 RPC 选择、MCP HTTP 端点、telemetry/holdings provider
- `src/x402/middleware.ts`、`pricing.ts`、`onchain_verifier.ts`、`store.ts`：四档定价、内存/链上验款、USDC ATA、支付存储
- `src/mcp/server.ts`：11 个工具定义、seed/live 标注、mock notes/portfolios、两阶段执行与确认锁
- `src/price/jupiter_quote.ts`、`src/gateway/sse_indexer_daemon.ts`：真实报价与链上事件索引能力
- `src/economy/revenue.ts`：营收台账（仅测试引用，未接网关）
- `scripts/JUPITER_MAINNET_CUTOVER.md`：mainnet 切换前置条件与安全边界
- `docs/15_GO_LIVE_ROADMAP.md`、`/llms.txt` 声明（经 `server.ts` 内联模板核对）
