import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import {
  extractUserPrompt,
  isInterruptedMessage,
  unquoteArg,
  type TranscriptEntry,
} from './antigravity';
import { parseGeminiCliSessionFile, partListToText } from './gemini-cli';
import { listAllRecentSessions } from './session';
import type { SearchHit, SearchPayload, SearchScope } from './types';

const FENCED_CODE_RE = /```[^\n]*\n([\s\S]*?)```/g;

function readTail(filePath: string, size: number, fullLimit = 8 * 1024 * 1024, tailSize = 4 * 1024 * 1024): string {
  if (size <= fullLimit) {
    return readFileSync(filePath, 'utf8');
  }
  let fd: number | undefined;
  try {
    const readLen = Math.min(size, tailSize);
    const start = Math.max(0, size - readLen);
    fd = openSync(filePath, 'r');
    const buf = Buffer.allocUnsafe(readLen);
    const bytes = readSync(fd, buf, 0, readLen, start);
    const text = buf.subarray(0, bytes).toString('utf8');
    if (start === 0) return text;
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

function buildSnippet(
  text: string,
  queryLower: string,
  maxLen = 180
): { snippet: string; matchStart: number; matchLength: number } | null {
  const clean = String(text || '').replace(/\r\n/g, '\n').replace(/\s+/g, ' ').trim();
  const q = queryLower.replace(/\s+/g, ' ').trim();
  if (!clean || !q) return null;
  const idx = clean.toLowerCase().indexOf(q);
  if (idx < 0) return null;
  const pad = Math.max(24, Math.floor((maxLen - q.length) / 2));
  let start = Math.max(0, idx - pad);
  const end = Math.min(clean.length, start + maxLen);
  if (end - start < maxLen && start > 0) {
    start = Math.max(0, end - maxLen);
  }
  const lead = start > 0 ? '…' : '';
  const tail = end < clean.length ? '…' : '';
  return {
    snippet: lead + clean.slice(start, end) + tail,
    matchStart: lead.length + (idx - start),
    matchLength: q.length,
  };
}

interface CandidateMatch {
  kind: 'prompt' | 'reply' | 'code' | 'cmd';
  text: string;
  copyText: string;
}

function matchAgyEntry(entry: TranscriptEntry, qLower: string, scope: SearchScope): CandidateMatch[] {
  const hits: CandidateMatch[] = [];
  const wantText = scope === 'all' || scope === 'text';
  const wantCode = scope === 'all' || scope === 'code';
  const wantCmd = scope === 'all' || scope === 'cmd';

  if (entry.type === 'USER_INPUT') {
    const prompt = extractUserPrompt(entry.content);
    if (!prompt || isInterruptedMessage(prompt)) return hits;
    if (wantCode) {
      FENCED_CODE_RE.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = FENCED_CODE_RE.exec(prompt)) !== null) {
        const block = m[1].trim();
        if (block && block.toLowerCase().includes(qLower)) {
          hits.push({ kind: 'code', text: block, copyText: block.slice(0, 800) });
        }
      }
    }
    if (wantText && prompt.toLowerCase().includes(qLower)) {
      hits.push({ kind: 'prompt', text: prompt, copyText: prompt.slice(0, 800) });
    }
    return hits;
  }

  if (entry.type === 'PLANNER_RESPONSE') {
    if (wantCmd && Array.isArray(entry.tool_calls)) {
      for (const tc of entry.tool_calls) {
        if (/run_command/.test(String(tc?.name || ''))) {
          const cmd = String(unquoteArg(tc?.args?.CommandLine) || '').trim();
          if (cmd && cmd.toLowerCase().includes(qLower)) {
            hits.push({ kind: 'cmd', text: cmd, copyText: cmd.slice(0, 800) });
          }
        }
      }
    }
    const content = typeof entry.content === 'string' ? entry.content : '';
    if (content) {
      if (wantCode) {
        FENCED_CODE_RE.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = FENCED_CODE_RE.exec(content)) !== null) {
          const block = m[1].trim();
          if (block && block.toLowerCase().includes(qLower)) {
            hits.push({ kind: 'code', text: block, copyText: block.slice(0, 800) });
          }
        }
      }
      if (wantText && content.toLowerCase().includes(qLower)) {
        hits.push({ kind: 'reply', text: content, copyText: '' });
      }
    }
    return hits;
  }

  if (entry.type === 'GENERIC' && wantCmd) {
    const content = typeof entry.content === 'string' ? entry.content : '';
    const marker = content.indexOf('Command output:');
    if (marker >= 0) {
      const out = content.slice(marker + 15).trim();
      if (out && out.toLowerCase().includes(qLower)) {
        hits.push({ kind: 'cmd', text: out, copyText: out.slice(0, 800) });
      }
    }
  }
  return hits;
}

export function searchTranscripts(
  query: string,
  opts: {
    geminiHome: string;
    scope?: SearchScope;
    maxResults?: number;
    maxConversations?: number;
    maxPerConversation?: number;
  }
): SearchPayload {
  const q = String(query || '').trim();
  const scope: SearchScope = ['all', 'text', 'code', 'cmd'].includes(opts.scope || '')
    ? (opts.scope as SearchScope)
    : 'all';
  const hasNonAscii = /[^\x00-\x7f]/.test(q);
  if (!q || (!hasNonAscii && q.length < 2)) {
    return { query: q, scope, results: [], scanned: 0, truncated: false };
  }

  const maxResults = Math.min(100, Math.max(1, opts.maxResults ?? 40));
  const maxConversations = opts.maxConversations ?? 200;
  const maxPerConv = opts.maxPerConversation ?? 3;

  const sessions = listAllRecentSessions(opts.geminiHome, maxConversations + 1);
  let truncated = sessions.length > maxConversations;
  const targetSessions = sessions.slice(0, maxConversations);
  const qLower = q.toLowerCase();
  const canPrefilter = !/[\\"]/.test(qLower);

  const results: SearchHit[] = [];
  let scanned = 0;

  for (const session of targetSessions) {
    if (results.length >= maxResults) {
      truncated = true;
      break;
    }
    if (!existsSync(session.filePath)) continue;
    scanned++;

    let size = 0;
    try {
      size = statSync(session.filePath).size;
    } catch {
      continue;
    }

    let raw: string;
    try {
      raw = readTail(session.filePath, size);
    } catch {
      continue;
    }
    if (!raw || (canPrefilter && !raw.toLowerCase().includes(qLower))) {
      continue;
    }

    const sessionHits: SearchHit[] = [];

    if (session.source === 'gemini-cli') {
      const conv = parseGeminiCliSessionFile(session.filePath);
      if (!conv) continue;
      let turnNum = 0;
      const wantText = scope === 'all' || scope === 'text';
      const wantCode = scope === 'all' || scope === 'code';
      const wantCmd = scope === 'all' || scope === 'cmd';

      for (const msg of conv.messages) {
        if (msg.type === 'user') turnNum++;
        const text = partListToText(msg.displayContent ?? msg.content);
        const matches: CandidateMatch[] = [];

        if (msg.type === 'user') {
          if (wantCode) {
            FENCED_CODE_RE.lastIndex = 0;
            let m: RegExpExecArray | null;
            while ((m = FENCED_CODE_RE.exec(text)) !== null) {
              const block = m[1].trim();
              if (block && block.toLowerCase().includes(qLower)) {
                matches.push({ kind: 'code', text: block, copyText: block.slice(0, 800) });
              }
            }
          }
          if (wantText && text.toLowerCase().includes(qLower)) {
            matches.push({ kind: 'prompt', text, copyText: text.slice(0, 800) });
          }
        } else if (msg.type === 'gemini') {
          if (wantCmd && Array.isArray(msg.toolCalls)) {
            for (const tc of msg.toolCalls) {
              if (/shell|command|bash|exec/i.test(String(tc.name || ''))) {
                const cmd = String(tc.args?.command || tc.args?.cmd || '').trim();
                if (cmd && cmd.toLowerCase().includes(qLower)) {
                  matches.push({ kind: 'cmd', text: cmd, copyText: cmd.slice(0, 800) });
                }
                const out = partListToText(tc.result).trim();
                if (out && out.toLowerCase().includes(qLower)) {
                  matches.push({ kind: 'cmd', text: out, copyText: out.slice(0, 800) });
                }
              }
            }
          }
          if (wantCode) {
            FENCED_CODE_RE.lastIndex = 0;
            let m: RegExpExecArray | null;
            while ((m = FENCED_CODE_RE.exec(text)) !== null) {
              const block = m[1].trim();
              if (block && block.toLowerCase().includes(qLower)) {
                matches.push({ kind: 'code', text: block, copyText: block.slice(0, 800) });
              }
            }
          }
          if (wantText && text.toLowerCase().includes(qLower)) {
            matches.push({ kind: 'reply', text, copyText: '' });
          }
        }

        if (!matches.length) continue;
        const first = matches[0];
        const snip = buildSnippet(first.text, qLower);
        if (!snip) continue;
        const ts = msg.timestamp ? Date.parse(msg.timestamp) : NaN;
        sessionHits.push({
          sessionKey: session.sessionKey,
          conversationId: session.rawId,
          source: 'gemini-cli',
          title: session.title,
          turnNumber: turnNum || 1,
          kind: first.kind,
          snippet: snip.snippet,
          matchStart: snip.matchStart,
          matchLength: snip.matchLength,
          copyText: first.copyText,
          timestampMs: Number.isFinite(ts) ? ts : session.updatedAtMs,
        });
      }
    } else {
      let title = session.title;
      let turnNum = 0;
      for (const line of raw.split('\n')) {
        if (!line) continue;
        const isUserLine = line.includes('"USER_INPUT"');
        const mayMatch = !canPrefilter || line.toLowerCase().includes(qLower);
        if (!isUserLine && !mayMatch) continue;
        let entry: TranscriptEntry;
        try {
          entry = JSON.parse(line);
        } catch {
          continue;
        }
        if (entry?.type === 'USER_INPUT') {
          const p = extractUserPrompt(entry.content);
          if (p && !isInterruptedMessage(p)) {
            turnNum++;
            if (!title) title = p.split(/\r?\n/)[0].trim().slice(0, 72);
          }
        }
        if (!mayMatch) continue;
        const matches = matchAgyEntry(entry, qLower, scope);
        if (!matches.length) continue;
        const first = matches[0];
        const snip = buildSnippet(first.text, qLower);
        if (!snip) continue;
        const ts = entry.created_at ? Date.parse(entry.created_at) : NaN;
        sessionHits.push({
          sessionKey: session.sessionKey,
          conversationId: session.rawId,
          source: session.source,
          title: title || session.rawId.slice(0, 12),
          turnNumber: turnNum || 1,
          kind: first.kind,
          snippet: snip.snippet,
          matchStart: snip.matchStart,
          matchLength: snip.matchLength,
          copyText: first.copyText,
          timestampMs: Number.isFinite(ts) ? ts : session.updatedAtMs,
        });
      }
    }

    for (const hit of sessionHits.slice(-maxPerConv).reverse()) {
      if (results.length >= maxResults) {
        truncated = true;
        break;
      }
      results.push(hit);
    }
  }

  return { query: q, scope, results, scanned, truncated };
}

