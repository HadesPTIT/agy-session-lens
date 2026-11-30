import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import {
  getAgyCliDir,
  getAgyDbPath,
  getAgyDesktopDir,
  getAgyTranscriptPath,
  isValidConvId,
  makeAgySessionKey,
} from './paths';
import type {
  AgentSource,
  NormalizedRequestEvent,
  RecentSessionItem,
  ToolCallItem,
  ToolCategory,
} from './types';

export interface TranscriptEntry {
  type?: string;
  step_index?: number;
  created_at?: string;
  content?: string;
  model?: string;
  input_tokens?: number;
  cache_read_tokens?: number;
  output_tokens?: number;
  thinking_tokens?: number;
  error?: boolean | string;
  tool_calls?: Array<{
    name?: string;
    args?: Record<string, unknown>;
  }>;
}

export function unquoteArg(val: unknown): unknown {
  if (typeof val !== 'string') {
    return val;
  }
  if (val.startsWith('"')) {
    try {
      return JSON.parse(val);
    } catch {
      return val;
    }
  }
  return val;
}

export function isInterruptedMessage(content: unknown): boolean {
  return /^Error: The stream was interrupted/i.test(String(content || '').trim());
}

export function extractUserPrompt(content: unknown): string {
  const text = typeof content === 'string' ? content : '';
  const match = text.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/);
  return (match ? match[1] : text).trim();
}

export function readTranscriptJsonl(filePath: string, maxBytes = 32 * 1024 * 1024): TranscriptEntry[] {
  try {
    if (!filePath || !existsSync(filePath)) {
      return [];
    }
    const st = statSync(filePath);
    let raw: string;
    if (st.size <= maxBytes) {
      raw = readFileSync(filePath, 'utf8');
    } else {
      let fd: number | undefined;
      try {
        const start = st.size - maxBytes;
        fd = openSync(filePath, 'r');
        const buf = Buffer.allocUnsafe(maxBytes);
        const bytes = readSync(fd, buf, 0, maxBytes, start);
        const text = buf.subarray(0, bytes).toString('utf8');
        const nl = text.indexOf('\n');
        raw = nl >= 0 ? text.slice(nl + 1) : text;
      } finally {
        if (fd !== undefined) {
          try {
            closeSync(fd);
          } catch {
            // ignore
          }
        }
      }
    }

    const out: TranscriptEntry[] = [];
    for (const line of raw.split('\n')) {
      if (!line) continue;
      try {
        const parsed = JSON.parse(line);
        if (parsed && typeof parsed === 'object') {
          out.push(parsed as TranscriptEntry);
        }
      } catch {
        // skip malformed line
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function getFileStamp(filePath: string): string {
  try {
    const st = statSync(filePath);
    return `${Math.trunc(st.mtimeMs)}:${st.size}`;
  } catch {
    return '0:0';
  }
}

export function classifyAgyToolCall(
  tc: { name?: string; args?: Record<string, unknown> } | undefined
): Pick<ToolCallItem, 'toolName' | 'category' | 'label' | 'detail'> {
  const toolName = String(tc?.name || 'tool');
  const rawArgs = tc?.args && typeof tc.args === 'object' ? tc.args : {};
  const args: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawArgs)) {
    args[k] = unquoteArg(v);
  }

  const filePath = String(args.Path || args.AbsolutePath || args.DirectoryPath || args.TargetFile || '');
  const base = filePath ? basename(filePath.replace(/\\/g, '/')) : '';
  let category: ToolCategory = 'other';
  let label = toolName;

  if (/run_command|command_status/.test(toolName)) {
    category = 'cmd';
    label = String(args.toolSummary || args.CommandLine || toolName);
  } else if (/read_file|view_file|list_dir/.test(toolName)) {
    category = 'read';
    label = base || toolName;
  } else if (/write_file|edit_file|replace_file/.test(toolName)) {
    category = 'edit';
    label = base || toolName;
  } else if (/search|grep|find_by_name/.test(toolName)) {
    category = 'search';
    label = String(args.query || args.Query || args.Pattern || toolName);
  } else if (/invoke_subagent/.test(toolName)) {
    category = 'subagent';
    label = String(args.Role || args.TypeName || toolName);
  }

  return {
    toolName,
    category,
    label: String(label).slice(0, 120),
    detail: String(args.CommandLine || filePath || args.Role || '').slice(0, 240),
  };
}

export function extractSubagentRefs(entries: TranscriptEntry[]): Array<{ conversationId: string; role: string }> {
  const out: Array<{ conversationId: string; role: string }> = [];
  const seen = new Set<string>();

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry?.type !== 'PLANNER_RESPONSE' || !Array.isArray(entry.tool_calls)) {
      continue;
    }
    for (let j = 0; j < entry.tool_calls.length; j++) {
      const tc = entry.tool_calls[j];
      if (!/invoke_subagent/.test(String(tc?.name || ''))) {
        continue;
      }
      const next = entries[i + 1 + j];
      const match = String(next?.content || '').match(
        /conversationId["':=\s]+([a-zA-Z0-9][a-zA-Z0-9_-]{7,127})/
      )?.[1];
      if (match && isValidConvId(match) && !seen.has(match)) {
        seen.add(match);
        const role = typeof tc?.args?.Role === 'string' ? String(unquoteArg(tc.args.Role)) : 'Subagent';
        out.push({ conversationId: match, role: role.slice(0, 60) });
      }
    }
  }
  return out.slice(0, 24);
}

const TITLE_CACHE = new Map<string, { mtime: number; title: string }>();

export function listAgySessionsForDir(
  baseDir: string,
  source: 'agy' | 'agy-cli',
  limit = 50
): RecentSessionItem[] {
  const brainDir = join(baseDir, 'brain');
  if (!existsSync(brainDir)) {
    return [];
  }
  const found: Array<{ convId: string; updatedAtMs: number; trPath: string; dbPath: string }> = [];

  try {
    for (const entry of readdirSync(brainDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !isValidConvId(entry.name)) {
        continue;
      }
      const trPath = getAgyTranscriptPath(baseDir, entry.name);
      try {
        const st = statSync(trPath);
        if (st.isFile() && st.size > 0) {
          found.push({
            convId: entry.name,
            updatedAtMs: Math.trunc(st.mtimeMs),
            trPath,
            dbPath: getAgyDbPath(baseDir, entry.name),
          });
        }
      } catch {
        // ignore missing transcript
      }
    }
  } catch {
    return [];
  }

  found.sort((a, b) => b.updatedAtMs - a.updatedAtMs);

  return found.slice(0, limit).map((item) => {
    const cacheKey = `${baseDir}\0${item.convId}`;
    let cached = TITLE_CACHE.get(cacheKey);
    if (!cached || cached.mtime !== item.updatedAtMs) {
      const entries = readTranscriptJsonl(item.trPath, 256 * 1024);
      const firstUser = entries.find((e) => e?.type === 'USER_INPUT' && !isInterruptedMessage(e.content));
      const title = (
        extractUserPrompt(firstUser?.content).split(/\r?\n/)[0] || item.convId.slice(0, 8)
      )
        .trim()
        .slice(0, 72);
      cached = { mtime: item.updatedAtMs, title };
      TITLE_CACHE.delete(cacheKey);
      TITLE_CACHE.set(cacheKey, cached);
      if (TITLE_CACHE.size > 160) {
        const oldest = TITLE_CACHE.keys().next().value;
        if (oldest) TITLE_CACHE.delete(oldest);
      }
    }
    return {
      sessionKey: makeAgySessionKey(source, item.convId),
      rawId: item.convId,
      source,
      title: cached.title,
      updatedAtMs: item.updatedAtMs,
      filePath: item.trPath,
      dbPath: item.dbPath,
    };
  });
}

export function getAgySourceDirs(geminiHome: string): Array<{ dir: string; source: 'agy' | 'agy-cli' }> {
  const candidates: Array<{ dir: string; source: 'agy' | 'agy-cli' }> = [
    { dir: getAgyDesktopDir(geminiHome), source: 'agy' },
    { dir: getAgyCliDir(geminiHome), source: 'agy-cli' },
  ];
  const seen = new Set<string>();
  return candidates.filter((c) => {
    const norm = process.platform === 'win32' ? c.dir.toLowerCase() : c.dir;
    if (seen.has(norm)) return false;
    seen.add(norm);
    return existsSync(join(c.dir, 'brain')) || existsSync(join(c.dir, 'conversations'));
  });
}

/**
 * Pure JSONL fallback when SQLite enrichment is disabled or unavailable.
 */
export function transcriptToNormalizedRequests(
  entries: TranscriptEntry[],
  sessionKey: string,
  conversationId: string,
  source: AgentSource
): NormalizedRequestEvent[] {
  const out: NormalizedRequestEvent[] = [];
  let activeModel = '';

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.type === 'USER_INPUT') {
      const m = (e.content || '').match(/changed setting `Model Selection` from .*? to ([^\n]+?)\./);
      if (m) activeModel = m[1].trim();
      continue;
    }
    if (e.type !== 'PLANNER_RESPONSE') continue;

    const inputTokens = Math.max(0, Number(e.input_tokens) || 0);
    const cacheReadTokens = Math.max(0, Number(e.cache_read_tokens) || 0);
    const outputTokens = Math.max(0, Number(e.output_tokens) || 0);
    const thinkingTokens = Math.max(0, Number(e.thinking_tokens) || 0);
    const model = e.model || activeModel;
    if (!model && inputTokens + cacheReadTokens + outputTokens === 0) continue;

    const promptTotal = inputTokens + cacheReadTokens;
    const ts = e.created_at ? Date.parse(e.created_at) : NaN;
    out.push({
      id: `${source}:${conversationId}:tr:${e.step_index ?? i}`,
      sessionKey,
      conversationId,
      source,
      stepIndex: Number.isInteger(e.step_index) ? (e.step_index as number) : i,
      timestampMs: Number.isFinite(ts) ? ts : null,
      model,
      role: '',
      inputTokens,
      cacheReadTokens,
      outputTokens,
      thinkingTokens,
      contextUsedTokens: promptTotal > 0 ? promptTotal : null,
      hasCheckpointBefore: false,
      cacheHitPercent: promptTotal > 0 ? Number(((cacheReadTokens / promptTotal) * 100).toFixed(1)) : null,
      ttftMs: null,
      streamingMs: null,
      durationMs: null,
      tpsDurationMs: null,
      tps: null,
      tpsMode: 'whole',
      retries: 0,
      retryErrors: [],
      error: '',
      status: outputTokens > 0 ? 'ok' : 'recorded',
    });
  }

  return out;
}

