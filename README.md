<div align="center">
  <img src="assets/logo.png" width="72" height="72" alt="Session Lens Logo" />
  <h1>Session Lens</h1>
  <p><strong>Zero-Intrusion, Read-Only Local Telemetry &amp; Token Analytics Sidebar for VS Code</strong></p>
  <p>
    <img src="https://img.shields.io/badge/VS%20Code-%3E%3D%201.95-007acc?style=flat-square&logo=visualstudiocode&logoColor=white" alt="VS Code >= 1.95" />
    <img src="https://img.shields.io/badge/Access-100%25%20Read--Only-059669?style=flat-square" alt="100% Read-Only" />
    <img src="https://img.shields.io/badge/Runtime%20Dependencies-0-18181b?style=flat-square" alt="Zero Runtime Dependencies" />
    <img src="https://img.shields.io/badge/Network-100%25%20Offline-2563eb?style=flat-square" alt="100% Offline" />
    <img src="https://img.shields.io/badge/Bundle%20Code-~150%20KB-475569?style=flat-square" alt="Bundle ~150 KB" />
    <img src="https://img.shields.io/badge/License-MIT-475569?style=flat-square" alt="MIT License" />
  </p>
  <p>
    <a href="#screenshots">Screenshots</a> ·
    <a href="#security--verifiable-trust-guarantees">Security &amp; Trust</a> ·
    <a href="#architecture">Architecture</a> ·
    <a href="#key-capabilities">Features</a> ·
    <a href="#installation">Installation</a> ·
    <a href="#faq">FAQ</a>
  </p>
</div>

---

**Session Lens** brings deep local observability into your VS Code sidebar and status bar for AI coding sessions stored under `~/.gemini/` (**Antigravity Desktop**, **Antigravity CLI**, and open-source **Gemini CLI**).

Track exact **context window saturation**, **prompt cache efficiency & drop waste**, **generation speed (`tok/s` & TTFT)**, **multi-day spend & budgets**, **53-week activity heatmaps**, **full-text transcript search**, and **one-click session export / read-only forking** — without ever opening a localhost port, patching binaries, reading credentials, or making outbound network requests.

> **Independent Project Disclaimer:** Session Lens is an independent, unofficial open-source developer tool that reads local log files owned by you on your own machine. It is not affiliated with, endorsed by, or sponsored by Google.

---

## Why Session Lens?

When coding heavily with AI agents, four things are usually invisible until you hit a wall:

1. **Silent Context Bloat** — Conversations slow down and lose coherence, yet you cannot see how much context is fixed overhead (`System Prompt`, `Tools`, `Skills`) vs. chat history, or how many turns remain before compaction.
2. **Hidden Prompt Cache Waste** — Prompt caching reduces input token cost by ~90%, but unexpected cache drops quietly multiply token burn. Session Lens separates unexpected drops from compactions and 5-minute TTL expirations, and quantifies the exact USD wasted (`+$X.XX`).
3. **Fragmented History Across Tools** — Useful commands and snippets get buried across dozens of Antigravity and Gemini CLI transcripts. Full-text search (`/` shortcut) locates prompts, fenced code blocks, and shell commands locally in milliseconds.
4. **Messy Context Handoffs** — Starting a fresh chat usually means re-explaining everything. **Copy Fork** synthesizes a clean handoff prompt (original goal, recent turns & tool calls, latest status) up to any Turn `#N` without mutating any external database.

---

## Screenshots

<table>
  <tr>
    <th width="50%">Usage Dashboard, Budgets &amp; 53-Week Heatmap (Dark)</th>
    <th width="50%">Session Telemetry, Radial Gauge &amp; Breakdown (Dark)</th>
  </tr>
  <tr>
    <td align="center" valign="top">
      <img src="docs/images/usage-dark.png" alt="Session Lens Usage Dashboard Dark Mode" width="100%" />
      <p>Default <strong>Usage</strong> view with Cost Hero Banner, one-click source pills (<code>AGY</code>, <code>AGY-CLI</code>, <code>G-CLI</code>), cache-drop waste badge, daily/weekly budget bars, stacked token chart, dual Token/Cost donuts, and 53-week heatmap.</p>
    </td>
    <td align="center" valign="top">
      <img src="docs/images/session-dark.png" alt="Session Lens Session Telemetry Dark Mode" width="100%" />
      <p>Precision 250° Radial Context Gauge segmented by <code>Cache / Input / Output</code>, live 5-min Cache TTL badge, expandable category drill-down, 4 Bento KPI tiles with inline speed sparkline, session trend charts, and tool burn.</p>
    </td>
  </tr>
  <tr>
    <th>Automatic VS Code Light Theme Sync</th>
    <th>Export, Read-Only Fork &amp; Offline Rates</th>
  </tr>
  <tr>
    <td align="center" valign="top">
      <img src="docs/images/usage-light.png" alt="Session Lens Usage Dashboard Light Mode" width="100%" />
      <p>Inherits VS Code's active Light, Dark, or High-Contrast palette automatically through native <code>--vscode-*</code> CSS variables.</p>
    </td>
    <td align="center" valign="top">
      <img src="docs/images/export-rates-dark.png" alt="Session Lens Export Fork and Offline Rates" width="100%" />
      <p>Export full or truncated sessions (up to Turn <code>#N</code>) via VS Code's native Save Dialog, copy structured Fork prompts, configure display thresholds &amp; budgets, and edit per-model USD/1M rates completely offline.</p>
    </td>
  </tr>
</table>

---

## Security & Verifiable Trust Guarantees

Every claim below maps directly to a specific, auditable TypeScript module in this repository:

| Trust Boundary | Guarantee | Auditable Source |
| --- | --- | --- |
| **External Files (`~/.gemini/`)** | **100% Read-Only.** Never writes to, locks, or mutates any `.db`, `transcript.jsonl`, or vendor config file. | [`src/core/sqlite-reader.ts`](src/core/sqlite-reader.ts), [`src/core/antigravity.ts`](src/core/antigravity.ts), [`src/core/gemini-cli.ts`](src/core/gemini-cli.ts) |
| **SQLite Safety** | Optional enrichment opens `.db` strictly with `{ readOnly: true }` and `PRAGMA query_only=ON`. Gracefully falls back to pure JSON/JSONL if disabled or if `node:sqlite` is unavailable. | [`src/core/sqlite-reader.ts`](src/core/sqlite-reader.ts) |
| **Zero Network / Telemetry** | **100% Offline.** Zero analytics, zero background fetches, zero vendor API calls. | Entire `src/` tree (zero `fetch()` calls in extension host) |
| **Zero Credential Access** | Never reads OS keychains, OAuth tokens, cookies, browser profiles, or API keys. | [`src/core/paths.ts`](src/core/paths.ts) |
| **Zero App Intrusion** | Never patches binaries/`.asar`, never hooks Electron, never uses CDP (`--remote-debugging-port`). | [`src/extension/extension.ts`](src/extension/extension.ts) |
| **No Localhost Server in VS Code** | Communicates strictly via VS Code's built-in `WebviewViewProvider` + `postMessage` bridge with per-render cryptographic CSP nonces. | [`src/extension/sidebar-provider.ts`](src/extension/sidebar-provider.ts) |
| **Isolated Storage & Safe Exports** | Extension preferences & cache write atomically (`0600` temp file + rename) solely inside VS Code's `globalStorageUri`. Export refuses symlink directories/targets; strict regex guards prevent path traversal and prototype pollution. | [`src/core/settings.ts`](src/core/settings.ts), [`src/core/exporter.ts`](src/core/exporter.ts) |
| **Zero Runtime Dependencies** | Ships as a compact `.vsix` bundle compiled with `esbuild` — zero third-party `node_modules` at runtime. | [`package.json`](package.json), [`scripts/build.mjs`](scripts/build.mjs) |

---

## Architecture

```mermaid
flowchart LR
  subgraph Local["Local Read-Only Sources (~/.gemini/)"]
    A["Antigravity Desktop / CLI<br/>transcript.jsonl + optional conversations/*.db"]
    B["Open-Source Gemini CLI<br/>tmp/*/chats/session-*.{json,jsonl}"]
  end

  subgraph Core["Core Engine (src/core/ · Zero Runtime Deps)"]
    C["Parsers & Optional node:sqlite<br/>readOnly + WAL stamp LRU cache"]
    D["Analytics, Cache-Drop Detector,<br/>Search & Read-Only Exporter"]
    C --> D
  end

  subgraph Host["VS Code Extension Host (src/extension/)"]
    E["WebviewViewProvider<br/>CSP Nonce · postMessage RPC"]
    F["Live Status Bar Item<br/>&amp; Native Save / Clipboard"]
    G[("VS Code globalStorageUri<br/>settings.json · usage-archive-v1.json")]
  end

  subgraph UI["Sidebar Webview (src/webview/)"]
    H["4-Tab Vanilla JS &amp; SVG UI<br/>--vscode-* Theme Auto-Sync"]
  end

  A -. "read-only" .-> C
  B -. "read-only" .-> C
  D <--> E
  D --> F
  D <--> G
  E <-->|"postMessage (no localhost port)"| H
```

---

## Key Capabilities

### 1. Usage & Cost Analytics (`Usage` — Default Tab)
- **Multi-Source Aggregation:** Combines **Antigravity Desktop** (`AGY`), **Antigravity CLI** (`AGY-CLI`), and **Gemini CLI** (`G-CLI`) with one-click source filter pills and time windows (`5h`, `Today`, `24h`, `7D`, `30D`, `All`).
- **Smart Cache-Drop & Waste Attribution:** Tracks consecutive requests per `(session, model, role)` while excluding context compactions, 3-minute TTL expirations, and cold starts. Quantifies exact extra cost caused by unexpected cache misses (`+$X.XX`).
- **Visualizations:** Daily stacked bar chart (`Cache / Input / Output`), Cost/Requests/Cache % modes, Dual **Token & Cost** donuts, **53-Week Activity Heatmap**, Model Performance table (`Avg / Peak tok/s`), Top Sessions ranking, Budget progress bars, and filterable Request Log (`All / Errors / Cache Drop`).

### 2. Session Telemetry (`Session`)
- **250° Radial Context Gauge:** Displays context fill `%`, ratio pill, and segmented `Cache / Input / Output` usage with a live 5-minute Prompt Cache TTL indicator.
- **Static Overhead vs. Chat & Burn Forecast:** Breaks down fixed context tax (`Tools`, `System Prompt`, `Skills`, `MCP`) vs. `Chat Messages` (with expandable child drill-down), calculates average `+Xk/turn` growth since the latest compaction, and estimates turns left before your warning mark.
- **Bento KPI Tiles & Charts:** Cache Hit meter, Generation Speed (`tok/s` with **buffered tail-flush correction** + inline SVG sparkline + TTFT), Token split bar, Est. Cost, switchable Session Charts (`Context`, `Turns`, `Speed`), Tool Consumption with **interval-merged wall-clock duration** (no double-counting parallel tools), clickable Subagent inspection, and a Timeline Turn Feed.

### 3. Instant Full-Text Search (`Search`)
- Press `/` anywhere in the sidebar to search across both Antigravity `transcript.jsonl` files and Gemini CLI `session-*.{json,jsonl}` streams.
- Filter by **All**, **Text**, **Code** (fenced blocks), or **Cmd** (shell commands & outputs) with highlighted snippets, one-click copy, and jump to session.

### 4. Export, Read-Only Fork & Offline Pricing (`Export & Rates`)
- **Export & Copy Fork:** Export full sessions or truncate up to any Turn `#N` as **Markdown** or **JSONL** via VS Code's native Save Dialog, or copy a structured **Fork** handoff prompt straight to clipboard.
- **Offline Pricing & Bilingual UI:** Switch cleanly between English (`EN`) and Vietnamese (`VI`), toggle `Standard` / `Promo` pricing, set daily/weekly USD budgets, and edit per-model USD/1M token rates offline.

---

## Installation

### Option 1: Install from `.vsix` (Recommended)

Download `agy-session-lens-1.1.1.vsix` from the [**Latest GitHub Release**](https://github.com/HadesPTIT/agy-session-lens/releases/latest) (or build from source below):

```bash
git clone https://github.com/HadesPTIT/agy-session-lens.git
cd agy-session-lens
npm install
npm run package
code --install-extension ./agy-session-lens-1.1.1.vsix --force
```

Or in VS Code: open **Extensions** → `...` → **Install from VSIX...** → select `agy-session-lens-1.1.1.vsix`, then reload VS Code (`Cmd+Shift+P` → `Developer: Reload Window`).

### Option 2: Run in VS Code Development Host (`F5`)

```bash
npm install
npm run build
```

Open `agy-session-lens` in VS Code and press **`F5`** to launch an Extension Development Host window.

### Option 3: Quick Browser Preview (No VS Code Required)

```bash
npm install
npm run build
npm run dev
# Open http://127.0.0.1:4173
```

---

## Configuration & Data Storage

### VS Code Settings (`sessionLens.*`)

| Setting | Default | Description |
| --- | --- | --- |
| `sessionLens.geminiHome` | `""` | Optional custom path to `~/.gemini`. Leave empty for the default location. |
| `sessionLens.enableSqliteEnrichment` | `true` | Enable optional read-only `node:sqlite` enrichment for `conversations/*.db`. Disable for 100% pure JSON/JSONL mode. |
| `sessionLens.showStatusBar` | `true` | Show live context `%`, cache hit `%`, and cost pill in the VS Code status bar. |
| `sessionLens.pollIntervalMs` | `4000` | Silent refresh interval (ms) while the Session tab is visible (`1500`–`60000`). |

### Display-Only Preferences

Settings inside the **Export & Rates → Preferences** panel (`Context Warning`, `Context Limit`, `Daily/Weekly Budget`, `Pricing Mode`, `Language`) are **strictly display & calculation settings** stored only in VS Code's isolated `globalStorageUri`:

- **macOS:** `~/Library/Application Support/Code/User/globalStorage/HadesPTIT.agy-session-lens/`
- **Linux:** `~/.config/Code/User/globalStorage/HadesPTIT.agy-session-lens/`
- **Windows:** `%APPDATA%\Code\User\globalStorage\HadesPTIT.agy-session-lens\`

Changing `Context Limit` or `Context Warning` **only changes how percentage bars and warning markers are calculated in Session Lens** — it never alters Antigravity, Gemini CLI, or model behavior.

---

## Development & Testing

### Requirements
- Node.js `>= 20` (Node `>= 22.13` enables built-in `node:sqlite` enrichment)
- VS Code `>= 1.95.0`

### Scripts

```bash
npm run typecheck   # Strict TypeScript check (tsc --noEmit)
npm test            # Unit & integration test suite (node:test)
npm run build       # Production esbuild bundle (dist/extension.js + media/*)
npm run watch       # Incremental dev rebuild
npm run dev         # Standalone browser preview at http://127.0.0.1:4173
npm run package     # Build & package zero-dependency .vsix
```

### Test Coverage (`test/core.test.ts`)
- Custom Protobuf wire decoder & nested `gen_metadata` context breakdown
- Buffered tail-flush `tok/s` correction
- Parallel tool execution interval merging
- Cache-drop detector (excluding compactions, TTL expirations, and cold starts)
- Model normalization & `standard` vs. `promo` cost estimation
- Gemini CLI `.jsonl` stream replay (`$set`, `$patch`, `$rewindTo`) & uncached prompt subtraction
- End-to-end controller flows & symlink export rejection

---

## FAQ

<details>
<summary><strong>Does Session Lens modify Antigravity, Gemini CLI, or any system settings?</strong></summary>

No. All access to `~/.gemini/` is strictly read-only. Extension settings and derived usage caches are written exclusively inside VS Code's own `globalStorageUri`.
</details>

<details>
<summary><strong>Does it work if my VS Code runtime doesn't have <code>node:sqlite</code> (or if I disable SQLite)?</strong></summary>

Yes. Set `"sessionLens.enableSqliteEnrichment": false` (or run on older Node 20 hosts) and Session Lens seamlessly falls back to pure text JSON/JSONL parsing for both Antigravity `transcript.jsonl` and Gemini CLI `session-*.{json,jsonl}`.
</details>

<details>
<summary><strong>Does it send any prompts, code, or usage telemetry over the internet?</strong></summary>

Never. Session Lens makes zero outbound network calls and works 100% offline.
</details>

---

## License

MIT — see [LICENSE](LICENSE). Security details in [SECURITY.md](SECURITY.md).
