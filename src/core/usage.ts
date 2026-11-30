import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  getAgySourceDirs,
  getFileStamp,
  listAgySessionsForDir,
  readTranscriptJsonl,
  transcriptToNormalizedRequests,
} from './antigravity';
import {
  geminiCliToNormalizedRequests,
  listGeminiCliSessions,
  parseGeminiCliSessionFile,
} from './gemini-cli';
import { getAgyTranscriptPath, isValidConvId, makeAgySessionKey } from './paths';
import {
  buildRateCatalog,
  estimateRequestCost,
  formatModelLabel,
  matchModelRate,
  normalizeModelKey,
  resolveActiveRate,
} from './pricing';
import { dbToNormalizedRequests, getSqliteFileStamp, readConversationDb } from './sqlite-reader';
import type {
  AgentSource,
  LensSettings,
  NormalizedRequestEvent,
  PricingMode,
  TopSessionRow,
  UsageDayPoint,
  UsageHeatmapPoint,
  UsageModelRow,
  UsagePayload,
  UsageRange,
  UsageRequestRow,
} from './types';

interface ArchiveEntry {
  stamp: string;
  events: NormalizedRequestEvent[];
}

const ARCHIVE_MAP = new Map<string, ArchiveEntry>();
const DISCOVERED_MODELS = new Set<string>();
let loadedStorageDir = '';
const QUERY_CACHE = new Map<string, { at: number; requests: NormalizedRequestEvent[] }>();
const QUERY_TTL_MS = 15_000;
const HEATMAP_DAYS = 371;

export function getDiscoveredModels(): string[] {
  return [...DISCOVERED_MODELS].sort();
}

export function clearUsageCache(): void {
  ARCHIVE_MAP.clear();
  QUERY_CACHE.clear();
  loadedStorageDir = '';
}

function rangeStartMs(range: UsageRange, now: number): number {
  const startOfDay = new Date(now);
  startOfDay.setHours(0, 0, 0, 0);
  switch (range) {
    case '5h':
      return now - 5 * 3600 * 1000;
    case 'today':
      return startOfDay.getTime();
    case '24h':
      return now - 24 * 3600 * 1000;
    case '7d':
      return now - 7 * 86400 * 1000;
    case '30d':
      return now - 30 * 86400 * 1000;
    default:
      return 0;
  }
}

function formatDateKey(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function latestMtimeMs(paths: string[]): number {
  let max = 0;
  for (const p of paths) {
    try {
      const st = statSync(p);
      if (st.mtimeMs > max) max = st.mtimeMs;
    } catch {
      // ignore
    }
  }
  return max;
}

function loadArchive(storageDir: string): void {
  if (!storageDir || loadedStorageDir === storageDir) return;
  loadedStorageDir = storageDir;
  ARCHIVE_MAP.clear();
  const filePath = join(storageDir, 'usage-archive-v1.json');
  try {
    if (!existsSync(filePath)) return;
    const data = JSON.parse(readFileSync(filePath, 'utf8'));
    if (data?.version === 1 && data.sources && typeof data.sources === 'object') {
      for (const [k, v] of Object.entries(data.sources as Record<string, ArchiveEntry>)) {
        if (v?.stamp && Array.isArray(v.events)) {
          ARCHIVE_MAP.set(k, v);
        }
      }
    }
  } catch {
    // ignore corrupted cache
  }
}

function saveArchive(storageDir: string): void {
  if (!storageDir) return;
  const filePath = join(storageDir, 'usage-archive-v1.json');
  const sources: Record<string, ArchiveEntry> = {};
  for (const [k, v] of ARCHIVE_MAP.entries()) {
    sources[k] = v;
  }
  const tmp = join(storageDir, `.usage-archive-${randomUUID()}.tmp`);
  try {
    mkdirSync(storageDir, { recursive: true, mode: 0o700 });
    writeFileSync(tmp, JSON.stringify({ version: 1, sources }), { encoding: 'utf8', mode: 0o600 });
    renameSync(tmp, filePath);
  } catch {
    // ignore write failure
  } finally {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // ignore
    }
  }
}

function scanAllRequests(opts: {
  geminiHome: string;
  storageDir: string;
  enableSqlite: boolean;
  sinceMs: number;
  force: boolean;
}): NormalizedRequestEvent[] {
  const now = Date.now();
  const cacheKey = `${opts.geminiHome}|${opts.enableSqlite}|${opts.sinceMs > 0 ? Math.floor(opts.sinceMs / 60_000) : 0}`;
  const cached = QUERY_CACHE.get(cacheKey);
  if (opts.force) {
    QUERY_CACHE.clear();
  } else if (cached && now - cached.at < QUERY_TTL_MS) {
    return cached.requests;
  }

  loadArchive(opts.storageDir);

  const activeKeys = new Set<string>();
  const dedup = new Map<string, NormalizedRequestEvent>();
  let dirty = false;
  const cutoffMtime = opts.sinceMs > 0 ? Math.max(0, opts.sinceMs - 86400 * 1000) : 0;

  const pushEvents = (events: NormalizedRequestEvent[]) => {
    for (const ev of events) {
      if (ev.model) DISCOVERED_MODELS.add(ev.model);
      if (!dedup.has(ev.id)) dedup.set(ev.id, ev);
    }
  };

  // 1. Antigravity Desktop & CLI (prefer SQLite when enabled & available, fallback to transcript.jsonl)
  for (const { dir, source } of getAgySourceDirs(opts.geminiHome)) {
    const seenConvIds = new Set<string>();
    const convDir = join(dir, 'conversations');

    if (opts.enableSqlite && existsSync(convDir)) {
      let dbFiles: string[] = [];
      try {
        dbFiles = readdirSync(convDir).filter((f) => f.endsWith('.db'));
      } catch {
        dbFiles = [];
      }
      for (const file of dbFiles) {
        const convId = file.slice(0, -3);
        if (!isValidConvId(convId)) continue;
        const dbPath = join(convDir, file);
        const archiveKey = `db:${dbPath}`;
        activeKeys.add(archiveKey);

        if (cutoffMtime > 0 && latestMtimeMs([dbPath, `${dbPath}-wal`]) < cutoffMtime) {
          const prev = ARCHIVE_MAP.get(archiveKey);
          if (prev) {
            seenConvIds.add(convId);
            pushEvents(prev.events);
          }
          continue;
        }

        const stamp = getSqliteFileStamp(dbPath);
        let entry = ARCHIVE_MAP.get(archiveKey);
        if (!entry || entry.stamp !== stamp) {
          const parsed = readConversationDb(dbPath, {
            enabled: true,
            force: opts.force,
            minimalSteps: true,
          });
          if (parsed) {
            entry = {
              stamp,
              events: dbToNormalizedRequests(parsed, makeAgySessionKey(source, convId), convId, source),
            };
            ARCHIVE_MAP.set(archiveKey, entry);
            dirty = true;
          }
        }
        if (entry && entry.events.length > 0) {
          seenConvIds.add(convId);
          pushEvents(entry.events);
        }
      }
    }

    // Fallback to pure transcript.jsonl for conversations without SQLite data
    const brainDir = join(dir, 'brain');
    if (existsSync(brainDir)) {
      let dirs: string[] = [];
      try {
        dirs = readdirSync(brainDir, { withFileTypes: true })
          .filter((d) => d.isDirectory() && isValidConvId(d.name))
          .map((d) => d.name);
      } catch {
        dirs = [];
      }
      for (const convId of dirs) {
        if (seenConvIds.has(convId)) continue;
        const trPath = getAgyTranscriptPath(dir, convId);
        if (!existsSync(trPath)) continue;
        const archiveKey = `tr:${trPath}`;
        activeKeys.add(archiveKey);

        if (cutoffMtime > 0 && latestMtimeMs([trPath]) < cutoffMtime) {
          const prev = ARCHIVE_MAP.get(archiveKey);
          if (prev) pushEvents(prev.events);
          continue;
        }

        const stamp = getFileStamp(trPath);
        let entry = ARCHIVE_MAP.get(archiveKey);
        if (!entry || entry.stamp !== stamp) {
          const entries = readTranscriptJsonl(trPath);
          entry = {
            stamp,
            events: transcriptToNormalizedRequests(entries, makeAgySessionKey(source, convId), convId, source),
          };
          ARCHIVE_MAP.set(archiveKey, entry);
          dirty = true;
        }
        pushEvents(entry.events);
      }
    }
  }

  // 2. Open-Source Gemini CLI (~/.gemini/tmp/*/chats/session-*.{json,jsonl})
  for (const item of listGeminiCliSessions(opts.geminiHome, 500)) {
    const archiveKey = `gcli:${item.filePath}`;
    activeKeys.add(archiveKey);

    if (cutoffMtime > 0 && item.updatedAtMs < cutoffMtime) {
      const prev = ARCHIVE_MAP.get(archiveKey);
      if (prev) pushEvents(prev.events);
      continue;
    }

    const stamp = getFileStamp(item.filePath);
    let entry = ARCHIVE_MAP.get(archiveKey);
    if (!entry || entry.stamp !== stamp) {
      const conv = parseGeminiCliSessionFile(item.filePath);
      entry = {
        stamp,
        events: conv ? geminiCliToNormalizedRequests(conv, item.sessionKey) : [],
      };
      ARCHIVE_MAP.set(archiveKey, entry);
      dirty = true;
    }
    pushEvents(entry.events);
  }

  for (const key of ARCHIVE_MAP.keys()) {
    if (!activeKeys.has(key)) {
      ARCHIVE_MAP.delete(key);
      dirty = true;
    }
  }

  if (dirty) {
    saveArchive(opts.storageDir);
  }

  const requests = [...dedup.values()].sort((a, b) => (b.timestampMs || 0) - (a.timestampMs || 0));
  QUERY_CACHE.set(cacheKey, { at: now, requests });
  if (QUERY_CACHE.size > 12) {
    const oldest = QUERY_CACHE.keys().next().value;
    if (oldest) QUERY_CACHE.delete(oldest);
  }
  return requests;
}

/**
 * Detects unexpected server-side prompt cache drops while excluding compactions,
 * TTL expirations (> 3 min), and small cold starts.
 */
export function detectCacheDrops(requestsDesc: NormalizedRequestEvent[]): Set<string> {
  const prevByStream = new Map<string, NormalizedRequestEvent>();
  const chronological = [...requestsDesc].reverse();
  const dropped = new Set<string>();

  for (const req of chronological) {
    if (!req.sessionKey || !Number.isFinite(req.timestampMs) || req.inputTokens + req.cacheReadTokens === 0) {
      continue;
    }
    const streamKey = `${req.sessionKey}\0${normalizeModelKey(req.model)}\0${req.role || ''}`;
    const prev = prevByStream.get(streamKey);
    const isCompaction = Boolean(
      req.hasCheckpointBefore ||
        (prev?.contextUsedTokens &&
          req.contextUsedTokens &&
          req.contextUsedTokens < prev.contextUsedTokens * 0.65)
    );
    if (
      prev &&
      !isCompaction &&
      (req.timestampMs as number) - (prev.timestampMs as number) <= 180_000 &&
      prev.cacheReadTokens >= 8000 &&
      (prev.cacheHitPercent ?? 0) >= 60 &&
      req.inputTokens >= 8000 &&
      (req.cacheHitPercent ?? 100) <= (prev.cacheHitPercent ?? 0) - 30
    ) {
      dropped.add(req.id);
    }
    prevByStream.set(streamKey, req);
  }
  return dropped;
}

export function getUsageAnalytics(opts: {
  geminiHome: string;
  storageDir: string;
  enableSqlite: boolean;
  settings: LensSettings;
  range?: UsageRange;
  sourceFilter?: AgentSource | '';
  modelFilter?: string;
  convFilter?: string;
  logQuery?: string;
  force?: boolean;
  now?: number;
}): UsagePayload {
  const now = opts.now ?? Date.now();
  const range: UsageRange = opts.range || '7d';
  const sourceFilter: AgentSource | '' = opts.sourceFilter || '';
  const modelFilter = opts.modelFilter || '';
  const convFilter = opts.convFilter || '';
  const logQuery = opts.logQuery || '';

  const startMs = rangeStartMs(range, now);
  const heatmapStart = now - HEATMAP_DAYS * 86400 * 1000;
  const scanSince = startMs === 0 ? 0 : Math.min(startMs, heatmapStart);

  const allReqs = scanAllRequests({
    geminiHome: opts.geminiHome,
    storageDir: opts.storageDir,
    enableSqlite: opts.enableSqlite,
    sinceMs: scanSince,
    force: opts.force === true,
  });

  const catalog = buildRateCatalog(opts.settings.customRates, getDiscoveredModels());
  const pricingMode: PricingMode = opts.settings.pricingMode === 'promo' ? 'promo' : 'standard';
  const normModelFilter = modelFilter ? normalizeModelKey(modelFilter) : '';

  const titleByKey = new Map<string, string>();
  for (const { dir, source } of getAgySourceDirs(opts.geminiHome)) {
    for (const s of listAgySessionsForDir(dir, source, 250)) {
      if (!titleByKey.has(s.sessionKey)) titleByKey.set(s.sessionKey, s.title);
    }
  }
  for (const s of listGeminiCliSessions(opts.geminiHome, 250)) {
    if (!titleByKey.has(s.sessionKey)) titleByKey.set(s.sessionKey, s.title);
  }

  const availableModels = [...new Set(allReqs.map((r) => formatModelLabel(r.model)).filter(Boolean))].sort();

  const filtered: Array<
    NormalizedRequestEvent & {
      shortModel: string;
      conversationTitle: string;
      costUsd: number | null;
      _cacheWasteUsd?: number;
    }
  > = [];
  const heatmapMap = new Map<string, UsageHeatmapPoint>();
  const convOptions = new Map<string, { sessionKey: string; title: string; source: AgentSource }>();

  const todayStart = rangeStartMs('today', now);
  const weekStart = rangeStartMs('7d', now);
  let todayCostUsd = 0;
  let weekCostUsd = 0;

  for (const req of allReqs) {
    const matchesSource = !sourceFilter || req.source === sourceFilter;
    const matchesModel = !normModelFilter || normalizeModelKey(req.model) === normModelFilter;
    const costUsd = estimateRequestCost(req, catalog, { pricingMode });
    const reqTotal = req.inputTokens + req.cacheReadTokens + req.outputTokens;

    if (costUsd != null && Number.isFinite(req.timestampMs)) {
      const ts = req.timestampMs as number;
      if (ts >= todayStart) todayCostUsd += costUsd;
      if (ts >= weekStart) weekCostUsd += costUsd;
    }

    if (matchesSource && matchesModel && Number.isFinite(req.timestampMs) && (req.timestampMs as number) >= heatmapStart) {
      const dayKey = formatDateKey(req.timestampMs as number);
      let cell = heatmapMap.get(dayKey);
      if (!cell) {
        cell = { date: dayKey, requests: 0, tokens: 0, costUsd: 0, errors: 0 };
        heatmapMap.set(dayKey, cell);
      }
      cell.requests++;
      cell.tokens += reqTotal;
      if (costUsd != null) cell.costUsd += costUsd;
      if (req.error) cell.errors++;
    }

    if (startMs > 0 && (!Number.isFinite(req.timestampMs) || (req.timestampMs as number) < startMs)) {
      continue;
    }
    if (!matchesSource || !matchesModel) continue;

    const shortModel = formatModelLabel(req.model) || 'Unknown';
    const convTitle = titleByKey.get(req.sessionKey) || req.conversationId.slice(0, 8);
    if (req.sessionKey && !convOptions.has(req.sessionKey)) {
      convOptions.set(req.sessionKey, {
        sessionKey: req.sessionKey,
        title: convTitle,
        source: req.source,
      });
    }
    filtered.push({
      ...req,
      shortModel,
      conversationTitle: convTitle,
      costUsd,
    });
  }

  const droppedSet = detectCacheDrops(filtered);

  let inputTokens = 0;
  let cacheReadTokens = 0;
  let outputTokens = 0;
  let thinkingTokens = 0;
  let totalCostUsd = 0;
  let cacheWasteUsd = 0;
  let costCount = 0;
  let errors = 0;
  let retries = 0;
  let agyRequests = 0;
  let agyCliRequests = 0;
  let geminiCliRequests = 0;

  const daysMap = new Map<string, UsageDayPoint>();
  const modelsMap = new Map<
    string,
    {
      model: string;
      requests: number;
      inputTokens: number;
      cacheReadTokens: number;
      outputTokens: number;
      tokens: number;
      costUsd: number;
      hasCost: boolean;
      tpsOut: number;
      tpsDur: number;
      peakTps: number;
    }
  >();
  const sessionsMap = new Map<
    string,
    {
      sessionKey: string;
      conversationId: string;
      source: AgentSource;
      title: string;
      model: string;
      requests: number;
      inputTokens: number;
      cacheReadTokens: number;
      outputTokens: number;
      tokens: number;
      costUsd: number;
      hasCost: boolean;
      cacheDrops: number;
      latestAtMs: number;
    }
  >();

  for (const req of filtered) {
    const reqTotal = req.inputTokens + req.cacheReadTokens + req.outputTokens;
    inputTokens += req.inputTokens;
    cacheReadTokens += req.cacheReadTokens;
    outputTokens += req.outputTokens;
    thinkingTokens += req.thinkingTokens || 0;
    if (req.costUsd != null) {
      totalCostUsd += req.costUsd;
      costCount++;
    }
    if (req.error) errors++;
    retries += req.retries || 0;
    if (req.source === 'agy') agyRequests++;
    else if (req.source === 'agy-cli') agyCliRequests++;
    else geminiCliRequests++;

    let waste = 0;
    if (droppedSet.has(req.id) && req.inputTokens > 0) {
      const matched = matchModelRate(req.model, catalog, req.role);
      const dayStr = Number.isFinite(req.timestampMs)
        ? new Date(req.timestampMs as number).toISOString().slice(0, 10)
        : undefined;
      const rate = resolveActiveRate(matched, { pricingMode, date: dayStr });
      if (rate && rate.input > rate.cache) {
        waste = (req.inputTokens * (rate.input - rate.cache)) / 1_000_000;
        cacheWasteUsd += waste;
      }
    }
    req._cacheWasteUsd = waste;

    if (req.sessionKey) {
      let sRow = sessionsMap.get(req.sessionKey);
      if (!sRow) {
        sRow = {
          sessionKey: req.sessionKey,
          conversationId: req.conversationId,
          source: req.source,
          title: req.conversationTitle,
          model: req.shortModel,
          requests: 0,
          inputTokens: 0,
          cacheReadTokens: 0,
          outputTokens: 0,
          tokens: 0,
          costUsd: 0,
          hasCost: false,
          cacheDrops: 0,
          latestAtMs: req.timestampMs || 0,
        };
        sessionsMap.set(req.sessionKey, sRow);
      }
      sRow.requests++;
      sRow.inputTokens += req.inputTokens;
      sRow.cacheReadTokens += req.cacheReadTokens;
      sRow.outputTokens += req.outputTokens;
      sRow.tokens += reqTotal;
      if (req.costUsd != null) {
        sRow.costUsd += req.costUsd;
        sRow.hasCost = true;
      }
      if (droppedSet.has(req.id)) sRow.cacheDrops++;
      if ((req.timestampMs || 0) > sRow.latestAtMs) {
        sRow.latestAtMs = req.timestampMs || 0;
        sRow.model = req.shortModel;
      }
    }

    if (Number.isFinite(req.timestampMs)) {
      const dKey = formatDateKey(req.timestampMs as number);
      let dRow = daysMap.get(dKey);
      if (!dRow) {
        dRow = {
          date: dKey,
          requests: 0,
          tokens: 0,
          inputTokens: 0,
          cacheReadTokens: 0,
          outputTokens: 0,
          costUsd: 0,
          errors: 0,
        };
        daysMap.set(dKey, dRow);
      }
      dRow.requests++;
      dRow.tokens += reqTotal;
      dRow.inputTokens += req.inputTokens;
      dRow.cacheReadTokens += req.cacheReadTokens;
      dRow.outputTokens += req.outputTokens;
      if (req.costUsd != null) dRow.costUsd += req.costUsd;
      if (req.error) dRow.errors++;
    }

    let mRow = modelsMap.get(req.shortModel);
    if (!mRow) {
      mRow = {
        model: req.shortModel,
        requests: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        tokens: 0,
        costUsd: 0,
        hasCost: false,
        tpsOut: 0,
        tpsDur: 0,
        peakTps: 0,
      };
      modelsMap.set(req.shortModel, mRow);
    }
    mRow.requests++;
    mRow.inputTokens += req.inputTokens;
    mRow.cacheReadTokens += req.cacheReadTokens;
    mRow.outputTokens += req.outputTokens;
    mRow.tokens += reqTotal;
    if (req.costUsd != null) {
      mRow.costUsd += req.costUsd;
      mRow.hasCost = true;
    }
    if (req.tps != null && req.outputTokens > 0 && (req.tpsDurationMs || 0) > 0) {
      mRow.tpsOut += req.outputTokens;
      mRow.tpsDur += req.tpsDurationMs || 0;
      if (req.tps > mRow.peakTps) mRow.peakTps = req.tps;
    }
  }

  const totalTokens = inputTokens + cacheReadTokens + outputTokens;
  const totalPrompt = inputTokens + cacheReadTokens;

  const models: UsageModelRow[] = [...modelsMap.values()]
    .map((m) => {
      const p = m.inputTokens + m.cacheReadTokens;
      return {
        model: m.model,
        requests: m.requests,
        tokens: m.tokens,
        sharePercent: totalTokens > 0 ? Number(((m.tokens / totalTokens) * 100).toFixed(1)) : 0,
        costSharePercent: totalCostUsd > 0 && m.hasCost ? Number(((m.costUsd / totalCostUsd) * 100).toFixed(1)) : 0,
        cacheHitPercent: p > 0 ? Number(((m.cacheReadTokens / p) * 100).toFixed(1)) : null,
        avgTps: m.tpsDur > 0 ? Number(((m.tpsOut * 1000) / m.tpsDur).toFixed(1)) : null,
        peakTps: m.peakTps > 0 ? m.peakTps : null,
        costUsd: m.hasCost ? m.costUsd : null,
      };
    })
    .sort((a, b) => b.tokens - a.tokens);

  const days = [...daysMap.values()].sort((a, b) => a.date.localeCompare(b.date));
  const heatmap = [...heatmapMap.values()].sort((a, b) => a.date.localeCompare(b.date));

  const topSessions: TopSessionRow[] = [...sessionsMap.values()]
    .map((s) => {
      const p = s.inputTokens + s.cacheReadTokens;
      return {
        sessionKey: s.sessionKey,
        conversationId: s.conversationId,
        source: s.source,
        title: s.title,
        model: s.model,
        requests: s.requests,
        tokens: s.tokens,
        cacheHitPercent: p > 0 ? Number(((s.cacheReadTokens / p) * 100).toFixed(1)) : null,
        costUsd: s.hasCost ? s.costUsd : null,
        sharePercent:
          totalCostUsd > 0 && s.hasCost
            ? Number(((s.costUsd / totalCostUsd) * 100).toFixed(1))
            : totalTokens > 0
              ? Number(((s.tokens / totalTokens) * 100).toFixed(1))
              : 0,
        cacheDrops: s.cacheDrops,
        latestAtMs: s.latestAtMs || null,
      };
    })
    .sort((a, b) => (b.costUsd ?? -1) - (a.costUsd ?? -1) || b.tokens - a.tokens)
    .slice(0, 8);

  const qLower = logQuery.trim().toLowerCase();
  const logFiltered = filtered.filter((r) => {
    if (convFilter && r.sessionKey !== convFilter) return false;
    if (!qLower) return true;
    return `${r.shortModel} ${r.conversationTitle} ${r.error} ${r.retryErrors.join(' ')}`
      .toLowerCase()
      .includes(qLower);
  });

  const pickedReqs: typeof logFiltered = [];
  let normalCount = 0;
  for (const r of logFiltered) {
    if (r.error || r.retryErrors.length || droppedSet.has(r.id)) {
      pickedReqs.push(r);
    } else if (normalCount < 120) {
      normalCount++;
      pickedReqs.push(r);
    }
  }

  const recentRequests: UsageRequestRow[] = pickedReqs.map((r) => ({
    id: r.id,
    sessionKey: r.sessionKey,
    conversationId: r.conversationId,
    conversationTitle: r.conversationTitle,
    source: r.source,
    timestampMs: r.timestampMs,
    model: r.shortModel,
    role: r.role,
    inputTokens: r.inputTokens,
    cacheReadTokens: r.cacheReadTokens,
    outputTokens: r.outputTokens,
    cacheHitPercent: r.cacheHitPercent,
    tps: r.tps,
    ttftMs: r.ttftMs,
    costUsd: r.costUsd,
    retries: r.retries,
    retryErrors: r.retryErrors,
    error: r.error,
    cacheDrop: droppedSet.has(r.id),
    cacheWasteUsd: (r._cacheWasteUsd || 0) > 0 ? r._cacheWasteUsd || 0 : 0,
  }));

  return {
    range,
    sourceFilter,
    modelFilter,
    convFilter,
    availableModels,
    availableConversations: [...convOptions.values()].slice(0, 40),
    totals: {
      requests: filtered.length,
      agyRequests,
      agyCliRequests,
      geminiCliRequests,
      inputTokens,
      cacheReadTokens,
      outputTokens,
      thinkingTokens,
      totalTokens,
      cacheHitPercent: totalPrompt > 0 ? Number(((cacheReadTokens / totalPrompt) * 100).toFixed(1)) : null,
      costUsd: costCount > 0 ? totalCostUsd : null,
      cacheWasteUsd: cacheWasteUsd > 0 ? cacheWasteUsd : 0,
      errors,
      retries,
      cacheDrops: droppedSet.size,
    },
    budget: {
      todayCostUsd,
      weekCostUsd,
      dailyBudgetUsd: Number(opts.settings.dailyBudgetUsd) || 0,
      weeklyBudgetUsd: Number(opts.settings.weeklyBudgetUsd) || 0,
    },
    days,
    heatmap,
    models,
    topSessions,
    recentRequests,
    updatedAtMs: now,
  };
}

