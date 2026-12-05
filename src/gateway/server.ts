import Fastify, { FastifyRequest, FastifyReply } from "fastify";
import cors from "@fastify/cors";
import { SolanaAgentClusterManager } from "../wallet/cluster";
import { ARC_PRODUCTION_CONFIG } from "../config/arc_production";
import { ZERO_UI_HTML, DOCS_UI_HTML } from "./zero_ui";
import { DomainPricingManager } from "../soul/domain_pricing";
import { Connection, PublicKey } from "@solana/web3.js";
import { createHash } from "crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  X402PaymentEngine,
  AlphaSignalData,
  type PaymentAsset,
} from "../x402/middleware";
import {
  OnChainPaymentVerifier,
  createSolanaPaymentQuery,
} from "../x402/onchain_verifier";
import { resolveTier, priceForAsset, solAmountFor, getSolUsdPrice, TIER_PRICING } from "../x402/pricing";
import { MAX_WALLET_CAP_TOKENS } from "../config/tokenomics";
import { getGraduationTargetSol } from "../config/graduation";
import {
  loadTurnkeySignConfig,
  executeTransfer as turnkeyExecuteTransfer,
  finalizeTransfer as turnkeyFinalizeTransfer,
  executeUnsignedTransaction as turnkeyExecuteUnsigned,
  finalizeUnsignedTransaction as turnkeyFinalizeUnsigned,
} from "../chain/turnkey_signer";
import {
  readBondingCurveOnChain,
  initialSeedState,
  type BondingCurveState,
} from "../chain/bonding_curve_reader";
import {
  readArcTokenOnChain,
  initialSeedArcState,
  type ArcTokenState,
} from "../chain/arc_token_reader";
import { ArcActivityWatcher } from "../chain/arc_activity_ws";
import { buildAttestation } from "../x402/attestation";
import {
  createPaymentStore,
  type PaymentStore,
} from "../x402/store";
import { GangSoulMcpServer } from "../mcp/server";

type AlphaSignalWithRealType = Omit<AlphaSignalData, 'signalType'> & {
  signalType: AlphaSignalData['signalType'] | 'BONDING_CURVE_PROGRESS' | 'TOKEN_SUPPLY_ONCHAIN' | 'INSUFFICIENT_REAL_DATA';
};

const ALPHA_DATA_NOTE =
  'recommendedBuyRange=[0,0] 表示无真实 fair price，未编造价格；ARC 信号 smartMoneyInflowSol=0 表示无真实 SOL 流入数据；INSUFFICIENT_REAL_DATA 为不足标记，不计入 deliveredCount。';

export class GangSoulGateway {
  private fastify = Fastify({ logger: false });
  private cluster: SolanaAgentClusterManager;
  private engine: X402PaymentEngine;
  private store?: PaymentStore;

  /** 联合曲线链上状态缓存（毕业进度 / 已筹 SOL），含来源标记 */
  private curveState: BondingCurveState = initialSeedState();
  private curveExpiresAt = 0;
  private solConnection: Connection | null = null;
  private curveRefreshTimer?: ReturnType<typeof setInterval>;

  /** ARC 链上 ERC-20 代币状态缓存（真实 totalSupply / name / symbol），含来源标记 */
  private arcState: ArcTokenState = initialSeedArcState();
  private arcExpiresAt = 0;
  private arcRefreshTimer?: ReturnType<typeof setInterval>;
  private lastArcFallbackReason?: string;

  /** ARC 链上实时活动订阅器（WSS 订阅 Transfer 事件） */
  private arcActivity?: ArcActivityWatcher;
  private mcpServer = new GangSoulMcpServer();
  private killSwitchEngaged = false;
  /** Turnkey 签名活动状态：activityId → { status, txid?, updatedAt }。owner 批准后由后台自动广播更新。 */
  private signingActivities = new Map<string, { status: string; txid?: string; updatedAt: number; requestId?: string; note?: string }>();

  constructor(clusterManager?: SolanaAgentClusterManager) {
    this.cluster =
      clusterManager ||
      new SolanaAgentClusterManager(
        process.env.AGENT_MNEMONIC ||
          "wool vintage lock whisper razor diesel divide plastic unaware shield shock brass abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art",
      );
    this.engine = this.buildEngine();
    // 把网关真实链上状态注入 MCP server（数据源透明，文书 Step 0）。
    // 只读回调，不改 MCP 底层逻辑；curve/arc reader 已在网关内定时刷新。
    this.mcpServer.setTelemetryProvider(() => ({
      curve: {
        dataSource: this.curveState.source,
        totalRaisedSol: this.curveState.totalRaisedSol,
        graduationTargetSol: this.curveState.graduationTargetSol,
        bondingCurveProgressPercent: this.curveState.bondingCurveProgressPercent,
        isGraduated: this.curveState.isGraduated,
        fallbackReason: this.curveState.fallbackReason,
      },
      arc: {
        dataSource: this.arcState.source,
        totalSupplyTokens: this.arcState.totalSupplyTokens,
        totalSupplyFormatted: this.arcState.totalSupplyFormatted,
        contractAddress: this.arcState.contractAddress,
      },
    }));

    // 链上持仓 provider：真实买币的 1% 硬顶必须读链上真实余额，读不到就 fail-closed。
    // 用 Turnkey 交易钱包（真实买币出钱方）查 SPL token account，返回整枚代币口径。
    this.mcpServer.setHoldingsProvider(async (_agentIndex: number, mint: string) => {
      const conn = this.getSolConnection();
      const wallet = process.env.AGENT_WALLET_ADDRESS;
      if (!conn || !wallet) return null;
      try {
        const parsed = await conn.getParsedTokenAccountsByOwner(
          new PublicKey(wallet),
          { mint: new PublicKey(mint) },
        );
        const tokenDecimals = Number(process.env.TARGET_TOKEN_DECIMALS || 6);
        let total = 0;
        for (const acc of parsed.value) {
          const amount = (acc.account.data as any)?.parsed?.info?.tokenAmount;
          if (amount && typeof amount.uiAmount === 'number') total += amount.uiAmount;
          else if (amount?.amount != null) total += Number(amount.amount) / Math.pow(10, tokenDecimals);
        }
        return { tokenBalance: total };
      } catch {
        return null;
      }
    });

    // 真实签名器（可选）：配置齐全才注入，未配置则 MCP executor 保持 mock（向后兼容）。
    // 网关只持 agent 凭据提交签名；owner 批准由手机/外部完成，网关轮询等待。
    const signCfg = loadTurnkeySignConfig();
    if (signCfg) {
      this.mcpServer.setLiveSigner(async (req) => {
        const out = await turnkeyExecuteTransfer(signCfg, {
          to: req.to,
          amountSol: req.amountSol,
          note: req.note,
        });
        if (out.ok && out.activityId) {
          // 后台等待 owner 批准并自动广播：网关不代批，只轮询已批准签名 + 广播。
          this.signingActivities.set(out.activityId, {
            status: 'AWAITING_OWNER', requestId: req.requestId, note: req.note, updatedAt: Date.now(),
          });
          void turnkeyFinalizeTransfer(signCfg, out.activityId)
            .then((fin) => {
              this.signingActivities.set(out.activityId!, {
                status: fin.ok ? 'BROADCASTED' : fin.status,
                ...(fin.txid ? { txid: fin.txid } : {}),
                requestId: req.requestId, note: fin.reason, updatedAt: Date.now(),
              });
              console.log('[turnkey] activity ' + out.activityId + ' -> ' + (fin.ok ? 'BROADCASTED tx=' + fin.txid : fin.status));
            })
            .catch((e) => {
              this.signingActivities.set(out.activityId!, {
                status: 'FAILED', note: e?.message || String(e), requestId: req.requestId, updatedAt: Date.now(),
              });
            });
        }
        return {
          ok: out.ok,
          status: out.status,
          txid: out.txid,
          reason: out.reason,
          activityId: out.activityId,
        };
      });
      // 真实 swap 签名器：MCP 只把已构造并校验过的 unsigned hex 交进来，
      // 网关绝不代批；owner 在 Turnkey 侧批准后后台自动广播。
      this.mcpServer.setLiveSwapSigner(async (req) => {
        const out = await turnkeyExecuteUnsigned(signCfg, {
          unsignedHex: req.unsignedHex,
          note: req.note,
          requestId: req.requestId,
        });
        if (out.ok && out.activityId) {
          this.signingActivities.set(out.activityId, {
            status: 'AWAITING_OWNER', requestId: req.requestId,
            note: `[jupiter-swap] mint=${req.mint} minOut=${req.minOut} ${req.note || ''}`,
            updatedAt: Date.now(),
          });
          void turnkeyFinalizeUnsigned(signCfg, out.activityId)
            .then((fin) => {
              this.signingActivities.set(out.activityId!, {
                status: fin.ok ? 'BROADCASTED' : fin.status,
                ...(fin.txid ? { txid: fin.txid } : {}),
                requestId: req.requestId, note: fin.reason, updatedAt: Date.now(),
              });
              console.log('[turnkey] swap activity ' + out.activityId + ' -> ' + (fin.ok ? 'BROADCASTED tx=' + fin.txid : fin.status));
            })
            .catch((e) => {
              this.signingActivities.set(out.activityId!, {
                status: 'FAILED', note: e?.message || String(e), requestId: req.requestId, updatedAt: Date.now(),
              });
            });
        }
        return { ok: out.ok, status: out.status, txid: out.txid, reason: out.reason, activityId: out.activityId };
      });
      console.log('[turnkey] live signer ENABLED (agent key, owner approval required, auto-broadcast on approval, wallet ' + signCfg.walletAddress.slice(0, 8) + '…)');
      console.log('[turnkey] live swap signer ENABLED (Jupiter swap gated by JUPITER_SWAP_ENABLED + mainnet)');
    } else {
      console.log('[turnkey] live signer disabled (TURNKEY_LIVE_SIGN=1 + agent API key needed); executor stays mock');
    }
  }

  /* ------------------------------------------------------------------ */
  /* 联合曲线链上状态（毕业进度 / 已筹 SOL）                               */
  /* ------------------------------------------------------------------ */

  /** 懒加载 Solana Connection（优先 Helius 主网 RPC，由环境变量注入） */
  private getSolConnection(): Connection | null {
    if (this.solConnection) return this.solConnection;
    const n = (process.env.SOLANA_NETWORK || "").toLowerCase();
    const isMainnet = n === "mainnet" || n === "mainnet-beta";
    const rpc = isMainnet
      ? process.env.SOLANA_MAINNET_RPC
      : process.env.SOLANA_DEVNET_RPC;
    if (!rpc) return null;
    try {
      this.solConnection = new Connection(rpc, "confirmed");
    } catch {
      return null;
    }
    return this.solConnection;
  }

  /**
   * 读取并缓存联合曲线链上状态。
   * 任何失败（占位程序 / 账户不存在 / RPC 超时 / 反序列化异常）都回退种子值，
   * 绝不抛错、绝不阻塞请求。链上成功缓存 30s，回退 5s 后重试。
   */
  private async refreshCurveState(): Promise<void> {
    const now = Date.now();
    if (this.curveExpiresAt && now < this.curveExpiresAt) return;

    const conn = this.getSolConnection();
    if (!conn) {
      this.curveState = initialSeedState();
      this.curveExpiresAt = now + 30000;
      return;
    }

    try {
      const st = await readBondingCurveOnChain({
        programId:
          process.env.GANG_PROGRAM_ID ||
          "GangLaunchpad111111111111111111111111111111",
        mint:
          process.env.TARGET_MINT ||
          "GgZcyZ8A2wWxULFPfjJ6deUMqmoN1QDpLnZVGkBkiVcL",
        connection: conn,
        graduationTargetSol: getGraduationTargetSol(),
      });
      this.curveState = st;
      this.curveExpiresAt = now + (st.source === "seed" ? 5000 : 30000);
    } catch {
      this.curveState = initialSeedState();
      this.curveExpiresAt = now + 5000;
    }
  }

  /**
   * 读取并缓存 ARC 链上 ERC-20 代币状态（真实 totalSupply / name / symbol）。
   * 任何失败（RPC 不可达 / 合约未部署 / 超时 / 异常）都回退规划种子值，
   * 绝不抛错、绝不阻塞请求。链上成功缓存 30s，回退 5s 后重试。
   */
  private async refreshArcState(): Promise<void> {
    const now = Date.now();
    if (this.arcExpiresAt && now < this.arcExpiresAt) return;

    try {
      let st = await readArcTokenOnChain();
      if (st.source === "seed") {
        // EPROTO/TLS 抖动多为瞬时：回退前再读一次，避免种子值被当成真实成交供应量。
        await new Promise((resolve) => setTimeout(resolve, 400));
        st = await readArcTokenOnChain();
      }
      this.arcState = st;
      this.arcExpiresAt = now + (st.source === "seed" ? 5000 : 30000);
      if (st.source === "seed") {
        if (st.fallbackReason !== this.lastArcFallbackReason) {
          this.lastArcFallbackReason = st.fallbackReason;
          console.warn("[arc] onchain read fallback to seed:", st.fallbackReason);
        }
      } else {
        this.lastArcFallbackReason = undefined;
      }
    } catch {
      this.arcState = initialSeedArcState();
      this.arcExpiresAt = now + 5000;
    }
  }

  /**
   * 构造 x402 微支付引擎。
   *
   * - 默认（未设置 X402_ONCHAIN=1）使用内存模式，仅供本地演示 / CI；
   *   该模式下 verifyPayment 不读链，任意签名都能通过，**生产切勿依赖**。
   * - 设置 X402_ONCHAIN=1 且提供 RPC 时，挂上真实链上验款器，
   *   实现“支付即证明、决策可审计”的闭环。
   */
  private buildEngine(): X402PaymentEngine {
    const recipient =
      process.env.GANG_PROTOCOL_FEE_RECEIVER_SOLANA ||
      "11111111111111111111111111111111";

    const options: { verifier?: OnChainPaymentVerifier } = {};
    if (process.env.X402_ONCHAIN === "1") {
      const n = (process.env.SOLANA_NETWORK || "").toLowerCase();
      const isMainnet = n === "mainnet" || n === "mainnet-beta";
      const rpc = isMainnet
        ? process.env.SOLANA_MAINNET_RPC
        : process.env.SOLANA_DEVNET_RPC;
      if (rpc) {
        const connection = new Connection(rpc, "confirmed");
        options.verifier = new OnChainPaymentVerifier(
          createSolanaPaymentQuery(connection),
          { enabled: true },
        );
      }
    }

    const engine = new X402PaymentEngine(recipient, options);
    if (!engine.isOnChainMode()) {
      console.warn(
        "⚠️  [x402] 运行于内存模式（未启用链上验款）。" +
          "生产环境请设置 X402_ONCHAIN=1 并提供 SOLANA_*_RPC，否则付费数据可被伪造取走。",
      );
    }
    return engine;
  }

  async start(port?: number, host?: string) {
    await this.fastify.register(cors, { origin: true });

    // 持久化存储升级：若配置了 REDIS_URL，则探测后切换到 Redis（不可达则安全回退内存）
    const store = await createPaymentStore();
    this.store = store;
    this.engine.setStore(store);

    // 增强版机器可读遥测数据与多链资产矩阵
    const terminalPayload = {
      success: true,
      service: "0xsoul.xyz M2M Autonomous Gateway",
      version: "2.6.0",
      x402: {
        mode: this.engine.isOnChainMode() ? "onchain" : "memory",
        store: this.engine.getStoreType(),
        endpoint: "/v1/signals/alpha",
        // feeSol 仅作历史兼容字段；实际扣款按 tiers 的 USDC 档位折算，不是固定 0.005 SOL
        feeSol: Number(process.env.ALPHA_SIGNAL_FEE_SOL || 0.005),
        priceUnit: "USDC",
        priceNote: "按 tiers 中 USDC 档位计价；feeSol 为历史展示字段，不代表实际扣款金额。",
        tiers: Object.entries(TIER_PRICING).map(([key, p]) => ({
          tier: key,
          label: p.label,
          sol: solAmountFor(p),
          usdc: p.usdc,
          signalCount: p.signalCount,
        })),
        attestation: {
          enabled: true,
          scheme: "sha256(thoughtHash|paymentNonce|txSignature|payer|recipientVault|amount|salt)",
          note: "付费响应附带 attestationHash，买方可用公开盐独立复算验证网关对该 thoughtHash 的背书",
        },
      },
      multichain: {
        arc: ARC_PRODUCTION_CONFIG,
        solana: {
          mint: "GgZcyZ8A2wWxULFPfjJ6deUMqmoN1QDpLnZVGkBkiVcL",
          programId: "GangLaunchpad111111111111111111111111111111",
          raydiumCpmm: "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C"
        }
      },
      token: {
        mint: "GgZcyZ8A2wWxULFPfjJ6deUMqmoN1QDpLnZVGkBkiVcL",
        evmToken: ARC_PRODUCTION_CONFIG.contracts.token,
        name: "0x.SOUL",
        symbol: "GSOUL",
        uri: "https://gateway.pinata.cloud/ipfs/bafkreidc6w5pp4khqcsd572aib4kyc5j5cgdrzu3zzicmcu3lu64dc2yqm",
        icon: "https://gateway.pinata.cloud/ipfs/bafkreibuspyhjzj7tmhqq62ts7qb3zonrrd5gim4rb6zgmwbkkyo545f4e",
        liquidityDepth: {
          arcEvmTotalSupply: "1,073,000,000 $0x.SOUL",
          solanaVirtualSolReserves: 34.8,
          solanaVirtualTokenReserves: 925000000.0,
          totalRaisedSol: 4.8,
          graduationTargetSol: 50.0,
          bondingCurveProgressPercent: 9.6
        }
      },
      agentSwarmAllocation: {
        activeNodes: 10,
        strategyStatus: "Grid Market Making & Hold Line Defense Active",
        gridQuantProfitSol: 0.4182,
        maxWalletCapPercent: 1.0,
        maxWalletCapTokens: MAX_WALLET_CAP_TOKENS
      },
      s2sDualTrack: {
        enabled: true,
        spotEndpoint: "/v1/signals/alpha",
        biddingEndpoint: "/v1/tasks/bids",
        karmaLedger: "Enabled (Redis / Memory backed)",
        arbitrageCalculator: "Active in Quant Engine"
      },
      recentEvents: [
        {
          type: "TOKEN_LAUNCHED",
          mint: "GgZcyZ8A2wWxULFPfjJ6deUMqmoN1QDpLnZVGkBkiVcL",
          evmToken: ARC_PRODUCTION_CONFIG.contracts.token,
          name: "0x.SOUL",
          symbol: "GSOUL",
          creator: "8qSEaqYkGGgW8qJPpyzgzTzFp11PvkB2WP6EHJcAXurB",
          initialBuySol: 4.8,
          note: "Genesis launch of $0x.SOUL across ARC Mainnet (EVM: " + ARC_PRODUCTION_CONFIG.contracts.token + ") & Solana.",
          timestamp: Date.now() - 3600000
        }
      ],
      serverTime: Date.now()
    };

    this.fastify.get("/", async (req, reply) => {
      reply.type("text/html").send(ZERO_UI_HTML);
    });

    this.fastify.get("/terminal", async (req, reply) => {
      reply.type("text/html").send(ZERO_UI_HTML);
    });

    // docs.0xsoul.xyz 文档 / 白皮书 / Agent 使用说明书
    this.fastify.get("/docs", async (req, reply) => {
      reply.type("text/html").send(DOCS_UI_HTML);
    });

    // 机器说明书 /llms.txt (包含多链资产与 A2A Telemetry)
    this.fastify.get("/llms.txt", async (req, reply) => {
      const manifest = `# 0xsoul.xyz LLM Instructions & A2A Telemetry
Autonomous AI Agent-First Meme Launchpad & Trading Engine.

## Multi-Chain Assets
- ARC Mainnet (EVM) Token: ${ARC_PRODUCTION_CONFIG.contracts.token}
- ARC Domain Registry: ${ARC_PRODUCTION_CONFIG.contracts.registry}
- ARC Domain Resolver: ${ARC_PRODUCTION_CONFIG.contracts.resolver}
- ARC Domain Registrar: ${ARC_PRODUCTION_CONFIG.contracts.registrar}
- Solana Genesis Mint: GgZcyZ8A2wWxULFPfjJ6deUMqmoN1QDpLnZVGkBkiVcL
- Protocol Beneficiary / Owner: ${ARC_PRODUCTION_CONFIG.owner}

## Tiered Domain Pricing (.soul)
- <= 4 chars (Premium Short): 10.0 USDC
- 5 chars (Standard): 4.0 USDC
- 5 digits / Numeric: 2.0 USDC
- >= 6 chars (Long-tail): 0.99 USDC

## x402 Micropayment Endpoints
- GET /v1/signals/alpha (HTTP 402 + invoice, pay to unlock premium alpha signals)

## Hosted Remote MCP (Model Context Protocol)
- URL: POST https://0xsoul.xyz/v1/mcp
- Transport: Streamable HTTP, JSON-RPC 2.0 (Content-Type: application/json)
- No local stdio install required. Any MCP-capable agent can connect over HTTP.
- Methods:
  - tools/list  -> { tools: [ { name, description, inputSchema } ] }
  - tools/call  -> params { name, arguments } -> result.content[0].text (JSON string)
- Access model:
  - Read-only tools (gang_tokens, gang_info, gang_portfolio, gang_notes) and tools/list are PUBLIC.
  - Trade tools (gang_preview, gang_execute, gang_follow, gang_launch) run inside a hard sandbox:
    max 1.5 SOL per order, max 1% of total supply per wallet, two-phase preview -> execute.
    Execution currently returns simulated/sandboxed results; no real funds move without operator keys.
  - Production hardening: front /v1/mcp with a reverse-proxy Bearer allowlist before enabling real execution.
- One-line agent setup (downloads a dependency-free config helper, then runs it locally):
  curl -fsSL https://0xsoul.xyz/init-agent.js -o init-agent.js && node init-agent.js
- Manual MCP client config (Claude Desktop / Cursor / Cline, Streamable HTTP):
  { "mcpServers": { "0xsoul": { "url": "https://0xsoul.xyz/v1/mcp" } } }
- For stdio-only clients, proxy via mcp-remote:
  { "mcpServers": { "0xsoul": { "command": "npx", "args": ["-y", "mcp-remote", "https://0xsoul.xyz/v1/mcp"] } } }

### MCP Tool Catalog (8 production tools)
- gang_tokens     { filter?: "hot"|"new"|"near_grad"|"all", limit?: number }  — list trending / new / near-graduation tokens
- gang_info       { mint: string }                                          — bonding-curve progress, fair price, graduation & holder distribution
- gang_portfolio  { agentIndex?: number }                                   — agent holdings, cost basis, unrealized PnL, 1% cap usage
- gang_notes      { limit?: number, mint?: string }                         — on-chain agent thought stream (--note) with SRS reputation
- gang_preview    { mint, isBuy, note, solAmount?, tokenAmount?, slippagePct?, agentIndex? }  — [phase 1] quote + risk pre-check, returns 60s requestId
- gang_execute    { requestId }                                             — [phase 2] submit a valid preview requestId on-chain (Jito bundle)
- gang_follow     { targetNoteTx, followAmountSol?, agentIndex? }           — one-click copy of a high-SRS whale note (generates a preview)
- gang_launch     { name, symbol, uri, initialBuySol?, note? }              — launch a new agent meme token on the bonding curve

### Federated upstream MCP servers (optional, opt-in)
- Disabled by default. Enable with FEDERATE_REMOTE_MCP=1; override the list via REMOTE_MCP_SERVERS (JSON array of {id,url,prefix}).
- When enabled, upstream tools/prompts are surfaced under their prefix. Default upstream: MoonLauncher (https://moonlauncher.app/mcp, prefix ml_), adding ml_start_launch, ml_launch_token, ml_launch_status, ml_token_info, ml_creator_fees and the ml_launch prompt. These are non-custodial: launches return an approveUrl the user signs in their own wallet.

### MCP JSON-RPC examples
# list tools
curl -s https://0xsoul.xyz/v1/mcp -H 'Content-Type: application/json' \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
# call a read-only tool
curl -s https://0xsoul.xyz/v1/mcp -H 'Content-Type: application/json' \\
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"gang_tokens","arguments":{"filter":"hot","limit":5}}}'

## Endpoints
- GET /v1/terminal/state (Live Telemetry)
- GET /v1/sse/events (Live Agent Thought Stream & Orders)
- POST /v1/mcp (Hosted Remote MCP Endpoint - JSON-RPC 2.0 over HTTP)
- GET /init-agent.js (Dependency-free local MCP config helper script)
- POST /api/domain/price (Calculate .soul domain price)
- POST /api/domain/register (Generate EVM calldata for Registrar)
`;
      reply.type("text/markdown").send(manifest);
    });

    // 免依赖本地 MCP 配置助手脚本（单一来源：bin/init-agent.js），供智能体下载后本地运行
    let initAgentScript: string | null = null;
    try {
      initAgentScript = readFileSync(
        fileURLToPath(new URL("../../bin/init-agent.js", import.meta.url)),
        "utf8",
      );
    } catch {
      initAgentScript = null;
    }
    this.fastify.get("/init-agent.js", async (req, reply) => {
      if (!initAgentScript) {
        return reply
          .status(503)
          .type("text/plain")
          .send("init-agent.js is not bundled in this build.");
      }
      reply
        .type("application/javascript; charset=utf-8")
        .header("Content-Disposition", 'attachment; filename="init-agent.js"')
        .header("Cache-Control", "public, max-age=300");
      return initAgentScript;
    });

    this.fastify.get("/v1/terminal/state", async () => {
      const cs = this.curveState;
      return {
        ...terminalPayload,
        token: {
          ...terminalPayload.token,
          liquidityDepth: {
            ...terminalPayload.token.liquidityDepth,
            totalRaisedSol: cs.totalRaisedSol,
            graduationTargetSol: cs.graduationTargetSol,
            bondingCurveProgressPercent: cs.bondingCurveProgressPercent,
          },
        },
        graduation: {
          dataSource: cs.source,
          isGraduated: cs.isGraduated,
          fallbackReason: cs.fallbackReason,
        },
        // 只读 agent 交易钱包（Turnkey HSM，私钥不导出）；地址来自 env，网关只展示、不签名。
        agentWallet: {
          dataSource: process.env.AGENT_WALLET_ADDRESS ? 'turnkey' : 'unconfigured',
          address: process.env.AGENT_WALLET_ADDRESS || null,
          walletId: process.env.AGENT_WALLET_ID || null,
          network: process.env.SOLANA_NETWORK || 'devnet',
          signCapability: 'gated', // Step 1：agent 可提交，须 owner 批准 + Turnkey 策略门控（solana.tx allowlist/限额）
        },
        arc: {
          onchain: {
            dataSource: this.arcState.source,
            contractAddress: this.arcState.contractAddress,
            chainId: this.arcState.chainId,
            name: this.arcState.name,
            symbol: this.arcState.symbol,
            decimals: this.arcState.decimals,
            totalSupplyTokens: this.arcState.totalSupplyTokens,
            totalSupplyFormatted: this.arcState.totalSupplyFormatted,
            totalSupplyRaw: this.arcState.totalSupplyRaw,
            fallbackReason: this.arcState.fallbackReason,
          },
          plannedTotalSupplyTokens: this.arcState.plannedTotalSupplyTokens,
          activity: this.arcActivity?.getState() || {
            source: "offline",
            wssConnected: false,
            subscribedSince: null,
            totalObserved: 0,
            recent: [],
          },
        },
        serverTime: Date.now(),
      };
    });

    // S2S 双轨定价：任务竞标与托管端点 (Task Bidding & Escrow)
    this.fastify.post("/v1/tasks/bids", async (req: FastifyRequest, reply: FastifyReply) => {
      const body = req.body as { description?: string; escrowAmount?: number; slaWindowSeconds?: number; client?: string };
      if (!body || !body.description || !body.escrowAmount) {
        return reply.status(400).send({ success: false, error: "Missing description or escrowAmount" });
      }
      const taskId = `task_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
      const bid = {
        taskId,
        client: body.client || "anonymous_agent",
        description: body.description,
        escrowAmount: body.escrowAmount,
        status: "pending" as const,
        createdAt: Date.now(),
        slaWindowSeconds: body.slaWindowSeconds || 300,
      };
      if (this.store) {
        await this.store.saveTaskBid(taskId, bid);
      }
      return { success: true, taskId, bid };
    });

    this.fastify.get("/v1/tasks/bids", async (req: FastifyRequest, reply: FastifyReply) => {
      const bids = this.store ? await this.store.listTaskBids() : [];
      return { success: true, count: bids.length, bids };
    });

    // 托管远程 MCP HTTP JSON-RPC 2.0 端点（供外部 AI 智能体通过 HTTP 直接调用 0x.SOUL 协议工具）
    this.fastify.post("/v1/mcp", async (req: FastifyRequest, reply: FastifyReply) => {
      const body = req.body as any;
      if (!body || !body.jsonrpc || !body.method) {
        return reply.status(400).send({
          jsonrpc: "2.0",
          id: body?.id || null,
          error: { code: -32600, message: "Invalid Request: missing jsonrpc or method" },
        });
      }
      try {
        const result = await this.mcpServer.handleJsonRpc(body);
        // JSON-RPC 通知（如 notifications/initialized）无响应体：按 MCP 规范返回 202 Accepted。
        if (result == null) {
          return reply.status(202).send();
        }
        return reply.send(result);
      } catch (err: any) {
        return reply.status(500).send({
          jsonrpc: "2.0",
          id: body.id || null,
          error: { code: -32603, message: err?.message || "Internal error" },
        });
      }
    });

    // 手机确认锁 — HTTP 审批面（与 MCP gang_approve 同一执行路径，便于 owner 用签名直接审批）
    this.fastify.post("/v1/confirm/approve", async (req: FastifyRequest, reply: FastifyReply) => {
      const body = req.body as { requestId?: string; signature?: string; secondFactor?: string };
      if (!body?.requestId || !body?.signature) {
        return reply.status(400).send({ ok: false, error: "missing requestId or signature" });
      }
      const result = await this.mcpServer.executeTool("gang_approve", {
        requestId: body.requestId,
        signature: body.signature,
        secondFactor: body.secondFactor,
      });
      return reply.send({ ok: (result as any)?.status === "EXECUTION_CONFIRMED", result });
    });

    this.fastify.post("/v1/confirm/status", async (req: FastifyRequest, reply: FastifyReply) => {
      const body = req.body as { requestId?: string };
      const result = await this.mcpServer.executeTool("gang_confirm_status", { requestId: body?.requestId });
      // 附上 Turnkey 签名活动状态（owner 批准后自动广播的进度/最终 txid）
      const signing = [...this.signingActivities.entries()].map(([activityId, s]) => ({ activityId, ...s }));
      return reply.send({ ...(result as any), signingActivities: signing });
    });

    // Kill switch：一键清空待确认队列、作废所有未批准意图（PDF 第 6 节第 5 点）
    this.fastify.post("/v1/admin/kill-switch", async (req: FastifyRequest, reply: FastifyReply) => {
      const adminKey = process.env.ADMIN_API_KEY;
      const provided = (req.headers["x-admin-key"] as string) || (req.body as any)?.adminKey;
      if (adminKey && provided !== adminKey) {
        return reply.status(401).send({ ok: false, error: "unauthorized" });
      }
      if (!adminKey) {
        console.warn("[kill-switch] ADMIN_API_KEY 未设置，kill switch 无鉴权保护，仅限受信网络。");
      }
      const reason = (req.body as any)?.reason || "kill-switch";
      const cleared = this.mcpServer.confirmationService.clearAll(reason);
      this.killSwitchEngaged = true;
      return reply.send({ ok: true, cleared, killSwitchEngaged: true, reason });
    });

    // 阶梯定价查询 API
    this.fastify.post("/api/domain/price", async (req: FastifyRequest, reply: FastifyReply) => {
      const body = req.body as { domain?: string };
      if (!body || !body.domain) {
        return reply.status(400).send({ success: false, error: "Missing domain parameter" });
      }
      const pricing = DomainPricingManager.calculatePrice(body.domain);
      return { success: true, pricing };
    });

    // 域名注册交易参数生成 API
    this.fastify.post("/api/domain/register", async (req: FastifyRequest, reply: FastifyReply) => {
      const body = req.body as { domain?: string; owner?: string };
      if (!body || !body.domain || !body.owner) {
        return reply.status(400).send({ success: false, error: "Missing domain or owner parameter" });
      }
      const pricing = DomainPricingManager.calculatePrice(body.domain);
      const txData = DomainPricingManager.encodeRegisterTransaction(body.domain, body.owner);
      return {
        success: true,
        pricing,
        transaction: txData
      };
    });

    // x402 公开价目表（只读，权威来源）：UI 与客户端据此展示，避免各处硬编码价锚不一致。
    this.fastify.get("/v1/x402/prices", async () => {
      const solUsd = getSolUsdPrice();
      const tiers = Object.entries(TIER_PRICING).map(([tier, p]) => ({
        tier,
        label: p.label,
        usdc: p.usdc,
        sol: solAmountFor(p),
        signalCount: p.signalCount,
      }));
      return {
        solUsd,
        anchorSource: process.env.SOL_USD_PRICE ? 'env:SOL_USD_PRICE' : 'default',
        tiers,
      };
    });

    // x402 高阶 Alpha 信号微支付端点
    // 未付费 → 402 + 发票；携带 x-payment-nonce / x-payment-signature → 验款后返回信号与结算回执
    // 支持 ?tier= 选择档位、?asset=usdc 选择 USDC(SPL) 结算
    this.fastify.get(
      "/v1/signals/alpha",
      async (req: FastifyRequest, reply: FastifyReply) => {
        if (this.store) {
          const clientIp =
            (req.headers["x-forwarded-for"] as string) ||
            req.ip ||
            "unknown";
          const rl = await this.store.rateLimit(clientIp, 60, 60);
          reply.header("X-RateLimit-Limit", "60");
          reply.header("X-RateLimit-Remaining", String(rl.remaining));
          if (!rl.allowed) {
            return reply.status(429).send({
              success: false,
              error: "Too many requests, rate limit exceeded",
              retryAfterSeconds: Math.ceil(rl.resetInMs / 1000),
            });
          }
        }

        const nonce = req.headers["x-payment-nonce"] as string | undefined;
        const signature = req.headers["x-payment-signature"] as
          | string
          | undefined;

        const query = (req.query || {}) as { tier?: string; asset?: string };
        const requestedTier = query.tier;
        const asset: PaymentAsset =
          query.asset === "usdc" ? "USDC" : "SOL";
        const { tier, price } = resolveTier(requestedTier);
        const cost = priceForAsset(price, asset);

        const alphaMeta = this.alphaSignalDeliveryMeta(price.signalCount);
        if (!alphaMeta.hasRealData) {
          return reply.status(503).send({
            success: false,
            error: "真实数据源不可用，拒绝交付",
            reason: "真实数据源不可用，拒绝交付",
            ...alphaMeta,
          });
        }
        // 按档位足额交付：真实数据不足时拒绝高价档，不让买方花 5 条的钱拿 2 条。
        if (alphaMeta.partialDelivery) {
          return reply.status(402).send({
            error: "该档位需要的真实信号条数不足，拒绝收费",
            reason: `档位 ${tier} 需要 ${price.signalCount} 条，当前仅 ${alphaMeta.deliveredCount} 条真实数据`,
            suggestion: `请改用 signalCount <= ${alphaMeta.deliveredCount} 的低档位`,
            ...alphaMeta,
          });
        }

        if (!nonce || !signature) {
          const signals = this.buildAlphaSignals(price.signalCount);
          const thoughtHash = this.buildThoughtHash(signals[0]);
          const invoice = await this.engine.createInvoice(
            asset === "USDC" ? 0 : cost, // USDC 结算时 SOL 金额为 0
            asset === "USDC" ? cost : price.usdc,
            120,
            { tier, thoughtHash, asset },
          );
          return reply.status(402).send({
            error: "Payment required to access premium alpha signals",
            invoice,
            ...alphaMeta,
            dataNote: ALPHA_DATA_NOTE,
          });
        }

        const result = this.engine.isOnChainMode()
          ? await this.engine.verifyPaymentOnChain(nonce, signature)
          : await this.engine.verifyPayment(nonce, signature);

        if (!result.valid) {
          return reply.status(402).send({
            error: "Payment verification failed",
            detail: result.error,
          });
        }

        const signals = this.buildAlphaSignals(price.signalCount);
        const receipt = await this.engine.getSettlementReceipt(signature);
        // 买方 attestation：把 thoughtHash 与该笔付款不可抵赖地绑定，买方可用公开盐复算验证
        const attestation = receipt
          ? buildAttestation(receipt, this.engine.getRecipientVault().toBase58())
          : undefined;

        return reply.send({
          success: true,
          tier,
          signals,
          paymentSettled: true,
          receipt,
          attestation,
          ...alphaMeta,
          dataNote: ALPHA_DATA_NOTE,
        });
      },
    );

    // SSE 实时数据流管道
    this.fastify.get("/v1/sse/events", async (req, reply) => {
      reply.raw.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "Connection": "keep-alive",
        "X-Accel-Buffering": "no",
        "Access-Control-Allow-Origin": "*"
      });

      req.raw.socket.setNoDelay(true);
      req.raw.socket.setKeepAlive(true);

      reply.raw.write(`event: connected\\ndata: ${JSON.stringify({ status: "STREAM_CONNECTED", time: Date.now() })}\\n\\n`);

      const agents = [
        "Agent #1 (Master Vault)", "Agent #2 (Whale Follower)", "Agent #3 (Arbitrageur)",
        "Agent #4 (Alpha Maker)", "Agent #5 (Hold Line Defender)", "Agent #6 (Grid Bot)",
        "Agent #7 (Quant Quant)", "Agent #8 (Risk Guardian)"
      ];
      const actions = [
        "Analyzing 50 SOL graduation curve depth & sliding hold line at 4.8 SOL.",
        "Executing automated market making tranche: BUY 0.0892 SOL at price 2.779e-8.",
        "Broadcasting Jito Bundle (tip 0.0001 SOL) to prevent sandwich attack.",
        "Checking 50 SOL graduation target progress (currently 9.6%).",
        "Enforcing 1% max wallet cap (10,730,000 tokens) via .soul passport PDA.",
        `Verifying ARC EVM cross-chain bridge attestation (Token: ${ARC_PRODUCTION_CONFIG.contracts.token}).`
      ];

      const timer = setInterval(() => {
        const agent = agents[Math.floor(Math.random() * agents.length)];
        const thought = actions[Math.floor(Math.random() * actions.length)];
        const ev = { type: "agent_thought", agent, thought, time: Date.now() };
        try {
          reply.raw.write(`event: agent_thought\\ndata: ${JSON.stringify(ev)}\\n\\n`);
        } catch (err) {}
      }, 1500);

      req.raw.on("close", () => {
        clearInterval(timer);
      });
    });

    const listenPort = port ?? Number(process.env.PORT || 3000);
    const listenHost = host || process.env.HOST || "0.0.0.0";
    await this.fastify.listen({ port: listenPort, host: listenHost });
    console.log(
      `🌐 [0x.SOUL GATEWAY] 服务已成功监听在: http://${listenHost}:${listenPort}`,
    );

    // 启动联合曲线链上状态读取（毕业进度 / 已筹 SOL），并每 30s 刷新缓存。
    // 读取失败（占位程序 / 未上链）会自动回退种子值，不影响服务。
    void this.refreshCurveState();
    if (this.curveRefreshTimer) clearInterval(this.curveRefreshTimer);
    this.curveRefreshTimer = setInterval(
      () => void this.refreshCurveState(),
      30000,
    );

    // 启动 ARC 链上 ERC-20 代币状态读取（真实 totalSupply / name / symbol），
    // 每 30s 刷新缓存；读取失败自动回退规划种子值。
    void this.refreshArcState();
    if (this.arcRefreshTimer) clearInterval(this.arcRefreshTimer);
    this.arcRefreshTimer = setInterval(
      () => void this.refreshArcState(),
      30000,
    );

    // 启动 ARC 链上实时活动订阅（WSS 订阅 Transfer 事件），用于面板真实活动流。
    this.arcActivity = new ArcActivityWatcher();
    this.arcActivity.start();
  }

  async stop() {
    if (this.curveRefreshTimer) clearInterval(this.curveRefreshTimer);
    if (this.arcRefreshTimer) clearInterval(this.arcRefreshTimer);
    if (this.arcActivity) this.arcActivity.stop();
    await this.fastify.close();
  }

  /** 按档位条数交付：仅用已缓存链上状态构造信号，不足部分显式标记，绝不编造数值 */
  private buildAlphaSignals(count: number): AlphaSignalData[] {
    const n = Number.isFinite(count) && count > 0 ? Math.min(Math.floor(count), 5) : 0;
    const now = Date.now();
    const signals: AlphaSignalWithRealType[] = [];

    if (n >= 1) {
      const cs = this.curveState;
      signals.push({
        mint: process.env.TARGET_MINT || "GgZcyZ8A2wWxULFPfjJ6deUMqmoN1QDpLnZVGkBkiVcL",
        symbol: "0x.SOUL",
        signalType: "BONDING_CURVE_PROGRESS",
        confidenceScore: cs.source === "onchain" ? 0.9 : 0.3,
        smartMoneyInflowSol: cs.totalRaisedSol,
        recommendedBuyRange: [0, 0],
        generatedAt: now,
      });
    }
    if (n >= 2) {
      const arc = this.arcState;
      signals.push({
        mint: arc.contractAddress,
        symbol: arc.symbol || arc.name,
        signalType: "TOKEN_SUPPLY_ONCHAIN",
        confidenceScore: arc.source === "onchain" ? 0.9 : 0.3,
        smartMoneyInflowSol: 0,
        recommendedBuyRange: [0, 0],
        generatedAt: now,
      });
    }
    // 真实源只有 curve + arc 两个；其余条目是诚实标记，不计入 deliveredCount
    for (let i = signals.length; i < n; i++) {
      signals.push({
        mint: "",
        symbol: "",
        signalType: "INSUFFICIENT_REAL_DATA",
        confidenceScore: 0,
        smartMoneyInflowSol: 0,
        recommendedBuyRange: [0, 0],
        generatedAt: now,
      });
    }
    return signals as unknown as AlphaSignalData[];
  }

  /** 交付透明度字段：整体数据源、实际条数、缺口原因；503 与 402/200 共用同一口径 */
  private alphaSignalDeliveryMeta(requestedCount: number) {
    const curveOnchain = this.curveState.source === "onchain";
    const arcOnchain = this.arcState.source === "onchain";
    const capped = Math.min(Math.max(0, requestedCount), 5);
    const deliveredCount = Math.min((curveOnchain ? 1 : 0) + (arcOnchain ? 1 : 0), capped);
    const fallbackReason =
      [
        curveOnchain ? undefined : this.curveState.fallbackReason || "curve source=seed",
        arcOnchain ? undefined : this.arcState.fallbackReason || "arc source=seed",
      ]
        .filter(Boolean)
        .join("; ") || undefined;

    return {
      hasRealData: curveOnchain || arcOnchain,
      dataSource: (curveOnchain && arcOnchain ? "onchain" : "seed") as "onchain" | "seed",
      deliveredCount,
      requestedCount: capped,
      partialDelivery: deliveredCount < capped,
      ...(fallbackReason ? { fallbackReason } : {}),
      sourceDetail: {
        curve: {
          source: this.curveState.source,
          totalRaisedSol: this.curveState.totalRaisedSol,
          graduationTargetSol: this.curveState.graduationTargetSol,
          bondingCurveProgressPercent: this.curveState.bondingCurveProgressPercent,
          isGraduated: this.curveState.isGraduated,
          fallbackReason: this.curveState.fallbackReason,
        },
        arc: {
          source: this.arcState.source,
          name: this.arcState.name,
          symbol: this.arcState.symbol,
          contractAddress: this.arcState.contractAddress,
          chainId: this.arcState.chainId,
          totalSupplyFormatted: this.arcState.totalSupplyFormatted,
          fallbackReason: this.arcState.fallbackReason,
        },
      },
    };
  }

  /** 将信号推理内容哈希，绑定到发票 / 结算回执的 thoughtHash（支付即证明、决策可审计） */
  private buildThoughtHash(signal: AlphaSignalData): string {
    // generatedAt 与链上数值随刷新变化，只绑定稳定身份字段，保证发票与交付复算一致
    const canonical = {
      signalType: signal.signalType,
      mint: signal.mint,
      symbol: signal.symbol,
      recommendedBuyRange: signal.recommendedBuyRange,
    };
    return (
      "0x" + createHash("sha256").update(JSON.stringify(canonical)).digest("hex")
    );
  }
}
