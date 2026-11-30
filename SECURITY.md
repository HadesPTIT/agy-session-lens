# Security Policy

## Architectural Guarantees

Session Lens is designed to be **strictly local and read-only** with respect to external agent data:

1. **Zero Binary or App Intrusion**: Never modifies, patches, hooks, or attaches CDP to any third-party binary, `.asar` archive, or configuration file.
2. **Read-Only Access to `~/.gemini/`**:
   - Reads local JSON/JSONL chat logs (`transcript.jsonl`, Gemini CLI `session-*.json` / `session-*.jsonl`).
   - Optional SQLite enrichment opens `.db` files strictly with `{ readOnly: true }` and `PRAGMA query_only=ON`. It never creates write locks or mutates external databases.
3. **Zero Credential or Private API Access**: Never reads OS keyrings, OAuth tokens, cookies, API keys, or calls undocumented/private vendor APIs.
4. **Offline by Default**: Makes zero outbound network requests. All model pricing is stored locally and editable offline.
5. **Isolated Extension Storage**: Settings and derived analytics cache are written atomically (`0600` temp file + rename) exclusively inside VS Code's `globalStorageUri` (or a dedicated local cache directory in preview mode).
6. **Hardened Webview**: Uses strict Content Security Policy with per-render cryptographic nonces (`script-src 'nonce-...'`), HTML escaping on all untrusted log text, and symlink checks before writing exported files.

## Reporting a Vulnerability

Please report security issues privately through GitHub Security Advisories or by opening a minimal issue without exposing private transcripts or tokens.

