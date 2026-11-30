import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  classifyAgyToolCall,
  extractSubagentRefs,
  extractUserPrompt,
  getAgySourceDirs,
  getFileStamp,
  isInterruptedMessage,
  listAgySessionsForDir,
  readTranscriptJsonl,
  transcriptToNormalizedRequests,
} from './antigravity';
import {
  classifyGeminiCliTool,
  geminiCliToNormalizedRequests,
  listGeminiCliSessions,
  parseGeminiCliSessionFile,
  partListToText,
} from './gemini-cli';
import {
  getAgyCliDir,
  getAgyDbPath,
  getAgyDesktopDir,
  getAgyTranscriptPath,
  getGeminiCliTmpDir,
  makeAgySessionKey,
  parseSessionKey,
} from './paths';
import { buildRateCatalog, estimateRequestCost, formatModelLabel, sumRequestCosts } from './pricing';
import { DEFAULT_SETTINGS } from './settings';
import {
  dbToNormalizedRequests,
  getSqliteFileStamp,
  readConversationDb,
  type DecodedGeneration,
} from './sqlite-reader';
import type {
  ContextCategory,
  ContextWindowSummary,
  LensSettings,
  ModelRate,
  NormalizedRequestEvent,
  PricingMode,
  RecentSessionItem,
  RoleTelemetry,
  SessionPayload,
  SessionSeriesPoint,
  SubagentSummary,
  SubagentTelemetry,
  ToolBreakdownItem,
  ToolCategory,
  TurnSummary,
} from './types';

function posNum(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function diffMs(start: number | null, end: number | null): number | null {
  return Number.isFinite(start) && Number.isFinite(end) && (end as number) >= (start as number)
    ? (end as number) - (start as number)
    : null;
}

export function mergeIntervalDuration(intervals: Array<[number, number]>): number {
  if (!intervals.length) return 0;
  const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
  let total = 0;
  let cur: [number, number] | null = null;
  for (const [s, e] of sorted) {
    if (!cur || s > cur[1]) {
      if (cur) total += cur[1] - cur[0];
      cur = [s, e];
    } else {
      cur[1] = Math.max(cur[1], e);
    }
  }
  if (cur) total += cur[1] - cur[0];
  return total;
}

export function listAllRecentSessions(geminiHome: string, limit = 40): RecentSessionItem[] {
  const all: RecentSessionItem[] = [];
  for (const { dir, source } of getAgySourceDirs(geminiHome)) {
    all.push(...listAgySessionsForDir(dir, source, limit));
  }
  all.push(...listGeminiCliSessions(geminiHome, limit));
  all.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  return all.slice(0, limit);
}

function buildContextSummary(
  generations: DecodedGeneration[],
  fallbackUsed: number,
  contextLimitOverride: number
): Omit<
  ContextWindowSummary,
  | 'checkpointCount'
  | 'latestInputTokens'
  | 'latestCacheReadTokens'
  | 'latestOutputTokens'
  | 'latestRequestAtMs'
  | 'cacheTtlMs'
  | 'burnPerTurnTokens'
  | 'estTurnsToWarn'
  | 'warnPercent'
> {
  const latestWithCtx = [...generations].reverse().find((g) => g.context && g.context.maxTokens > 0);
  const latestWithCats = [...generations].reverse().find((g) => g.context && g.context.categories.length > 0);
  const latestWithInput = [...generations].reverse().find((g) => (g.providerInputTokens || 0) > 0);

  const usedTokens = latestWithCtx?.context?.usedTokens ?? latestWithInput?.providerInputTokens ?? fallbackUsed ?? 0;
  const nativeMaxTokens = latestWithCtx?.context?.maxTokens ?? null;
  const maxTokens =
    contextLimitOverride > 0 ? contextLimitOverride : nativeMaxTokens || DEFAULT_SETTINGS.contextLimitOverride;
  const usedPercent =
    maxTokens > 0 ? Number(Math.min(100, (usedTokens / maxTokens) * 100).toFixed(1)) : null;

  const rawCats =
    latestWithCtx?.context?.categories.length
      ? latestWithCtx.context.categories
      : latestWithCats?.context?.categories || [];

  const categories: ContextCategory[] = rawCats
    .map((cat) => {
      const children = [...(cat.children || [])]
        .filter((c) => c && (c.tokens > 0 || c.label))
        .sort((a, b) => b.tokens - a.tokens)
        .slice(0, 12)
        .map((c) => ({
          label: String(c.label || '—').slice(0, 96),
          tokens: c.tokens || 0,
          percent: cat.tokens > 0 ? Number(((c.tokens / cat.tokens) * 100).toFixed(1)) : 0,
        }));
      return {
        key: cat.key,
        label: cat.label,
        tokens: cat.tokens,
        percent: usedTokens > 0 ? Number(((cat.tokens / usedTokens) * 100).toFixed(1)) : 0,
        childCount: cat.children?.length || 0,
        children,
      };
    })
    .sort((a, b) => b.tokens - a.tokens);

  let chatTokens = 0;
  let staticOverheadTokens = 0;
  for (const c of categories) {
    if (/chat|message/i.test(c.label)) {
      chatTokens += c.tokens;
    } else {
      staticOverheadTokens += c.tokens;
    }
  }
  const staticOverheadPercent =
    usedTokens > 0 && staticOverheadTokens > 0
      ? Number(((staticOverheadTokens / usedTokens) * 100).toFixed(1))
      : 0;

  return {
    usedTokens,
    maxTokens,
    nativeMaxTokens,
    usedPercent,
    categories,
    chatTokens,
    staticOverheadTokens,
    staticOverheadPercent,
  };
}

function summarizeToolBreakdown(turns: TurnSummary[]): ToolBreakdownItem[] {
  const map = new Map<ToolCategory, ToolBreakdownItem>();
  let totalEstTokens = 0;

  for (const turn of turns) {
    for (const tc of turn.toolCalls) {
      let row = map.get(tc.category);
      if (!row) {
        row = {
          category: tc.category,
          calls: 0,
          errors: 0,
          durationMs: 0,
          estOutputTokens: 0,
          sharePercent: 0,
        };
        map.set(tc.category, row);
      }
      row.calls++;
      if (tc.error) row.errors++;
      if (Number.isFinite(tc.durationMs)) row.durationMs += tc.durationMs as number;
      row.estOutputTokens += tc.estOutputTokens || 0;
      totalEstTokens += tc.estOutputTokens || 0;
    }
  }

  return [...map.values()]
    .map((r) => ({
      ...r,
      sharePercent: totalEstTokens > 0 ? Number(((r.estOutputTokens / totalEstTokens) * 100).toFixed(1)) : 0,
    }))
    .sort((a, b) => b.estOutputTokens - a.estOutputTokens || b.calls - a.calls);
}

function inspectSubagent(
  ref: { conversationId: string; role: string },
  opts: {
    baseDir: string;
    source: 'agy' | 'agy-cli';
    enableSqlite: boolean;
    catalog: ModelRate[];
    pricingMode: PricingMode;
    contextLimitOverride: number;
  }
): SubagentTelemetry | null {
  const sessionKey = makeAgySessionKey(opts.source, ref.conversationId);
  const dbPath = getAgyDbPath(opts.baseDir, ref.conversationId);
  const parsedDb = readConversationDb(dbPath, { enabled: opts.enableSqlite });

  let reqs: NormalizedRequestEvent[] = [];
  if (parsedDb) {
    reqs = dbToNormalizedRequests(parsedDb, sessionKey, ref.conversationId, opts.source);
  } else {
    const trPath = getAgyTranscriptPath(opts.baseDir, ref.conversationId);
    const entries = readTranscriptJsonl(trPath);
    reqs = transcriptToNormalizedRequests(entries, sessionKey, ref.conversationId, opts.source);
  }
  if (!reqs.length) return null;

  const inputTokens = reqs.reduce((s, r) => s + r.inputTokens, 0);
  const cacheReadTokens = reqs.reduce((s, r) => s + r.cacheReadTokens, 0);
  const outputTokens = reqs.reduce((s, r) => s + r.outputTokens, 0);
  const promptTotal = inputTokens + cacheReadTokens;
  const ctx = buildContextSummary(parsedDb?.generations || [], promptTotal, opts.contextLimitOverride);
  const latestModel = [...reqs].reverse().find((r) => r.model)?.model || '';
  const speedReqs = reqs.filter((r) => r.tps != null && r.outputTokens > 0);
  const speedDur = speedReqs.reduce((s, r) => s + (r.tpsDurationMs || 0), 0);
  const ttfts = reqs.map((r) => r.ttftMs).filter((x): x is number => Number.isFinite(x));
  const times = reqs.map((r) => r.timestampMs).filter((x): x is number => Number.isFinite(x));

  return {
    sessionKey,
    conversationId: ref.conversationId,
    role: ref.role,
    model: formatModelLabel(latestModel),
    requests: reqs.length,
    inputTokens,
    cacheReadTokens,
    outputTokens,
    totalTokens: promptTotal + outputTokens,
    cacheHitPercent: promptTotal > 0 ? Number(((cacheReadTokens / promptTotal) * 100).toFixed(1)) : null,
    tps:
      speedDur > 0
        ? Number(((speedReqs.reduce((s, r) => s + r.outputTokens, 0) * 1000) / speedDur).toFixed(1))
        : null,
    avgTtftMs: ttfts.length ? Math.round(ttfts.reduce((s, x) => s + x, 0) / ttfts.length) : null,
    latestRequestAtMs: times.length ? Math.max(...times) : null,
    contextUsed: ctx.usedTokens,
    contextMax: ctx.maxTokens,
    contextPercent: ctx.usedPercent,
    costUsd: sumRequestCosts(reqs, opts.catalog, { pricingMode: opts.pricingMode }),
  };
}

interface SessionCacheEntry {
  stamp: string;
  includeSubagents: boolean;
  recentSig: string;
  rev: number;
  payload: Omit<SessionPayload, 'recent' | 'rev'>;
}

const SESSION_CACHE = new Map<string, SessionCacheEntry>();
let revCounter = 0;

export function clearSessionCache(): void {
  SESSION_CACHE.clear();
}

export function getSessionTelemetry(
  requestedKey: string,
  opts: {
    geminiHome: string;
    settings: LensSettings;
    enableSqlite: boolean;
    knownRev?: number;
    includeSubagents?: boolean;
  }
): SessionPayload {
  const recentFull = listAllRecentSessions(opts.geminiHome, 35);
  const recent = recentFull.map(({ sessionKey, rawId, source, title, updatedAtMs }) => ({
    sessionKey,
    rawId,
    source,
    title,
    updatedAtMs,
  }));
  const recentSig = recent.map((r) => `${r.sessionKey}:${r.updatedAtMs}`).join(',');

  const includeSubagents = opts.includeSubagents !== false;
  const knownRev = opts.knownRev || 0;

  // Resolve target session
  let targetKey = '';
  if (requestedKey && parseSessionKey(requestedKey)) {
    const parsed = parseSessionKey(requestedKey)!;
    if (parsed.source === 'gemini-cli' && parsed.projectHash && parsed.fileName) {
      const fp = join(getGeminiCliTmpDir(opts.geminiHome), parsed.projectHash, 'chats', parsed.fileName);
      if (existsSync(fp)) targetKey = requestedKey;
    } else {
      const baseDir =
        parsed.source === 'agy-cli' ? getAgyCliDir(opts.geminiHome) : getAgyDesktopDir(opts.geminiHome);
      if (
        existsSync(getAgyTranscriptPath(baseDir, parsed.rawId)) ||
        existsSync(getAgyDbPath(baseDir, parsed.rawId))
      ) {
        targetKey = makeAgySessionKey(parsed.source === 'agy-cli' ? 'agy-cli' : 'agy', parsed.rawId);
      }
    }
  }
  if (!targetKey) {
    targetKey = recent[0]?.sessionKey || '';
  }
  if (!targetKey) {
    return {
      sessionKey: '',
      rawId: '',
      source: '',
      title: '',
      model: '—',
      empty: true,
      rev: 0,
      recent,
    };
  }

  const parsedKey = parseSessionKey(targetKey)!;
  const catalog = buildRateCatalog(opts.settings.customRates);
  const pricingMode: PricingMode = opts.settings.pricingMode === 'promo' ? 'promo' : 'standard';
  const ctxLimit =
    opts.settings.contextLimitOverride !== undefined
      ? Number(opts.settings.contextLimitOverride)
      : DEFAULT_SETTINGS.contextLimitOverride;
  const warnPercent = Number(opts.settings.contextWarnPercent) || DEFAULT_SETTINGS.contextWarnPercent;
  const settingsSig = `${pricingMode}:${ctxLimit}:${warnPercent}:${opts.enableSqlite}:${JSON.stringify(
    opts.settings.customRates
  )}`;

  // Branch A: Gemini CLI session
  if (parsedKey.source === 'gemini-cli' && parsedKey.projectHash && parsedKey.fileName) {
    const filePath = join(
      getGeminiCliTmpDir(opts.geminiHome),
      parsedKey.projectHash,
      'chats',
      parsedKey.fileName
    );
    const stamp = `gcli#${getFileStamp(filePath)}#${settingsSig}`;
    const cacheKey = `${opts.geminiHome}\0${targetKey}`;
    const cached = SESSION_CACHE.get(cacheKey);
    if (cached && cached.stamp === stamp) {
      if (knownRev && knownRev === cached.rev && cached.recentSig === recentSig) {
        return {
          unchanged: true,
          rev: cached.rev,
          sessionKey: targetKey,
          rawId: parsedKey.rawId,
          source: 'gemini-cli',
          title: cached.payload.title,
          model: cached.payload.model,
          recent,
        };
      }
      return { ...cached.payload, recent, rev: cached.rev };
    }

    const conv = parseGeminiCliSessionFile(filePath, parsedKey.projectHash);
    if (!conv) {
      return {
        sessionKey: targetKey,
        rawId: parsedKey.rawId,
        source: 'gemini-cli',
        title: parsedKey.rawId,
        model: '—',
        empty: true,
        rev: 0,
        recent,
      };
    }

    const reqs = geminiCliToNormalizedRequests(conv, targetKey).map((r) => ({
      ...r,
      costUsd: estimateRequestCost(r, catalog, { pricingMode }),
    }));

    const turns: TurnSummary[] = [];
    let currentTurn: TurnSummary | null = null;
    let errorCount = 0;
    let latestModel = '';

    for (let i = 0; i < conv.messages.length; i++) {
      const msg = conv.messages[i];
      const msgMs = msg.timestamp ? Date.parse(msg.timestamp) : NaN;
      const validMs = Number.isFinite(msgMs) ? msgMs : null;

      if (msg.type === 'user') {
        const text = partListToText(msg.displayContent ?? msg.content);
        const promptTitle = (text.split(/\r?\n/)[0] || `Turn ${turns.length + 1}`).trim().slice(0, 96);
        currentTurn = {
          turnNumber: turns.length + 1,
          stepIndexStart: i,
          stepIndexEnd: i,
          promptTitle,
          model: '',
          startedAtMs: validMs,
          completedAtMs: null,
          durationMs: null,
          toolTimeMs: 0,
          requestCount: 0,
          inputTokens: 0,
          cacheReadTokens: 0,
          outputTokens: 0,
          thinkingTokens: 0,
          totalTokens: 0,
          cacheHitPercent: null,
          costUsd: null,
          toolCalls: [],
          status: 'running',
        };
        turns.push(currentTurn);
        continue;
      }

      if (msg.type === 'error') {
        errorCount++;
        if (currentTurn) currentTurn.status = 'error';
        continue;
      }

      if (msg.type === 'gemini') {
        if (msg.model) latestModel = msg.model;
        if (currentTurn) {
          currentTurn.stepIndexEnd = i;
          if (validMs && validMs > (currentTurn.completedAtMs || 0)) {
            currentTurn.completedAtMs = validMs;
          }
          const rawPrompt = posNum(msg.tokens?.input);
          const cacheRead = posNum(msg.tokens?.cached);
          const uncachedIn = Math.max(0, rawPrompt >= cacheRead ? rawPrompt - cacheRead : rawPrompt);
          const outTok = posNum(msg.tokens?.output);
          const thinkTok = posNum(msg.tokens?.thoughts);

          currentTurn.inputTokens += uncachedIn;
          currentTurn.cacheReadTokens += cacheRead;
          currentTurn.outputTokens += outTok;
          currentTurn.thinkingTokens += thinkTok;
          currentTurn.requestCount++;
          currentTurn.model = formatModelLabel(msg.model || latestModel);

          if (Array.isArray(msg.toolCalls)) {
            msg.toolCalls.forEach((tc, idx) => {
              currentTurn!.toolCalls.push(classifyGeminiCliTool(tc, idx));
            });
          } else if (partListToText(msg.content)) {
            currentTurn.status = 'complete';
          }
        }
      }
    }

    for (let i = 0; i < turns.length; i++) {
      const t = turns[i];
      if (i < turns.length - 1 && t.status === 'running') t.status = 'complete';
      t.durationMs = diffMs(t.startedAtMs, t.completedAtMs);
      const promptTotal = t.inputTokens + t.cacheReadTokens;
      t.totalTokens = promptTotal + t.outputTokens;
      t.cacheHitPercent =
        promptTotal > 0 ? Number(((t.cacheReadTokens / promptTotal) * 100).toFixed(1)) : null;
      t.costUsd = estimateRequestCost(
        {
          model: t.model,
          inputTokens: t.inputTokens,
          cacheReadTokens: t.cacheReadTokens,
          outputTokens: t.outputTokens,
          timestampMs: t.startedAtMs,
        },
        catalog,
        { pricingMode }
      );
    }

    const totalIn = reqs.reduce((s, r) => s + r.inputTokens, 0);
    const totalCache = reqs.reduce((s, r) => s + r.cacheReadTokens, 0);
    const totalOut = reqs.reduce((s, r) => s + r.outputTokens, 0);
    const totalThink = reqs.reduce((s, r) => s + r.thinkingTokens, 0);
    const totalPrompt = totalIn + totalCache;
    const latestReq = [...reqs].reverse().find((r) => r.inputTokens + r.cacheReadTokens + r.outputTokens > 0);
    const latestUsed = latestReq ? latestReq.inputTokens + latestReq.cacheReadTokens : 0;
    const maxTokens = ctxLimit > 0 ? ctxLimit : DEFAULT_SETTINGS.contextLimitOverride;
    const usedPercent = maxTokens > 0 ? Number(Math.min(100, (latestUsed / maxTokens) * 100).toFixed(1)) : null;
    const burnPerTurnTokens = turns.length > 0 && latestUsed > 0 ? Math.round(latestUsed / turns.length) : null;
    const warnTarget = Math.round(maxTokens * (warnPercent / 100));
    const estTurnsToWarn =
      burnPerTurnTokens && warnTarget > 0
        ? Math.max(0, Math.floor((warnTarget - latestUsed) / burnPerTurnTokens))
        : null;
    const reqTimes = reqs.map((r) => r.timestampMs).filter((x): x is number => Number.isFinite(x));
    const latestRequestAtMs = reqTimes.length ? Math.max(...reqTimes) : null;

    const seriesOffset = Math.max(0, reqs.length - 60);
    const series: SessionSeriesPoint[] = reqs.slice(-60).map((r, idx) => ({
      idx: seriesOffset + idx + 1,
      timestampMs: r.timestampMs,
      usedTokens: r.contextUsedTokens ?? r.inputTokens + r.cacheReadTokens,
      inputTokens: r.inputTokens,
      cacheReadTokens: r.cacheReadTokens,
      outputTokens: r.outputTokens,
      cacheHitPercent: r.cacheHitPercent,
      tps: r.tps,
      ttftMs: r.ttftMs,
      costUsd: r.costUsd,
      error: !!r.error,
    }));

    const payload: Omit<SessionPayload, 'recent' | 'rev'> = {
      sessionKey: targetKey,
      rawId: conv.sessionId,
      source: 'gemini-cli',
      title: recent.find((r) => r.sessionKey === targetKey)?.title || conv.summary || conv.sessionId.slice(0, 12),
      model: formatModelLabel(latestModel) || '—',
      sqliteEnriched: false,
      contextWindow: {
        usedTokens: latestUsed,
        maxTokens,
        nativeMaxTokens: null,
        usedPercent,
        categories: [],
        chatTokens: latestUsed,
        staticOverheadTokens: 0,
        staticOverheadPercent: 0,
        checkpointCount: 0,
        latestInputTokens: latestReq?.inputTokens || 0,
        latestCacheReadTokens: latestReq?.cacheReadTokens || 0,
        latestOutputTokens: latestReq?.outputTokens || 0,
        latestRequestAtMs,
        cacheTtlMs: 300_000,
        burnPerTurnTokens,
        estTurnsToWarn,
        warnPercent,
      },
      telemetry: {
        turnCount: turns.length,
        requestCount: reqs.length,
        toolCount: turns.reduce((s, t) => s + t.toolCalls.length, 0),
        errorCount,
        inputTokens: totalIn,
        cacheReadTokens: totalCache,
        outputTokens: totalOut,
        thinkingTokens: totalThink,
        totalTokens: totalPrompt + totalOut,
        cacheHitPercent: totalPrompt > 0 ? Number(((totalCache / totalPrompt) * 100).toFixed(1)) : null,
        tps: null,
        peakTps: null,
        avgTtftMs: null,
        modelTimeMs: null,
        toolTimeMs: null,
        costUsd: sumRequestCosts(reqs, catalog, { pricingMode }),
        roles: null,
        toolBreakdown: summarizeToolBreakdown(turns),
      },
      series,
      turns,
      subagents: [],
      subagentSummary: null,
    };

    const rev = ++revCounter;
    SESSION_CACHE.delete(cacheKey);
    SESSION_CACHE.set(cacheKey, { stamp, includeSubagents, recentSig, rev, payload });
    if (SESSION_CACHE.size > 16) {
      const oldest = SESSION_CACHE.keys().next().value;
      if (oldest) SESSION_CACHE.delete(oldest);
    }
    return { ...payload, recent, rev };
  }

  // Branch B: Antigravity Desktop / Antigravity CLI session
  const agySource: 'agy' | 'agy-cli' = parsedKey.source === 'agy-cli' ? 'agy-cli' : 'agy';
  const baseDir =
    agySource === 'agy-cli' ? getAgyCliDir(opts.geminiHome) : getAgyDesktopDir(opts.geminiHome);
  const trPath = getAgyTranscriptPath(baseDir, parsedKey.rawId);
  const dbPath = getAgyDbPath(baseDir, parsedKey.rawId);
  const entries = readTranscriptJsonl(trPath);
  const subRefs = includeSubagents ? extractSubagentRefs(entries) : [];
  const subSig = subRefs
    .map((s) => `${s.conversationId}:${getSqliteFileStamp(getAgyDbPath(baseDir, s.conversationId))}`)
    .join(',');

  const stamp = [getFileStamp(trPath), getSqliteFileStamp(dbPath), subSig, settingsSig].join('#');
  const cacheKey = `${opts.geminiHome}\0${targetKey}`;
  const cached = SESSION_CACHE.get(cacheKey);
  if (cached && (cached.includeSubagents || !includeSubagents) && cached.stamp === stamp) {
    if (knownRev && knownRev === cached.rev && cached.recentSig === recentSig) {
      return {
        unchanged: true,
        rev: cached.rev,
        sessionKey: targetKey,
        rawId: parsedKey.rawId,
        source: agySource,
        title: cached.payload.title,
        model: cached.payload.model,
        recent,
      };
    }
    return { ...cached.payload, recent, rev: cached.rev };
  }

  const parsedDb = readConversationDb(dbPath, { enabled: opts.enableSqlite });

  const turns: Array<TurnSummary & { _stepModel?: string }> = [];
  let curTurn: (TurnSummary & { _stepModel?: string }) | null = null;
  let activeModel = '';
  let latestIn = 0;
  let latestCache = 0;
  let latestOut = 0;
  let totalIn = 0;
  let totalCache = 0;
  let totalOut = 0;
  const toolIntervals: Array<[number, number]> = [];

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const stepTime = Number.isInteger(entry.step_index)
      ? parsedDb?.stepTimes.get(entry.step_index as number)
      : undefined;
    const createdMs = stepTime?.createdMs ?? (entry.created_at ? Date.parse(entry.created_at) : null);
    const doneMs = stepTime?.completedMs ?? stepTime?.finishedMs ?? null;

    if (entry.type === 'USER_INPUT') {
      if (isInterruptedMessage(entry.content)) continue;
      const modelSwitch = (entry.content || '').match(/changed setting `Model Selection` from .*? to ([^\n]+?)\./);
      if (modelSwitch) activeModel = modelSwitch[1].trim();
      const prompt = extractUserPrompt(entry.content);
      const startStep = Number.isInteger(entry.step_index)
        ? (entry.step_index as number)
        : (turns.at(-1)?.stepIndexEnd ?? 0) + 1;
      curTurn = {
        turnNumber: turns.length + 1,
        stepIndexStart: startStep,
        stepIndexEnd: startStep,
        promptTitle: (prompt.split(/\r?\n/)[0] || `Turn ${turns.length + 1}`).trim().slice(0, 96),
        model: '',
        startedAtMs: Number.isFinite(createdMs) ? createdMs : null,
        completedAtMs: null,
        durationMs: null,
        toolTimeMs: 0,
        requestCount: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        thinkingTokens: 0,
        totalTokens: 0,
        cacheHitPercent: null,
        costUsd: null,
        toolCalls: [],
        status: 'running',
        _stepModel: '',
      };
      turns.push(curTurn);
      continue;
    }

    if (curTurn) {
      if (Number.isInteger(entry.step_index) && (entry.step_index as number) > curTurn.stepIndexEnd) {
        curTurn.stepIndexEnd = entry.step_index as number;
      }
      if (Number.isFinite(doneMs) && (doneMs as number) > (curTurn.completedAtMs || 0)) {
        curTurn.completedAtMs = doneMs;
      }
    }

    if (entry.type === 'PLANNER_RESPONSE') {
      const inp = posNum(entry.input_tokens);
      const cch = posNum(entry.cache_read_tokens);
      const out = posNum(entry.output_tokens);
      totalIn += inp;
      totalCache += cch;
      totalOut += out;
      if (inp + cch + out > 0) {
        latestIn = inp;
        latestCache = cch;
        latestOut = out;
      }
      if (curTurn) {
        if (entry.model) curTurn._stepModel = entry.model;
        curTurn.inputTokens += inp;
        curTurn.cacheReadTokens += cch;
        curTurn.outputTokens += out;
      }

      const tcs = Array.isArray(entry.tool_calls) ? entry.tool_calls : [];
      for (let j = 0; j < tcs.length; j++) {
        const resEntry = entries[i + 1 + j];
        const resText = resEntry?.type === 'GENERIC' ? String(resEntry.content || '') : '';
        const resStep = Number.isInteger(resEntry?.step_index)
          ? parsedDb?.stepTimes.get(resEntry.step_index as number)
          : undefined;
        const parseHeaderTs = (label: string): number | null => {
          const m = resText.match(new RegExp(`${label}:\\s*([^\\r\\n]+)`));
          const parsed = m ? Date.parse(m[1]) : NaN;
          return Number.isFinite(parsed) ? parsed : null;
        };
        const tStart = resStep?.startedMs ?? parseHeaderTs('Created At');
        const tEnd = resStep?.completedMs ?? parseHeaderTs('Completed At');
        const tDur = diffMs(tStart, tEnd);
        if (tDur != null && tStart != null && tEnd != null) {
          toolIntervals.push([tStart, tEnd]);
        }
        if (curTurn) {
          if (tEnd != null && tEnd > (curTurn.completedAtMs || 0)) {
            curTurn.completedAtMs = tEnd;
          }
          curTurn.toolCalls.push({
            id: `${entry.step_index ?? i}-${j}`,
            ...classifyAgyToolCall(tcs[j]),
            durationMs: tDur,
            estOutputTokens: resText ? Math.round(resText.length / 4) : 0,
            error: Boolean(resEntry?.error),
          });
        }
      }

      if (curTurn && tcs.length === 0 && entry.content) {
        curTurn.status = 'complete';
      }
    }

    if (curTurn && entry.type === 'ERROR_MESSAGE') {
      curTurn.status = 'error';
    }
  }

  // Map SQLite generations to turns via binary search on stepIndex ranges
  const gensByTurn = new Map<number, DecodedGeneration[]>();
  const findTurnIndex = (stepIdx: number): number => {
    if (!Number.isInteger(stepIdx) || !turns.length) return -1;
    let lo = 0;
    let hi = turns.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (turns[mid].stepIndexEnd < stepIdx) lo = mid + 1;
      else hi = mid;
    }
    return turns[lo] && turns[lo].stepIndexStart <= stepIdx ? lo : -1;
  };

  for (const g of parsedDb?.generations || []) {
    let bestTurn = -1;
    for (const s of g.stepIndices) {
      const ti = findTurnIndex(s);
      if (ti >= 0 && (bestTurn < 0 || ti < bestTurn)) bestTurn = ti;
    }
    if (bestTurn < 0) continue;
    let list = gensByTurn.get(bestTurn);
    if (!list) {
      list = [];
      gensByTurn.set(bestTurn, list);
    }
    list.push(g);
  }

  const rawReqs = parsedDb
    ? dbToNormalizedRequests(parsedDb, targetKey, parsedKey.rawId, agySource)
    : transcriptToNormalizedRequests(entries, targetKey, parsedKey.rawId, agySource);
  const reqs = rawReqs.map((r) => ({
    ...r,
    costUsd: estimateRequestCost(r, catalog, { pricingMode }),
  }));

  const execEnum = (parsedDb?.generations || []).find((g) => g.executionModelEnum)?.executionModelEnum ?? null;
  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i];
    if (i < turns.length - 1 && turn.status === 'running') turn.status = 'complete';
    turn.durationMs = diffMs(turn.startedAtMs, turn.completedAtMs);
    turn.toolTimeMs = turn.toolCalls.reduce((s, tc) => s + (tc.durationMs || 0), 0);

    const turnGens = gensByTurn.get(i) || [];
    if (turnGens.length) {
      const gi = turnGens.reduce((s, g) => s + g.inputTokens, 0);
      const gc = turnGens.reduce((s, g) => s + g.cacheReadTokens, 0);
      const go = turnGens.reduce((s, g) => s + g.outputTokens, 0);
      const gt = turnGens.reduce((s, g) => s + g.thinkingTokens, 0);
      if (gi + gc + go > 0) {
        turn.inputTokens = gi;
        turn.cacheReadTokens = gc;
        turn.outputTokens = go;
        turn.thinkingTokens = gt;
      }
      turn.requestCount = turnGens.length;
      const genModel = [...turnGens].reverse().find((g) => g.modelName)?.modelName;
      turn.model = formatModelLabel(genModel || turn._stepModel || activeModel);
      turn.costUsd = sumRequestCosts(
        turnGens.map((g) => ({
          model: g.modelName,
          role: g.role || (execEnum && g.modelEnum ? (g.modelEnum === execEnum ? 'execution' : 'planner') : ''),
          inputTokens: g.inputTokens,
          cacheReadTokens: g.cacheReadTokens,
          outputTokens: g.outputTokens,
          timestampMs: turn.startedAtMs,
        })),
        catalog,
        { pricingMode }
      );
    } else {
      turn.model = formatModelLabel(turn._stepModel || activeModel);
      turn.costUsd =
        turn.inputTokens + turn.cacheReadTokens + turn.outputTokens > 0
          ? estimateRequestCost(
              {
                model: turn.model,
                inputTokens: turn.inputTokens,
                cacheReadTokens: turn.cacheReadTokens,
                outputTokens: turn.outputTokens,
                timestampMs: turn.startedAtMs,
              },
              catalog,
              { pricingMode }
            )
          : null;
    }

    const promptTotal = turn.inputTokens + turn.cacheReadTokens;
    turn.totalTokens = promptTotal + turn.outputTokens;
    turn.cacheHitPercent =
      promptTotal > 0 ? Number(((turn.cacheReadTokens / promptTotal) * 100).toFixed(1)) : null;
    delete turn._stepModel;
  }

  const mergedToolTimeMs = mergeIntervalDuration(toolIntervals);

  if (reqs.length > 0) {
    const ri = reqs.reduce((s, r) => s + r.inputTokens, 0);
    const rc = reqs.reduce((s, r) => s + r.cacheReadTokens, 0);
    const ro = reqs.reduce((s, r) => s + r.outputTokens, 0);
    if (ri + rc + ro > 0) {
      totalIn = ri;
      totalCache = rc;
      totalOut = ro;
    }
    const lastNonZero = [...reqs].reverse().find((r) => r.inputTokens + r.cacheReadTokens + r.outputTokens > 0);
    if (lastNonZero) {
      latestIn = lastNonZero.inputTokens;
      latestCache = lastNonZero.cacheReadTokens;
      latestOut = lastNonZero.outputTokens;
    }
    const lastModel = [...reqs].reverse().find((r) => r.model)?.model;
    if (lastModel) activeModel = lastModel;
  }

  const promptTotal = totalIn + totalCache;
  const totalTokens = promptTotal + totalOut;
  const tpsValues = reqs.map((r) => r.tps).filter((x): x is number => Number.isFinite(x));
  const ttftValues = reqs.map((r) => r.ttftMs).filter((x): x is number => Number.isFinite(x));
  const speedReqs = reqs.filter((r) => r.tps != null && r.outputTokens > 0);
  const speedDurMs = speedReqs.reduce((s, r) => s + (r.tpsDurationMs || 0), 0);
  const modelTimeMs = reqs.reduce((s, r) => s + (r.durationMs || 0), 0);

  const ctxBase = buildContextSummary(parsedDb?.generations || [], latestIn + latestCache, ctxLimit);
  const lastCheckpoint = parsedDb?.checkpointSteps.length ? Math.max(...parsedDb.checkpointSteps) : -1;
  const turnsSinceCheckpoint =
    lastCheckpoint >= 0 ? turns.filter((t) => t.stepIndexEnd > lastCheckpoint).length : turns.length;
  const chatTokensEst =
    ctxBase.chatTokens > 0 ? ctxBase.chatTokens : Math.max(0, ctxBase.usedTokens - ctxBase.staticOverheadTokens);
  const burnPerTurnTokens =
    turnsSinceCheckpoint > 0 && chatTokensEst > 0 ? Math.round(chatTokensEst / turnsSinceCheckpoint) : null;
  const warnTarget = ctxBase.maxTokens > 0 ? Math.round(ctxBase.maxTokens * (warnPercent / 100)) : 0;
  const estTurnsToWarn =
    burnPerTurnTokens && warnTarget > 0
      ? Math.max(0, Math.floor((warnTarget - ctxBase.usedTokens) / burnPerTurnTokens))
      : null;

  const seriesOffset = Math.max(0, reqs.length - 60);
  const series: SessionSeriesPoint[] = reqs.slice(-60).map((r, idx) => ({
    idx: seriesOffset + idx + 1,
    timestampMs: r.timestampMs,
    usedTokens: r.contextUsedTokens ?? r.inputTokens + r.cacheReadTokens,
    inputTokens: r.inputTokens,
    cacheReadTokens: r.cacheReadTokens,
    outputTokens: r.outputTokens,
    cacheHitPercent: r.cacheHitPercent,
    tps: r.tps,
    ttftMs: r.ttftMs,
    costUsd: r.costUsd,
    error: !!r.error,
  }));

  const subagents: SubagentTelemetry[] = includeSubagents
    ? subRefs
        .map((ref) =>
          inspectSubagent(ref, {
            baseDir,
            source: agySource,
            enableSqlite: opts.enableSqlite,
            catalog,
            pricingMode,
            contextLimitOverride: ctxLimit,
          })
        )
        .filter((x): x is SubagentTelemetry => x !== null)
    : [];

  const reqTimes = reqs.map((r) => r.timestampMs).filter((x): x is number => Number.isFinite(x));
  const latestRequestAtMs = reqTimes.length ? Math.max(...reqTimes) : null;
  const sessionCostUsd = sumRequestCosts(reqs, catalog, { pricingMode });

  const roles: Partial<Record<'planner' | 'execution', RoleTelemetry>> = {};
  for (const role of ['planner', 'execution'] as const) {
    const rReqs = reqs.filter((r) => r.role === role);
    if (!rReqs.length) continue;
    const rPrompt = rReqs.reduce((s, r) => s + r.inputTokens + r.cacheReadTokens, 0);
    const rOut = rReqs.reduce((s, r) => s + r.outputTokens, 0);
    const rSpeed = rReqs.filter((r) => r.tps != null && r.outputTokens > 0);
    const rDur = rSpeed.reduce((s, r) => s + (r.tpsDurationMs || 0), 0);
    roles[role] = {
      requests: rReqs.length,
      tokens: rPrompt + rOut,
      tps:
        rDur > 0
          ? Number(((rSpeed.reduce((s, r) => s + r.outputTokens, 0) * 1000) / rDur).toFixed(1))
          : null,
      costUsd: sumRequestCosts(rReqs, catalog, { pricingMode }),
    };
  }

  let subagentSummary: SubagentSummary | null = null;
  if (subagents.length) {
    const subTotal = subagents.reduce((s, x) => s + x.totalTokens, 0);
    const subWithCost = subagents.filter((x) => x.costUsd != null);
    const subCost = subWithCost.length ? subWithCost.reduce((s, x) => s + (x.costUsd || 0), 0) : null;
    subagentSummary = {
      count: subagents.length,
      requests: subagents.reduce((s, x) => s + x.requests, 0),
      inputTokens: subagents.reduce((s, x) => s + x.inputTokens, 0),
      cacheReadTokens: subagents.reduce((s, x) => s + x.cacheReadTokens, 0),
      outputTokens: subagents.reduce((s, x) => s + x.outputTokens, 0),
      totalTokens: subTotal,
      costUsd: subCost,
      combinedTotalTokens: totalTokens + subTotal,
      combinedCostUsd: sessionCostUsd != null || subCost != null ? (sessionCostUsd || 0) + (subCost || 0) : null,
    };
  }

  const payload: Omit<SessionPayload, 'recent' | 'rev'> = {
    sessionKey: targetKey,
    rawId: parsedKey.rawId,
    source: agySource,
    title: recent.find((r) => r.sessionKey === targetKey)?.title || parsedKey.rawId.slice(0, 12),
    model: formatModelLabel(activeModel) || '—',
    sqliteEnriched: Boolean(parsedDb),
    contextWindow: {
      ...ctxBase,
      checkpointCount: parsedDb?.checkpointSteps.length || 0,
      latestInputTokens: latestIn,
      latestCacheReadTokens: latestCache,
      latestOutputTokens: latestOut,
      latestRequestAtMs,
      cacheTtlMs: 300_000,
      burnPerTurnTokens,
      estTurnsToWarn,
      warnPercent,
    },
    telemetry: {
      turnCount: turns.length,
      requestCount: reqs.length,
      toolCount: turns.reduce((s, t) => s + t.toolCalls.length, 0),
      errorCount:
        reqs.filter((r) => r.error).length + entries.filter((e) => e.type === 'ERROR_MESSAGE').length,
      inputTokens: totalIn,
      cacheReadTokens: totalCache,
      outputTokens: totalOut,
      thinkingTokens: reqs.reduce((s, r) => s + (r.thinkingTokens || 0), 0),
      totalTokens,
      cacheHitPercent: promptTotal > 0 ? Number(((totalCache / promptTotal) * 100).toFixed(1)) : null,
      tps:
        speedDurMs > 0
          ? Number(((speedReqs.reduce((s, r) => s + r.outputTokens, 0) * 1000) / speedDurMs).toFixed(1))
          : null,
      peakTps: tpsValues.length ? Math.max(...tpsValues) : null,
      avgTtftMs: ttftValues.length ? Math.round(ttftValues.reduce((s, x) => s + x, 0) / ttftValues.length) : null,
      modelTimeMs: modelTimeMs || null,
      toolTimeMs: mergedToolTimeMs || null,
      costUsd: sessionCostUsd,
      roles: Object.keys(roles).length ? roles : null,
      toolBreakdown: summarizeToolBreakdown(turns),
    },
    series,
    turns,
    subagents,
    subagentSummary,
  };

  const rev = ++revCounter;
  SESSION_CACHE.delete(cacheKey);
  SESSION_CACHE.set(cacheKey, { stamp, includeSubagents, recentSig, rev, payload });
  if (SESSION_CACHE.size > 16) {
    const oldest = SESSION_CACHE.keys().next().value;
    if (oldest) SESSION_CACHE.delete(oldest);
  }
  return { ...payload, recent, rev };
}

