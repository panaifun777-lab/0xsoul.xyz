# 0xsoul.xyz SEO 与搜索曝光可执行方案（30 天）

> 文档性质：**只读分析 + 加法方案**。所有建议均为"加 meta / 加路由 / 加文档"，不改动现有交易逻辑、数据流、支付验签与 MCP 执行路径。
> 证据来源：`src/gateway/zero_ui.ts`（ZERO_UI_HTML / DOCS_UI_HTML）、`src/gateway/server.ts`（全部 Fastify 路由）、`src/x402/pricing.ts`（真实价目）、`docs/08_CLI_AND_MCP_SPEC.md`、`docs/04_AGENT_WALLET_AND_JITO.md`、`docs/06_X402_PAYMENT_AND_SIGNALS.md`、`public/gsoul_token_icon.svg`。

---

## 结论先行（30 秒版）

| # | 动作 | 具体落点 | 预期影响 | 工时 |
|---|---|---|---|---|
| 1 | 给首页/文档页 `<head>` 补 meta description + og + twitter + canonical + JSON-LD | `zero_ui.ts` 第 10 行 `<title>` 之后、第 11 行 `<style>` 之前 | 高 | 3h |
| 2 | 新增 `/sitemap.xml`、`/favicon.ico`、`/robots.txt` 三个只读路由 | `server.ts` `start()` 内，紧跟 `/llms.txt` 路由（第 426–498 行）之后 | 高 | 3h |
| 3 | 升级 `/llms.txt` 内容质量 + 用 FAQPage JSON-LD 做 AI 可引用 Q&A | `server.ts` 第 427–496 行 manifest 模板字符串 | 高 | 4h |
| 4 | 写 3 篇技术博客/文档（MCP / x402 / 钱包确认锁）并接到 `/docs` | `docs/` 新建 3 个 md，`DOCS_UI_HTML` 加导航链接 | 中 | 9h |
| 5 | 30 天分阶段执行 + 搜索引擎提交 + 数据验证 | 见文末排期 | — | 合计约 38h |

**核心判断**：当前站点最大问题不是"内容不够"，而是**机器可读层几乎为零**——0 meta description、0 og、0 canonical、0 h1、sitemap/favicon 404。搜索引擎和 AI 爬虫拿不到一句可信的产品描述。补齐这些是"加法"，风险最低、收益最快，应全部排在内容营销之前。

---

## 0. 现状核对（已读代码确认，不重复线上调查）

### 0.1 真实存在的"可被索引页面"（来自 server.ts 路由表）

| 路径 | 类型 | 代码位置 | 是否进 sitemap |
|---|---|---|---|
| `/` | HTML（ZERO_UI_HTML） | server.ts:412-414 | ✅ |
| `/terminal` | HTML（ZERO_UI_HTML，同源） | server.ts:416-418 | ✅（canonical 指 `/`） |
| `/docs` | HTML（DOCS_UI_HTML） | server.ts:421-423 | ✅ |
| `/llms.txt` | text/markdown | server.ts:426-498 | ✅ |
| `/init-agent.js` | JS 下载 | server.ts:510-522 | ❌（工具脚本） |
| `/v1/terminal/state`、`/v1/x402/prices`、`/v1/tasks/bids`、`/v1/signals/alpha`、`/v1/mcp`、`/v1/sse/events`、`/v1/confirm/*`、`/api/domain/*` | JSON/API | server.ts:524-786 | ❌（API 非页面） |

> 重要更正：任务描述中提到的 `/v1/llms.txt` **并不存在**；真实路由是 **`/llms.txt`**（server.ts:426）。`robots.txt`、`sitemap.xml`、`favicon.ico` 在 `server.ts` 中**均无对应路由**（线上 `/robots.txt` 200 由 Cloudflare 或边缘层提供，内容不受本仓库控制）——因此 sitemap 与 robots 的 Sitemap 声明都要用 Fastify 路由显式落地，避免依赖边缘层。

### 0.2 关键事实与数字（用于所有文案/结构化数据，禁止编造）

- 产品：0x.SOUL，Solana + Arc 双链 AI agent 网关；服务名 `0xsoul.xyz M2M Autonomous Gateway`，版本 `2.6.0`（server.ts:338-339）。
- 代币：`0x.SOUL` / `GSOUL`，Solana mint `GgZcyZ8A2wWxULFPfjJ6deUMqmoN1QDpLnZVGkBkiVcL`；ARC EVM 合约见 `ARC_PRODUCTION_CONFIG.contracts.token`。
- x402 四档（src/x402/pricing.ts:53-78，USDC 为权威价，SOL 按 SOL/USD 默认 86.36 动态折算）：
  - Standard Alpha：0.1 USDC / 1 条信号
  - Premium Alpha Sniper：0.25 USDC / 2 条信号（默认档）
  - Whale Alpha：1.0 USDC / 3 条信号
  - Institutional：5.0 USDC / 5 条信号
- x402 端点：`GET /v1/signals/alpha`（未付费返回 402 + invoice；付费头 `x-payment-nonce` / `x-payment-signature`）；价目权威来源 `GET /v1/x402/prices`。
- 付费响应带 `attestationHash`，方案 `sha256(thoughtHash|paymentNonce|txSignature|payer|recipientVault|amount|salt)`，买方可用公开盐复算（server.ts:352-356, 772-775）。
- MCP：`POST /v1/mcp`，Streamable HTTP + JSON-RPC 2.0；8 个生产工具（gang_tokens / gang_info / gang_portfolio / gang_notes / gang_preview / gang_execute / gang_follow / gang_launch）；只读工具与 tools/list 公开；交易工具沙箱硬顶 **单笔 1.5 SOL、单钱包 1% 供应量、preview→execute 两阶段（60 秒 requestId）**；GET /v1/mcp 为 404（仅 POST）。
- Agent 钱包确认锁：Squads v4 冷库 3/5 多签 + Turnkey HSM 交易子钱包（docs/04：BIP44 `m/44'/501'/agent_index'/0'`，10 个 agent）；`signCapability: 'gated'`（server.ts:548）；提交后状态 `AWAITING_OWNER` → owner 在 Turnkey 侧批准 → 后台自动广播为 `BROADCASTED` 并附 txid（server.ts:134-153）；HTTP 审批面 `POST /v1/confirm/approve`、`POST /v1/confirm/status`，对应 MCP `gang_approve` / `gang_confirm_status`；另有 `POST /v1/admin/kill-switch` 一键作废未批准意图（server.ts:629-665）。
- 图标资产：`public/gsoul_token_icon.svg`（512×512 SVG，含 "0x .SOUL" 字标）；IPFS 图标 URL（server.ts:372）：`https://gateway.pinata.cloud/ipfs/bafkreibuspyhjzj7tmhqq62ts7qb3zonrrd5gim4rb6zgmwbkkyo545f4e`。

---

## 1. 首页 / on-page SEO 补齐（最高优先级）

### 1.1 放哪里

文件：`D:/桌面迁移_2026-11-07/0X.soul/src/gateway/zero_ui.ts`

- `ZERO_UI_HTML` 定义在第 5 行，`<head>` 在第 7 行，现有内容只有 3 行：`charset`(8)、`viewport`(9)、`<title>`(10)，紧接着第 11 行就是 `<style>`。
- **插入位置：第 10 行 `</title>` 之后、第 11 行 `<style>` 之前**。这是纯加法，不影响任何 JS/交易逻辑（该 HTML 是模板字符串，注意所有内部双引号需保持合法，不要转义错）。
- `DOCS_UI_HTML` 同样处理：第 1728 行 `</title>` 之后、第 1729 行 `<style>` 之前，用 1.4 节的文档页版本（canonical 指 `/docs`，JSON-LD 改用 FAQPage + 同一 SoftwareApplication）。
- 同时把 `<html lang="zh-CN">`（第 6 行、1724 行）保留即可，双语靠 meta 与 JSON-LD 的 alternateName 表达，不改正文语言。

### 1.2 首页精确 `<head>` 补充代码（中文主版）

```html
  <meta name="description" content="0x.SOUL 是部署在 Solana 与 Arc 双链的 AI Agent 网关：通过托管 MCP 工具、x402 微支付 Alpha 信号流与 Zero-UI 蜂群看板，让机器自主发现、交易与结算。只读工具免费开放，付费信号低至 0.1 USDC。">
  <meta name="keywords" content="AI Agent 网关,MCP 工具,x402 微支付,Solana,Arc,链上信号,Zero-UI,自主交易,0x.SOUL">
  <meta name="robots" content="index,follow,max-snippet:-1,max-image-preview:large">
  <link rel="canonical" href="https://0xsoul.xyz/">
  <link rel="alternate" hreflang="zh-CN" href="https://0xsoul.xyz/">
  <link rel="alternate" hreflang="en" href="https://0xsoul.xyz/?lang=en">
  <link rel="alternate" hreflang="x-default" href="https://0xsoul.xyz/">
  <link rel="icon" href="/favicon.ico" sizes="any">
  <link rel="icon" type="image/svg+xml" href="/favicon.svg">

  <!-- Open Graph -->
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="0x.SOUL">
  <meta property="og:locale" content="zh_CN">
  <meta property="og:locale:alternate" content="en_US">
  <meta property="og:url" content="https://0xsoul.xyz/">
  <meta property="og:title" content="0x.SOUL // 蜂群指挥中心与 M2M 终端">
  <meta property="og:description" content="Solana + Arc 双链 AI Agent 网关：8 个托管 MCP 工具、x402 付费 Alpha 信号、Zero-UI 实时蜂群看板。">
  <meta property="og:image" content="https://gateway.pinata.cloud/ipfs/bafkreibuspyhjzj7tmhqq62ts7qb3zonrrd5gim4rb6zgmwbkkyo545f4e">
  <meta property="og:image:width" content="512">
  <meta property="og:image:height" content="512">
  <meta property="og:image:alt" content="0x.SOUL 官方图标：霓虹圆环与 0x.SOUL 字标">

  <!-- Twitter / X -->
  <meta name="twitter:card" content="summary">
  <meta name="twitter:site" content="@0xsoul">
  <meta name="twitter:title" content="0x.SOUL // AI Agent 网关与 M2M 终端">
  <meta name="twitter:description" content="8 个 MCP 工具 + x402 微支付信号 + 双链蜂群终端，让 AI agent 自主交易与结算。">
  <meta name="twitter:image" content="https://gateway.pinata.cloud/ipfs/bafkreibuspyhjzj7tmhqq62ts7qb3zonrrd5gim4rb6zgmwbkkyo545f4e">

  <!-- JSON-LD: SoftwareApplication -->
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    "name": "0x.SOUL",
    "alternateName": ["0xsoul.xyz", "0x.SOUL M2M Autonomous Gateway"],
    "url": "https://0xsoul.xyz/",
    "applicationCategory": "DeveloperApplication",
    "applicationSubCategory": "AI Agent Gateway / MCP Server",
    "operatingSystem": "Web, HTTP JSON-RPC 2.0, Streamable HTTP",
    "softwareVersion": "2.6.0",
    "description": "Solana 与 Arc 双链上的 AI Agent 网关，提供托管 MCP 工具、x402 微支付 Alpha 信号流和 Zero-UI 蜂群指挥中心。",
    "inLanguage": ["zh-CN", "en"],
    "image": "https://gateway.pinata.cloud/ipfs/bafkreibuspyhjzj7tmhqq62ts7qb3zonrrd5gim4rb6zgmwbkkyo545f4e",
    "featureList": [
      "托管远程 MCP：POST /v1/mcp，8 个生产工具",
      "x402 微支付：GET /v1/signals/alpha，四档 0.1/0.25/1/5 USDC",
      "Zero-UI 终端：/terminal 与 /v1/terminal/state 实时遥测",
      "Agent 钱包确认锁：Turnkey HSM + owner 批准 + 自动广播"
    ],
    "offers": {
      "@type": "Offer",
      "price": "0",
      "priceCurrency": "USD",
      "description": "只读 MCP 工具与文档免费；x402 Alpha 信号按档位付费。"
    },
    "provider": {
      "@type": "Organization",
      "name": "0x.SOUL",
      "url": "https://0xsoul.xyz/"
    }
  }
  </script>
```

### 1.3 英文版（替换/并列；建议作为 `?lang=en` 或未来 `/en` 版本）

```html
  <meta name="description" content="0x.SOUL is an AI agent gateway on Solana and Arc: hosted MCP tools, x402 pay-per-call alpha signals and a Zero-UI swarm terminal. Read-only tools are free; signals start at 0.1 USDC.">
  <link rel="canonical" href="https://0xsoul.xyz/?lang=en">
  <link rel="alternate" hreflang="en" href="https://0xsoul.xyz/?lang=en">
  <link rel="alternate" hreflang="zh-CN" href="https://0xsoul.xyz/">
  <meta property="og:locale" content="en_US">
  <meta property="og:locale:alternate" content="zh_CN">
  <meta property="og:title" content="0x.SOUL // AI Agent Gateway & M2M Terminal">
  <meta property="og:description" content="An AI agent gateway on Solana + Arc: 8 hosted MCP tools, x402 paid alpha signals, and a real-time Zero-UI swarm dashboard.">
  <meta property="og:url" content="https://0xsoul.xyz/?lang=en">
  <meta name="twitter:title" content="0x.SOUL // AI Agent Gateway & M2M Terminal">
  <meta name="twitter:description" content="8 MCP tools + x402 micropayments + a dual-chain swarm terminal for autonomous agents.">
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    "name": "0x.SOUL",
    "url": "https://0xsoul.xyz/?lang=en",
    "applicationCategory": "DeveloperApplication",
    "softwareVersion": "2.6.0",
    "description": "AI agent gateway on Solana and Arc with hosted MCP tools, x402 micropayment alpha signals and a Zero-UI swarm terminal.",
    "inLanguage": "en"
  }
  </script>
```

### 1.4 字数与格式建议

- `meta description`：中文 **70–90 字**（上面 1.2 版约 82 字），英文 **150–160 字符**；必须包含"AI Agent 网关 / MCP / x402 / Solana / Arc"等高意图词，且带上一个真实数字（8 个工具、0.1 USDC 起）。
- `og:description`：中文 ≤60 字、英文 ≤120 字符，是分享卡片的第二行，不要与 meta description 完全相同。
- `og:image` 必须用**绝对 https URL**；IPFS 网关 URL 已在 server.ts:372 使用，稳定且无需改静态服务。不要用相对路径 `/gsoul_token_icon.svg`——`server.ts` 未注册 `@fastify/static`，相对路径会 404（见第 2 节）。
- `twitter:card` 用 `summary`（图标是 1:1 正方形）；若以后做 1200×630 横图再改 `summary_large_image`。
- H1：当前页面无 h1。ZERO_UI_HTML 是终端 UI，若加 `<h1>` 必须视觉隐藏（如 `position:absolute;clip:rect(0 0 0 0)`），放"0x.SOUL AI Agent 网关"，不破坏 CRT 美学；这是唯一一处需要新增可见 DOM 之外的元素，仍属加法。

### 1.5 文档页 DOCS_UI_HTML 的差异

- canonical 改 `https://0xsoul.xyz/docs`；title 保持第 1728 行原文。
- description：`0x.SOUL 官方文档：托管 MCP 工具目录与 JSON-RPC 示例、x402 微支付协议、Agent 钱包确认锁、Squads v4 + Turnkey HSM 架构与双链部署规范。`
- JSON-LD 用第 3.3 节的 **FAQPage**（放文档页比首页更合适），SoftwareApplication 可省略或保留精简版。
- 加 `<h1>`（同样视觉隐藏）：`0x.SOUL 文档与 Agent 使用说明书`。

---

## 2. `/sitemap.xml` 与 `/favicon.ico`（新增加法路由）

### 2.1 放哪里

文件：`D:/桌面迁移_2026-11-07/0X.soul/src/gateway/server.ts`，在 `start()` 内，`/llms.txt` 路由结束（第 498 行 `});`）之后、`/init-agent.js`（第 500 行）之前插入。三路由都是只读、无状态，**不触碰任何交易/支付/MCP 代码**。

### 2.2 精确伪代码（TypeScript / Fastify）

```ts
    // === SEO 加法路由：sitemap / robots / favicon（无状态，不影响交易） ===
    const SITE = "https://0xsoul.xyz";
    const today = new Date().toISOString().slice(0, 10); // YYYY-MM-DD

    // 可被索引的真实页面（与 server.ts 已有路由一一对应）
    const INDEXABLE = [
      { path: "/",            pri: "1.0", freq: "daily"   },
      { path: "/terminal",    pri: "0.8", freq: "daily"   }, // 同源 ZERO_UI_HTML
      { path: "/docs",        pri: "0.9", freq: "weekly"  },
      { path: "/llms.txt",    pri: "0.7", freq: "weekly"  },
    ];

    this.fastify.get("/sitemap.xml", async (_req, reply) => {
      const urls = INDEXABLE.map(
        (p) => `  <url>\n    <loc>${SITE}${p.path}</loc>\n` +
               `    <lastmod>${today}</lastmod>\n` +
               `    <changefreq>${p.freq}</changefreq>\n` +
               `    <priority>${p.pri}</priority>\n  </url>`
      ).join("\n");
      const xml = `<?xml version="1.0" encoding="UTF-8"?>\n` +
        `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>`;
      return reply.type("application/xml; charset=utf-8")
                  .header("Cache-Control", "public, max-age=3600")
                  .send(xml);
    });

    this.fastify.get("/robots.txt", async (_req, reply) => {
      const txt =
        "User-agent: *\n" +
        "Allow: /\n" +
        // API/双人确认/管理端点禁止抓取，避免爬虫打交易面
        "Disallow: /v1/\n" +
        "Disallow: /api/\n" +
        "Disallow: /init-agent.js\n" +
        `Sitemap: ${SITE}/sitemap.xml\n`;
      return reply.type("text/plain; charset=utf-8")
                  .header("Cache-Control", "public, max-age=3600")
                  .send(txt);
    });

    // favicon.ico：直接用现存 SVG 作为源（512x512，public/gsoul_token_icon.svg）。
    // 浏览器对 ICO 的 SVG 支持有限：稳妥做法是直接返回 SVG 内容并声明 SVG MIME，
    // 同时首页 <link rel="icon" type="image/svg+xml" href="/favicon.svg"> 兜底。
    this.fastify.get(["/favicon.ico", "/favicon.svg"], async (_req, reply) => {
      let svg: string;
      try {
        svg = readFileSync(
          fileURLToPath(new URL("../../public/gsoul_token_icon.svg", import.meta.url)),
          "utf8",
        );
      } catch {
        // 兜底：最小合法 SVG，永不 404
        svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">` +
              `<rect width="64" height="64" rx="12" fill="#0a0518"/>` +
              `<text x="32" y="40" font-size="24" text-anchor="middle" ` +
              `fill="#00f2fe" font-family="monospace">0x</text></svg>`;
      }
      return reply.type("image/svg+xml")
                  .header("Cache-Control", "public, max-age=86400")
                  .send(svg);
    });
```

### 2.3 为什么这样做

- `readFileSync` / `fileURLToPath` 已在 server.ts 第 9–10 行 import，无需新增依赖。
- `public/` 目录在仓库根（与 `src/` 平级），`new URL("../../public/gsoul_token_icon.svg", import.meta.url)` 从 `src/gateway/server.ts` 出发正好指向它；路径与第 504 行 `../../bin/init-agent.js` 的写法一致。
- sitemap **只放真实存在的 4 个页面**（0.1 节已核对）。`/v1/llms.txt` 不存在，坚决不写；API 与 SSE 流对搜索引擎无意义，排除。
- `/terminal` 与 `/` 返回同一份 ZERO_UI_HTML，存在重复内容风险：把 `/terminal` 的 priority 降到 0.8、canonical 统一指 `/`（1.2 节已设），即可规避。
- robots 用 `Disallow: /v1/` 与 `/api/` 保护确认锁/管理端点，纯加法，**不影响浏览器正常调用**（robots 只约束合规爬虫）。

### 2.4 验收命令（部署后跑，属运维验证非代码改动）

```
curl -sI https://0xsoul.xyz/sitemap.xml   # 期望 200 + application/xml
curl -sI https://0xsoul.xyz/favicon.ico   # 期望 200 + image/svg+xml
curl -s  https://0xsoul.xyz/robots.txt    # 期望含 Sitemap: 行
```
BUILD_ID 必须变化且 5 服务 active（遵循既有同步铁律；本方案不改代码本身，落地时按该流程执行）。

---

## 3. AI 搜索曝光（ChatGPT / Perplexity / Google AI Overview）

### 3.1 `/llms.txt` 现状质量诊断（已读 server.ts:427-496 全文）

优点：已有结构清晰的多链资产、`.soul` 定价、x402 端点、MCP 工具目录（8 个工具含参数）、JSON-RPC curl 示例、端点清单——信息密度足够，是很好的底子。

问题（按影响排序）：
1. **开头没有 1–2 句"产品定义"**：第 428 行只有一句 `Autonomous AI Agent-First Meme Launchpad & Trading Engine.`，AI 抽取摘要时容易把它当成营销口号。应改为明确句子：`0x.SOUL is an AI agent gateway on Solana and Arc. It exposes 8 hosted MCP tools over HTTP JSON-RPC and sells alpha signals via x402 micropayments.`
2. **没有 `> Last updated` / `> Canonical` / `> Contact` 元信息块**：llms.txt 约定允许顶部 blockquote 元数据，能显著提升时效可信度。
3. **没有"Start here / 推荐阅读顺序"**：AI 读完不知道该引用哪个页面。加 `## Start here` 指 `/docs`、`/v1/terminal/state`、`/v1/x402/prices`。
4. **MCP 工具只有参数、没有"返回什么/何时用"的自然语言**：补一行典型返回值与 `tools/call` 场景（见 3.2 示例）。
5. **缺少结构化 Q&A**：LLM 引用偏好"问题—答案"对。把 3.3 的 5 条 Q&A 以 `## FAQ` 纯文本形式同步进 llms.txt（与 JSON-LD 同源，保持一致）。
6. 已有 `docs/` 下 22 篇 Markdown（见 0.1 之外），但 llms.txt 没有列出这些文档链接；加 `## Documentation index` 指向公开 URL 可扩大引用面。

### 3.2 llms.txt 顶部改进片段（替换 server.ts 第 427-428 行两行）

```
# 0xsoul.xyz LLM Instructions & A2A Telemetry
> Last updated: 2026-12-08
> Canonical: https://0xsoul.xyz/
> Contact: https://0xsoul.xyz/docs
> Version: 2.6.0

0x.SOUL is an AI agent gateway deployed on Solana and Arc. Any MCP-capable agent can call 8 hosted tools over HTTP JSON-RPC 2.0 (POST /v1/mcp) without local installation, and purchase alpha signals with x402 micropayments (GET /v1/signals/alpha, from 0.1 USDC). Read-only tools and tools/list are public; trade tools run in a hard sandbox (1.5 SOL per order, 1% supply per wallet, two-phase preview -> execute).

## Start here
- Product overview: https://0xsoul.xyz/
- Full docs / whitepaper: https://0xsoul.xyz/docs
- Live telemetry (JSON): https://0xsoul.xyz/v1/terminal/state
- Authoritative price list (JSON): https://0xsoul.xyz/v1/x402/prices
```
其余原内容（435–496 行）保持不变，只在末尾追加 3.3 的 FAQ 纯文本。

### 3.3 FAQPage JSON-LD（加到 `/docs` 页面 head，同时把 Q&A 抄进 llms.txt）

```html
<script type="application/ld+json">
{
  "@context": "https://schema.org",
  "@type": "FAQPage",
  "mainEntity": [
    {
      "@type": "Question",
      "name": "0x.SOUL 的托管 MCP 服务怎么接入，有哪些工具？",
      "acceptedAnswer": { "@type": "Answer", "text": "无需本地安装，向 https://0xsoul.xyz/v1/mcp 发送 JSON-RPC 2.0 请求即可（POST，Streamable HTTP）。tools/list 列出 8 个生产工具：gang_tokens（热门/新币/临近毕业代币列表）、gang_info（曲线进度、公允价、持仓分布）、gang_portfolio（持仓与 1% 上限）、gang_notes（链上思考流与 SRS 声誉）、gang_preview（阶段一报价与风控预审，返回 60 秒有效 requestId）、gang_execute（阶段二携带 requestId 上链）、gang_follow（跟单高声誉巨鲸）、gang_launch（发射新代币）。只读工具与 tools/list 公开，交易工具受硬沙箱限制。" }
    },
    {
      "@type": "Question",
      "name": "x402 付费 Alpha 信号多少钱，如何验证付费结果？",
      "acceptedAnswer": { "@type": "Answer", "text": "GET /v1/signals/alpha 未付费时返回 HTTP 402 与发票；权威价目在 GET /v1/x402/prices。四档以 USDC 计价：Standard Alpha 0.1 USDC（1 条信号）、Premium Alpha Sniper 0.25 USDC（2 条，默认档）、Whale Alpha 1.0 USDC（3 条）、Institutional 5.0 USDC（5 条）；SOL 金额按 SOL/USD 默认 86.36 动态折算。付费后携带 x-payment-nonce 与 x-payment-signature 重放请求，响应含 receipt 与 attestationHash（sha256(thoughtHash|paymentNonce|txSignature|payer|recipientVault|amount|salt)），买方可用公开盐独立复算，验证网关对该推理的背书。" }
    },
    {
      "@type": "Question",
      "name": "Agent 钱包确认锁如何防止 AI 擅自转走资金？",
      "acceptedAnswer": { "@type": "Answer", "text": "0x.SOUL 采用 Squads v4 冷库（3/5 多签）加 Turnkey HSM 交易子钱包集群（BIP44 路径 m/44'/501'/agent_index'/0'）。Agent 只能提交意图，网关状态 signCapability 为 gated：提交后进入 AWAITING_OWNER，必须由 owner 在 Turnkey 侧批准，后台才会自动广播交易并返回 BROADCASTED 与 txid。HTTP 审批面为 POST /v1/confirm/approve 与 POST /v1/confirm/status，对应 MCP 工具 gang_approve 与 gang_confirm_status；紧急情况下 POST /v1/admin/kill-switch 可一键作废全部未批准意图。" }
    },
    {
      "@type": "Question",
      "name": "0x.SOUL 的 MCP 交易沙箱有哪些硬性限制？",
      "acceptedAnswer": { "@type": "Answer", "text": "所有交易类工具在硬沙箱中执行：单笔上限 1.5 SOL、单钱包最多持有代币总供应量的 1%、必须两阶段执行（先 gang_preview 得到 60 秒有效的 requestId，再 gang_execute 提交）。执行走 Jito bundle 防夹。未配置 operator 私钥时执行返回模拟结果，不会真实移动资金；生产启用真实执行前需在 /v1/mcp 前加反向代理 Bearer allowlist。" }
    },
    {
      "@type": "Question",
      "name": "0x.SOUL 运行在哪些链上，代币合约是什么？",
      "acceptedAnswer": { "@type": "Answer", "text": "0x.SOUL 是 Solana 与 Arc 双链系统：Solana Genesis mint 为 GgZcyZ8A2wWxULFPfjJ6deUMqmoN1QDpLnZVGkBkiVcL（Launchpad 程序 GangLaunchpad111111111111111111111111111111）；Arc 主网 EVM 代币合约与域名注册/解析器地址见 /v1/terminal/state 的 multichain.arc 字段与 /llms.txt 的 Multi-Chain Assets 段。" }
    }
  ]
}
</script>
```

### 3.4 AI 曝光机制说明（为什么这样有效）

- **ChatGPT / Perplexity** 大量依赖 Bing/Brave 索引与 llms.txt 类机器说明：1.2 的 meta + 2.2 的 sitemap 保证被抓，3.2 的 llms.txt 定义句保证被正确"理解"，3.3 的问答对保证被"引用"。
- **Google AI Overview** 偏好 FAQPage 结构化数据 + 明确实体（SoftwareApplication）；注意 Google 已收紧 FAQ rich result 展示，但结构化数据仍帮助实体识别，不能保证富摘要——期望值设为"被引用/被正确归类"而非"必定出卡片"。
- 所有问答答案都带真实路径、数字与合约/工具名，AI 引用时可溯源；**不要**为了排名编造价格或功能。

---

## 4. 内容营销最小可行（3 篇，围绕真实能力）

发布策略：优先在项目 `docs/` 建 Markdown（同时把链接加入 `/docs` 页导航与 sitemap 扩展位），再复制到 Dev.to / 掘金 / Mirror 等外部平台，每篇结尾回链 `https://0xsoul.xyz/docs` 与 `https://0xsoul.xyz/llms.txt`。目标不是流量本身，而是让搜索引擎与 AI 抓到"0x.SOUL + MCP / x402 / Agent wallet"的权威叙述。

### 4.1 文章一：《用 0x.SOUL 的托管 MCP 让任意 Agent 在 5 分钟内接入链上交易》

- 文件：`docs/19_BLOG_HOSTED_MCP_QUICKSTART.md`（新建）
- 核心论点：
  1. 传统 MCP 要本地 stdio 安装、管私钥；0x.SOUL 用 `POST https://0xsoul.xyz/v1/mcp` 的 Streamable HTTP 免安装，附 `tools/list` curl 实例（来自 llms.txt 第 483-487 行）与一行配置 `{ "mcpServers": { "0xsoul": { "url": "https://0xsoul.xyz/v1/mcp" } } }`。
  2. 8 个工具分三层：只读（gang_tokens/info/portfolio/notes）→ 预审（gang_preview，60s requestId）→ 受限执行（gang_execute/follow/launch）；把 docs/08 的 tool allowlist 表讲清楚，强调"绝不暴露 EXPORT_PRIVATE_KEY 等红线"。
  3. 硬沙箱数字：1.5 SOL/单笔、1% 供应量/单钱包、Jito 防夹、未配私钥时返回模拟结果——用"可验证的安全边界"建立信任。
- 目标关键词：hosted MCP server、MCP over HTTP、AI agent trading tools、Solana MCP。

### 4.2 文章二：《x402 实战：把 Alpha 信号做成按次付费的机器商品》

- 文件：`docs/20_BLOG_X402_MONETIZATION.md`（新建）
- 核心论点：
  1. 痛点：AI agent 无法用信用卡订阅；x402 用 HTTP 402 + 链上微支付天然适配 M2M。
  2. 完整时序：`GET /v1/signals/alpha` → 402 + invoice → 钱包付款（nonce 作 memo）→ 带 `x-payment-nonce`/`x-payment-signature` 重放 → 200 + signals + receipt；引用 docs/06 时序图与 0.2 节四档真实价格。
  3. 差异化卖点：`attestationHash` 让买方用公开盐复算，实现"付费即证明、决策可审计"；USDC 为权威价、SOL 动态折算避免价格漂移。
  4. 附 `GET /v1/x402/prices` 真实响应字段说明，方便其他开发者照抄。
- 目标关键词：x402 micropayment、HTTP 402 API、pay per call AI、USDC agent payments。

### 4.3 文章三：《为什么 AI 交易 Agent 必须有"确认锁"：Squads v4 + Turnkey HSM 实践》

- 文件：`docs/21_BLOG_AGENT_WALLET_CONFIRMATION_LOCK.md`（新建）
- 核心论点：
  1. 风险：提示词注入 + 单点私钥 = 金库被清空；引用 docs/04 的双层架构图（Squads v4 3/5 多签冷库 + Turnkey HSM 子钱包，BIP44 `m/44'/501'/agent_index'/0'`）。
  2. 确认锁状态机：`AWAITING_OWNER` → owner 批准 → `BROADCASTED`（含 txid），`signCapability: gated`；给出 `POST /v1/confirm/approve` 与 `gang_approve` 的字段（`requestId`、`signature`、`secondFactor`）。
  3. 1% 单钱包上限（10,730,000 tokens，来自 server.ts SSE 文案与 MAX_WALLET_CAP_TOKENS）如何用多子钱包合规建仓；kill-switch 一键作废未批准意图。
- 目标关键词：AI agent wallet security、Turnkey HSM、Squads multisig、prompt injection protection、Jito bundle。

### 4.4 内容接入（保持加法）

- 在 `DOCS_UI_HTML` 的文档列表区（第 1723 行之后的正文中）新增 3 个链接指向上述 md 的公开 URL；不改动任何现有段落。
- 若这些 md 需要在 web 可读，最简做法：在 `server.ts` 增加只读路由 `/docs/:slug.md` 返回 `text/markdown`（同 2.2 模式，从 `docs/` 读文件），并把 3 个 URL 加入 sitemap；该路由同样不触碰交易逻辑。

---

## 5. 30 天执行排期（按优先级，含影响与工时）

> 原则：先机器可读层（第 1 周），再 AI 可引用层（第 2 周），再内容（第 3 周），最后验证与迭代（第 4 周）。每项均为加法；每个代码改动落地时按既有铁律完成本地→VPS→grep→build→restart→BUILD_ID 验证→git 备份同步。

### 第 1 周：机器可读底座（合计约 12h，影响：高）

| 天 | 任务 | 落地文件 | 影响 | 工时 |
|---|---|---|---|---|
| D1 | 首页 `<head>` 补 1.2 中文全套 meta/og/twitter/canonical/JSON-LD；加视觉隐藏 h1 | zero_ui.ts:10-11 | 高 | 2.5h |
| D2 | 文档页补 1.5 head + FAQPage（先放 3.3 的 5 条 Q&A）+ 隐藏 h1 | zero_ui.ts:1728-1729 | 高 | 2h |
| D3 | 实现 `/sitemap.xml`、`/robots.txt` 路由（2.2 伪代码），验证 200/XML | server.ts:498 后 | 高 | 1.5h |
| D4 | 实现 `/favicon.ico` + `/favicon.svg` 路由，验证 SVG 200 与图标正确 | server.ts:498 后 | 中 | 1h |
| D5 | 英文版 head（1.3）作为 `?lang=en` 方案落地（若前端暂不支持多语言，先备好代码不启用，影响降为中） | zero_ui.ts | 中 | 1.5h |
| D6 | 部署 + 全量验证：`curl` 四个 URL、BUILD_ID 变化、三处一致性核查 | 运维 | 高 | 2h |
| D7 | 缓冲/修复（如 canonical 与 hreflang 冲突） | — | — | 1.5h |

### 第 2 周：AI 可发现性（合计约 9h，影响：高）

| 天 | 任务 | 落地文件 | 影响 | 工时 |
|---|---|---|---|---|
| D8 | 重写 llms.txt 顶部（3.2）：定义句 + 元信息 + Start here | server.ts:427-428 | 高 | 1.5h |
| D9 | llms.txt 追加 FAQ 纯文本段（与 3.3 JSON-LD 同源） | server.ts:496 前 | 高 | 1.5h |
| D10 | llms.txt 补"MCP 工具返回什么/何时用"与文档索引链接 | server.ts:467-496 | 中 | 1.5h |
| D11 | 校验 JSON-LD（Google Rich Results Test / Schema validator）两页通过 | 外部工具 | 高 | 1h |
| D12 | 用 ChatGPT / Perplexity 实测提问："0x.SOUL 的 MCP 工具怎么接入？"，记录是否被正确引用 | 外部 | 中 | 1h |
| D13 | 根据实测微调定义句与 FAQ 措辞（保持与代码同源） | server.ts/zero_ui.ts | 中 | 1.5h |
| D14 | 部署验证 + 缓冲 | 运维 | 高 | 1h |

### 第 3 周：内容最小可行（合计约 11h，影响：中）

| 天 | 任务 | 落地文件 | 影响 | 工时 |
|---|---|---|---|---|
| D15 | 写文章一（Hosted MCP 快速上手） | docs/19_*.md | 中 | 3h |
| D16 | 写文章二（x402 变现实战） | docs/20_*.md | 中 | 3h |
| D17 | 写文章三（Agent 钱包确认锁） | docs/21_*.md | 中 | 3h |
| D18 | 把 3 篇接入 `/docs` 导航与 sitemap；可选 `/docs/:slug.md` 只读路由 | zero_ui.ts / server.ts | 中 | 1.5h |
| D19-D21 | 外部平台分发（Dev.to / 掘金 / Mirror，各带回链），缓冲 | 外部 | 中 | 0.5h+缓冲 |

### 第 4 周：提交、验证与迭代（合计约 6h，影响：中→低）

| 天 | 任务 | 影响 | 工时 |
|---|---|---|---|
| D22 | Google Search Console + Bing Webmaster 验证域名，提交 sitemap.xml | 高 | 1h |
| D23 | 检查索引覆盖：4 个 URL 是否被收录（GSC "网址检查"） | 中 | 0.5h |
| D24 | 复核 meta/og 在社交卡片调试器中的渲染（Twitter Card Validator / Facebook Debugger） | 中 | 0.5h |
| D25-D27 | 按 GSC 查询词优化 1-2 个 description（不改结构）；每周记录 llms.txt 引用效果 | 低 | 2h |
| D28-D30 | 月度复盘：收录数、AI 引用抽查、是否补充第 4 篇内容；出一份 30 天小结（非本文件） | 低 | 2h |

### 5.1 优先级与风险控制

- **P0（必须做）**：D1-D4、D6、D8-D9、D11、D22——直接决定"能不能被抓、能不能被正确理解"。
- **P1（应该做）**：D5、D10、D12-D13、D15-D18——扩大引用面与内容资产。
- **P2（有余力做）**：D19-D21、D23-D30——分发与微调。
- 所有路由/ meta 均为新增；**禁止**改动 `buildEngine()`、`/v1/signals/alpha` 验签、`/v1/mcp` 执行、`confirmation.ts`、`wallet/policy.ts` 等交易与资金路径。
- 每个改动后必须 grep VPS 关键标记确认同步、观察 BUILD_ID 变化（遵循全局同步铁律）；本方案文档本身不触发部署。

---

## 附：一次性验收清单（30 天结束）

- [ ] `curl -s https://0xsoul.xyz/ | grep -o '<meta name="description"'` 有输出
- [ ] 首页 HTML 含 `og:title` / `og:image` / `twitter:card` / `rel="canonical"` / 2 段 `application/ld+json`
- [ ] `/sitemap.xml` 返回 200 且含 4 个 `<loc>`
- [ ] `/favicon.ico` 与 `/favicon.svg` 返回 200 + `image/svg+xml`
- [ ] `/robots.txt` 含 `Sitemap:` 且 Disallow `/v1/`、`/api/`
- [ ] `/llms.txt` 顶部含定义句与 `> Last updated`
- [ ] `/docs` 含 FAQPage JSON-LD（5 条 Q&A）
- [ ] 3 篇博客在 `docs/` 存在且 `/docs` 有入口
- [ ] Google/Bing 站长平台已提交 sitemap
- [ ] BUILD_ID 更新、5 服务 active、本地哈希≡VPS 哈希、HEAD≡origin
