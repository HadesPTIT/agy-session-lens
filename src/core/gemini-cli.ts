import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { getGeminiCliTmpDir, isValidSegment, makeGeminiCliSessionKey } from './paths';
import type {
  NormalizedRequestEvent,
  RecentSessionItem,
  ToolCallItem,
  ToolCategory,
} from './types';

export interface GeminiCliTokensSummary {
  input?: number;
  output?: number;
  cached?: number;
  thoughts?: number;
  tool?: number;
  total?: number;
}

export interface GeminiCliToolCall {
  id?: string;
  name?: string;
  args?: Record<string, unknown>;
  result?: unknown;
  status?: string;
  timestamp?: string;
  displayName?: string;
  description?: string;
}

export interface GeminiCliMessage {
  id: string;
  type: 'user' | 'gemini' | 'info' | 'error' | 'warning' | string;
  timestamp?: string;
  content?: unknown;
  displayContent?: unknown;
  toolCalls?: GeminiCliToolCall[];
  thoughts?: Array<{ subject?: string; description?: string; timestamp?: string }>;
  tokens?: GeminiCliTokensSummary | null;
  model?: string;
}

export interface GeminiCliConversation {
  sessionId: string;
  projectHash: string;
  startTime?: string;
  lastUpdated?: string;
  summary?: string;
  kind?: 'main' | 'subagent';
  directories?: string[];
  messages: GeminiCliMessage[];
}

export function partListToText(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object') {
          const p = part as Record<string, unknown>;
          if (typeof p.text === 'string') return p.text;
          if (p.functionResponse && typeof p.functionResponse === 'object') {
            const resp = (p.functionResponse as Record<string, unknown>).response;
            if (typeof resp === 'string') return resp;
            if (resp && typeof resp === 'object') {
              const r = resp as Record<string, unknown>;
              if (typeof r.output === 'string') return r.output;
              if (typeof r.content === 'string') return r.content;
              return JSON.stringify(r);
            }
          }
        }
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj.text === 'string') return obj.text;
  }
  return '';
}

function readTailUtf8(filePath: string, maxBytes = 24 * 1024 * 1024): string {
  const st = statSync(filePath);
  if (st.size <= maxBytes) {
    return readFileSync(filePath, 'utf8');
  }
  let fd: number | undefined;
  try {
    const start = st.size - maxBytes;
    fd = openSync(filePath, 'r');
    const buf = Buffer.allocUnsafe(maxBytes);
    const bytes = readSync(fd, buf, 0, maxBytes, start);
    const text = buf.subarray(0, bytes).toString('utf8');
    const nl = text.indexOf('\n');
    return nl >= 0 ? text.slice(nl + 1) : text;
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

/**
 * Parses both legacy Gemini CLI `.json` snapshots and append-only `.jsonl`
 * session logs (`PartialMetadataRecord`, `MessageRecord`, `$set`, `$patch`, `$rewindTo`).
 */
export function parseGeminiCliSessionFile(filePath: string, projectHash = ''): GeminiCliConversation | null {
  try {
    if (!existsSync(filePath)) {
      return null;
    }
    const raw = readTailUtf8(filePath);
    if (!raw.trim()) {
      return null;
    }

    if (filePath.endsWith('.json')) {
      const parsed = JSON.parse(raw) as Partial<GeminiCliConversation>;
      if (!parsed || typeof parsed !== 'object') {
        return null;
      }
      return {
        sessionId: String(parsed.sessionId || basename(filePath, '.json')),
        projectHash: String(parsed.projectHash || projectHash),
        startTime: parsed.startTime,
        lastUpdated: parsed.lastUpdated,
        summary: parsed.summary,
        kind: parsed.kind,
        directories: Array.isArray(parsed.directories) ? parsed.directories : undefined,
        messages: Array.isArray(parsed.messages) ? parsed.messages : [],
      };
    }

    const conv: GeminiCliConversation = {
      sessionId: basename(filePath, '.jsonl'),
      projectHash,
      messages: [],
    };
    const msgById = new Map<string, GeminiCliMessage>();

    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let rec: Record<string, unknown>;
      try {
        rec = JSON.parse(trimmed);
      } catch {
        continue;
      }
      if (!rec || typeof rec !== 'object') continue;

      if (typeof rec.$rewindTo === 'string') {
        const targetIdx = conv.messages.findIndex((m) => m.id === rec.$rewindTo);
        if (targetIdx >= 0) {
          const removed = conv.messages.splice(targetIdx + 1);
          for (const r of removed) msgById.delete(r.id);
        }
        continue;
      }

      if (rec.$set && typeof rec.$set === 'object') {
        const patch = rec.$set as Record<string, unknown>;
        if (typeof patch.sessionId === 'string') conv.sessionId = patch.sessionId;
        if (typeof patch.projectHash === 'string') conv.projectHash = patch.projectHash;
        if (typeof patch.startTime === 'string') conv.startTime = patch.startTime;
        if (typeof patch.lastUpdated === 'string') conv.lastUpdated = patch.lastUpdated;
        if (typeof patch.summary === 'string') conv.summary = patch.summary;
        if (patch.kind === 'main' || patch.kind === 'subagent') conv.kind = patch.kind;
        if (Array.isArray(patch.directories)) conv.directories = patch.directories as string[];
        if (Array.isArray(patch.messages)) {
          conv.messages = patch.messages as GeminiCliMessage[];
          msgById.clear();
          for (const m of conv.messages) {
            if (m?.id) msgById.set(m.id, m);
          }
        }
        continue;
      }

      if (rec.$patch && typeof rec.$patch === 'object') {
        const p = rec.$patch as Record<string, unknown>;
        const applyPatch = (entry: Record<string, unknown>) => {
          const id = typeof entry.id === 'string' ? entry.id : '';
          const target = id ? msgById.get(id) : undefined;
          if (!target) return;
          if ('content' in entry) target.content = entry.content;
          if (Array.isArray(entry.toolCalls) && Array.isArray(target.toolCalls)) {
            for (const tcPatch of entry.toolCalls as Array<Record<string, unknown>>) {
              const tc = target.toolCalls.find((t) => t.id === tcPatch.id);
              if (tc && 'result' in tcPatch) {
                tc.result = tcPatch.result;
              }
            }
          }
        };
        if (typeof p.id === 'string') applyPatch(p);
        if (Array.isArray(p.updates)) {
          for (const u of p.updates) {
            if (u && typeof u === 'object') applyPatch(u as Record<string, unknown>);
          }
        }
        if (Array.isArray(p.removeIds)) {
          const removeSet = new Set(p.removeIds.filter((x): x is string => typeof x === 'string'));
          conv.messages = conv.messages.filter((m) => !removeSet.has(m.id));
          for (const id of removeSet) msgById.delete(id);
        }
        continue;
      }

      if (typeof rec.sessionId === 'string' && typeof rec.projectHash === 'string' && !('type' in rec)) {
        conv.sessionId = rec.sessionId;
        conv.projectHash = rec.projectHash;
        if (typeof rec.startTime === 'string') conv.startTime = rec.startTime;
        if (typeof rec.lastUpdated === 'string') conv.lastUpdated = rec.lastUpdated;
        if (typeof rec.summary === 'string') conv.summary = rec.summary;
        if (rec.kind === 'main' || rec.kind === 'subagent') conv.kind = rec.kind;
        continue;
      }

      if (typeof rec.id === 'string' && typeof rec.type === 'string') {
        const msg = rec as unknown as GeminiCliMessage;
        const existing = msgById.get(msg.id);
        if (existing) {
          Object.assign(existing, msg);
        } else {
          conv.messages.push(msg);
          msgById.set(msg.id, msg);
        }
      }
    }

    return conv;
  } catch {
    return null;
  }
}

export function classifyGeminiCliTool(tc: GeminiCliToolCall, idx: number): ToolCallItem {
  const name = String(tc.name || 'tool');
  const args = tc.args && typeof tc.args === 'object' ? tc.args : {};
  const pathArg = String(
    args.file_path || args.path || args.absolute_path || args.directory || args.target_file || ''
  );
  const fileBase = pathArg ? basename(pathArg.replace(/\\/g, '/')) : '';
  let category: ToolCategory = 'other';
  let label = tc.displayName || name;

  if (/shell|command|bash|exec/i.test(name)) {
    category = 'cmd';
    label = String(args.command || args.cmd || tc.description || name);
  } else if (/read|view|list_dir|ls/i.test(name)) {
    category = 'read';
    label = fileBase || name;
  } else if (/write|edit|replace|patch/i.test(name)) {
    category = 'edit';
    label = fileBase || name;
  } else if (/search|grep|glob|find|web/i.test(name)) {
    category = 'search';
    label = String(args.pattern || args.query || args.glob || name);
  } else if (/agent|subagent|delegate/i.test(name)) {
    category = 'subagent';
    label = String(args.role || args.agent || name);
  }

  const resultText = partListToText(tc.result);
  return {
    id: tc.id || `gcli-tool-${idx}`,
    toolName: name,
    category,
    label: String(label).slice(0, 120),
    detail: String(args.command || pathArg || tc.description || '').slice(0, 240),
    durationMs: null,
    estOutputTokens: resultText ? Math.round(resultText.length / 4) : 0,
    error: tc.status === 'error' || tc.status === 'failed',
  };
}

export function listGeminiCliSessions(geminiHome: string, limit = 100): RecentSessionItem[] {
  const tmpDir = getGeminiCliTmpDir(geminiHome);
  if (!existsSync(tmpDir)) {
    return [];
  }

  const items: Array<{
    projectHash: string;
    fileName: string;
    filePath: string;
    updatedAtMs: number;
  }> = [];

  try {
    for (const projEntry of readdirSync(tmpDir, { withFileTypes: true })) {
      if (!projEntry.isDirectory() || !isValidSegment(projEntry.name)) {
        continue;
      }
      const chatsDir = join(tmpDir, projEntry.name, 'chats');
      if (!existsSync(chatsDir)) {
        continue;
      }
      try {
        for (const chatEntry of readdirSync(chatsDir, { withFileTypes: true })) {
          if (!chatEntry.isFile() || !isValidSegment(chatEntry.name)) continue;
          if (!/^session-.*\.(json|jsonl)$/i.test(chatEntry.name)) continue;
          const filePath = join(chatsDir, chatEntry.name);
          try {
            const st = statSync(filePath);
            if (st.size > 0) {
              items.push({
                projectHash: projEntry.name,
                fileName: chatEntry.name,
                filePath,
                updatedAtMs: Math.trunc(st.mtimeMs),
              });
            }
          } catch {
            // ignore
          }
        }
      } catch {
        // ignore unreadable chats dir
      }
    }
  } catch {
    return [];
  }

  items.sort((a, b) => b.updatedAtMs - a.updatedAtMs);

  return items.slice(0, limit).map((item) => {
    const conv = parseGeminiCliSessionFile(item.filePath, item.projectHash);
    const firstUser = conv?.messages.find((m) => m.type === 'user');
    const firstLine = (
      conv?.summary ||
      partListToText(firstUser?.displayContent ?? firstUser?.content).split(/\r?\n/)[0] ||
      conv?.sessionId ||
      item.fileName
    )
      .trim()
      .slice(0, 72);

    return {
      sessionKey: makeGeminiCliSessionKey(item.projectHash, item.fileName),
      rawId: conv?.sessionId || item.fileName.replace(/\.(jsonl|json)$/i, ''),
      source: 'gemini-cli',
      title: firstLine || item.fileName.slice(0, 24),
      updatedAtMs: item.updatedAtMs,
      filePath: item.filePath,
    };
  });
}

export function geminiCliToNormalizedRequests(
  conv: GeminiCliConversation,
  sessionKey: string
): NormalizedRequestEvent[] {
  const out: NormalizedRequestEvent[] = [];
  let idx = 0;

  for (const msg of conv.messages) {
    if (msg.type !== 'gemini') continue;
    const tok = msg.tokens;
    if (!tok && !msg.model) continue;

    // In Gemini API usageMetadata, promptTokenCount (`input`) includes `cachedContentTokenCount` (`cached`).
    const rawPrompt = Math.max(0, Number(tok?.input) || 0);
    const cacheReadTokens = Math.max(0, Number(tok?.cached) || 0);
    const inputTokens = Math.max(0, rawPrompt >= cacheReadTokens ? rawPrompt - cacheReadTokens : rawPrompt);
    const outputTokens = Math.max(0, Number(tok?.output) || 0);
    const thinkingTokens = Math.max(0, Number(tok?.thoughts) || 0);
    const promptTotal = inputTokens + cacheReadTokens;
    const cacheHitPercent =
      promptTotal > 0 ? Number(((cacheReadTokens / promptTotal) * 100).toFixed(1)) : null;
    const ts = msg.timestamp ? Date.parse(msg.timestamp) : NaN;

    out.push({
      id: `gcli:${conv.sessionId}:${msg.id || idx}`,
      sessionKey,
      conversationId: conv.sessionId,
      source: 'gemini-cli',
      stepIndex: idx,
      timestampMs: Number.isFinite(ts) ? ts : null,
      model: msg.model || 'gemini-2.5-pro',
      role: '',
      inputTokens,
      cacheReadTokens,
      outputTokens,
      thinkingTokens,
      contextUsedTokens: promptTotal > 0 ? promptTotal : null,
      hasCheckpointBefore: false,
      cacheHitPercent,
      ttftMs: null,
      streamingMs: null,
      durationMs: null,
      tpsDurationMs: null,
      tps: null,
      tpsMode: 'whole',
      retries: 0,
      retryErrors: [],
      error: '',
      status: outputTokens > 0 || promptTotal > 0 ? 'ok' : 'recorded',
    });
    idx++;
  }

  return out;
}

