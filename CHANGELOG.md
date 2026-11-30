# Changelog

All notable changes to **Agy Session Lens** will be documented in this file.

## [1.1.1] - 2026-11-30

### Added
- **Default `Usage` Dashboard (Tab #1):** Cost Hero Banner, one-click source filters (`AGY`, `AGY-CLI`, `G-CLI`), unexpected cache-drop waste badge (`+$X.XX`), daily/weekly budget progress bars, 14-day stacked token chart, dual Token/Cost donut charts, and 53-week GitHub-style activity heatmap.
- **Session Telemetry & Context Gauge (Tab #2):** 250° radial context window gauge segmented by `Cache / Input / Output`, live 5-minute Prompt Cache TTL badge, expandable category breakdown (`System Prompt`, `Tools`, `Skills`, `Chat History`), 4 Bento KPI tiles with inline speed sparkline (`tok/s` & TTFT), turn timeline feed, and tool token burn breakdown.
- **Full-Text Transcript Search (Tab #3):** Instant local search (`/` shortcut) across prompts, assistant replies, fenced code blocks, and shell commands with scope filters (`All`, `Prompts`, `Code`, `Commands`).
- **Export, Read-Only Fork & Offline Rates (Tab #4):** Export full or truncated sessions (up to Turn `#N`) in Markdown, JSON, or HTML via VS Code's native Save Dialog, copy structured read-only handoff Fork prompts, adjust display-only thresholds/budgets, and customize per-model USD/1M token rates completely offline.
- **Zero-Intrusion Architecture:** 100% read-only access to `~/.gemini/` (`{ readOnly: true }`, `PRAGMA query_only=ON` with pure JSON/JSONL fallback), zero runtime dependencies, zero network calls, isolated `globalStorageUri` atomic storage, and automatic VS Code Light/Dark/High-Contrast theme synchronization.
