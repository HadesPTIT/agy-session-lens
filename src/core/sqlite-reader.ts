import { existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import {
  decodePackedVarints,
  decodeProtoMessage,
  decodeTimestampMs,
  firstField,
  firstNumber,
  firstString,
  subMessage,
} from './proto';
import type { AgentSource, NormalizedRequestEvent } from './types';

interface SqliteStatement {
  all(): Array<Record<string, unknown>>;
}

interface SqliteDatabaseLike {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

type DatabaseSyncCtor = new (path: string, options?: { readOnly?: boolean }) => SqliteDatabaseLike;

let DatabaseSyncImpl: DatabaseSyncCtor | null = null;
try {
  const builtin = (process as unknown as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule?.(
    'node:sqlite'
  ) as { DatabaseSync?: DatabaseSyncCtor } | undefined;
  if (builtin?.DatabaseSync) {
    DatabaseSyncImpl = builtin.DatabaseSync;
  } else {
    const anchor = typeof __filename === 'string' ? __filename : process.cwd() + '/package.json';
    const req = createRequire(anchor);
    const mod = req('node:sqlite') as { DatabaseSync?: DatabaseSyncCtor };
    DatabaseSyncImpl = mod?.DatabaseSync ?? null;
  }
} catch {
  DatabaseSyncImpl = null;
}

export function isSqliteAvailable(): boolean {
  return DatabaseSyncImpl !== null;
}

export interface DecodedContextCategory {
  key: string;
  label: string;
  tokens: number;
  children: Array<{ label: string; tokens: number }>;
}

export interface DecodedGeneration {
  index: number;
  executionId: string;
  error: string;
  stepIndices: number[];
  modelName: string;
  modelEnum: number | null;
  executionModelEnum: number | null;
  role: '' | 'planner' | 'execution';
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  providerInputTokens: number | null;
  requestId: string;
  retries: number;
  retryErrors: string[];
  ttftMs: number | null;
  streamingMs: number | null;
  context: {
    usedTokens: number;
    maxTokens: number;
    categories: DecodedContextCategory[];
  } | null;
}

export interface StepTiming {
  createdMs: number | null;
  viewableMs: number | null;
  finishedMs: number | null;
  completedMs: number | null;
  startedMs: number | null;
}

export interface ParsedConvDb {
  generations: DecodedGeneration[];
  stepTimes: Map<number, StepTiming>;
  checkpointSteps: number[];
  stamp: string;
}

export function decodeGenerationBlob(blob: Uint8Array | Buffer): Omit<DecodedGeneration, 'index'> {
  const root = decodeProtoMessage(blob);
  const resp = subMessage(root, 1);
  const meta3 = subMessage(root, 3);
  const execMeta = subMessage(meta3, 60);
  const usage = subMessage(resp, 4);
  const ctxOuter = subMessage(resp, 9);
  const ctx = subMessage(ctxOuter, 10);
  const ctxCatContainer = subMessage(ctx, 3);

  const modelEnum = firstNumber(resp, 3, 0) || null;
  const executionModelEnum = firstNumber(execMeta, 1, 0) || null;
  const inputTokens = firstNumber(usage, 2, 0);
  const cacheReadTokens = firstNumber(usage, 5, 0);
  const outputTokens = firstNumber(usage, 3, 0);
  const thinkingTokens = firstNumber(usage, 9, 0);

  let requestId = '';
  for (const entry of resp.get(20) || []) {
    if (typeof entry === 'number') continue;
    const kv = decodeProtoMessage(entry);
    if (firstString(kv, 1) === 'request_id') {
      requestId = firstString(kv, 2);
      break;
    }
  }

  const retryErrors = (resp.get(17) || [])
    .filter((x): x is Buffer => typeof x !== 'number')
    .map((x) => firstString(decodeProtoMessage(x), 3))
    .filter(Boolean);

  const maxTokens = firstNumber(ctx, 4, 0);
  const context =
    maxTokens > 0
      ? {
          usedTokens: firstNumber(ctx, 1, 0),
          maxTokens,
          categories: (ctxCatContainer.get(1) || [])
            .filter((x): x is Buffer => typeof x !== 'number')
            .map((rawCat, idx) => {
              const cat = decodeProtoMessage(rawCat);
              const children = (cat.get(5) || [])
                .filter((c): c is Buffer => typeof c !== 'number')
                .map((rawChild) => {
                  const child = decodeProtoMessage(rawChild);
                  return {
                    label: firstString(child, 1),
                    tokens: firstNumber(child, 3, 0),
                  };
                })
                .filter((c) => c.label || c.tokens > 0);
              return {
                key: `cat-${idx}`,
                label: firstString(cat, 1) || `Group ${idx + 1}`,
                tokens: firstNumber(cat, 4, 0),
                children,
              };
            })
            .filter((c) => c.tokens > 0 || c.children.length > 0),
        }
      : null;

  return {
    executionId: firstString(root, 4),
    error: firstString(root, 5),
    stepIndices: decodePackedVarints(root.get(2) || []),
    modelName: firstString(resp, 21) || firstString(resp, 19),
    modelEnum,
    executionModelEnum,
    role: executionModelEnum ? (modelEnum === executionModelEnum ? 'execution' : 'planner') : '',
    inputTokens,
    cacheReadTokens,
    outputTokens,
    thinkingTokens,
    providerInputTokens: usage.has(2) || usage.has(5) ? inputTokens + cacheReadTokens : null,
    requestId,
    retries: firstNumber(resp, 14, 0),
    retryErrors,
    ttftMs: decodeTimestampMs(firstField(resp, 11)),
    streamingMs: decodeTimestampMs(firstField(resp, 12)),
    context,
  };
}

export function getSqliteFileStamp(dbPath: string): string {
  return [dbPath, `${dbPath}-wal`]
    .map((p) => {
      try {
        const s = statSync(p);
        return `${Math.trunc(s.mtimeMs)}:${s.size}`;
      } catch {
        return '0:0';
      }
    })
    .join('|');
}

export function computeSpeedMetrics(params: {
  outputTokens?: number;
  ttftMs?: number | null;
  streamingMs?: number | null;
  durationMs?: number | null;
}): {
  durationMs: number | null;
  tpsDurationMs: number | null;
  tps: number | null;
  tpsMode: 'stream' | 'whole';
} {
  const outputTokens = params.outputTokens || 0;
  const ttftMs = params.ttftMs ?? null;
  const streamingMs = params.streamingMs ?? null;
  const durationMs = params.durationMs ?? (ttftMs != null && streamingMs != null ? ttftMs + streamingMs : null);

  // Correct buffered tail-flush artifacts where streamingMs is tiny relative to whole duration
  const isBufferedFlush =
    streamingMs != null &&
    streamingMs < 150 &&
    outputTokens >= 30 &&
    durationMs != null &&
    durationMs > streamingMs * 3;
  const useStream = !isBufferedFlush && streamingMs != null && streamingMs >= 500 && outputTokens >= 20;
  const tpsDurationMs = useStream ? streamingMs : durationMs;
  const tps =
    tpsDurationMs != null && tpsDurationMs > 0 && outputTokens > 0
      ? Number(((outputTokens * 1000) / tpsDurationMs).toFixed(1))
      : null;

  return {
    durationMs,
    tpsDurationMs,
    tps,
    tpsMode: useStream ? 'stream' : 'whole',
  };
}

const DB_CACHE = new Map<string, { stamp: string; minimalSteps: boolean; value: ParsedConvDb }>();
const MAX_DB_CACHE = 32;

export function clearDbCache(): void {
  DB_CACHE.clear();
}

export function readConversationDb(
  dbPath: string,
  opts: { enabled?: boolean; force?: boolean; minimalSteps?: boolean } = {}
): ParsedConvDb | null {
  if (opts.enabled === false || !DatabaseSyncImpl || !dbPath || !existsSync(dbPath)) {
    return null;
  }
  const stamp = getSqliteFileStamp(dbPath);
  const minimalSteps = opts.minimalSteps === true;
  const cached = DB_CACHE.get(dbPath);
  if (!opts.force && cached && cached.stamp === stamp && (!cached.minimalSteps || minimalSteps)) {
    return cached.value;
  }

  let db: SqliteDatabaseLike | null = null;
  try {
    db = new DatabaseSyncImpl(dbPath, { readOnly: true });
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1000;');

    const generations: DecodedGeneration[] = [];
    const neededSteps = new Set<number>();

    try {
      const rows = db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx').all();
      for (const row of rows) {
        try {
          const data = row.data as Uint8Array;
          const decoded = decodeGenerationBlob(data);
          generations.push({ index: Number(row.idx), ...decoded });
          if (minimalSteps) {
            for (const stepIdx of decoded.stepIndices) {
              neededSteps.add(stepIdx);
            }
          }
        } catch {
          // Ignore malformed row
        }
      }
    } catch {
      // Table may not exist
    }

    const stepTimes = new Map<number, StepTiming>();
    const checkpointSteps: number[] = [];

    try {
      const cols = db
        .prepare('PRAGMA table_info(steps)')
        .all()
        .map((c) => String(c.name || ''));
      const hasStepType = cols.includes('step_type');
      const hasStatus = cols.includes('status');
      const sql = hasStepType
        ? `SELECT idx, step_type${hasStatus ? ', status' : ''}, metadata FROM steps ORDER BY idx`
        : 'SELECT idx, metadata FROM steps ORDER BY idx';

      for (const row of db.prepare(sql).all()) {
        const idx = Number(row.idx);
        if (hasStepType && Number(row.step_type) === 23 && (!hasStatus || Number(row.status) === 3)) {
          checkpointSteps.push(idx);
        }
        if (minimalSteps && !neededSteps.has(idx)) {
          continue;
        }
        try {
          const meta = decodeProtoMessage(row.metadata as Uint8Array);
          stepTimes.set(idx, {
            createdMs: decodeTimestampMs(firstField(meta, 1)),
            viewableMs: decodeTimestampMs(firstField(meta, 6)),
            finishedMs: decodeTimestampMs(firstField(meta, 7)),
            completedMs: decodeTimestampMs(firstField(meta, 8)),
            startedMs: decodeTimestampMs(firstField(meta, 32)),
          });
        } catch {
          // Ignore malformed step metadata
        }
      }
    } catch {
      // Table may not exist
    }

    const value: ParsedConvDb = { generations, stepTimes, checkpointSteps, stamp };
    DB_CACHE.delete(dbPath);
    DB_CACHE.set(dbPath, { stamp, minimalSteps, value });
    if (DB_CACHE.size > MAX_DB_CACHE) {
      const oldest = DB_CACHE.keys().next().value;
      if (oldest) DB_CACHE.delete(oldest);
    }
    return value;
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      // ignore
    }
  }
}

export function dbToNormalizedRequests(
  parsed: ParsedConvDb | null,
  sessionKey: string,
  conversationId: string,
  source: AgentSource
): NormalizedRequestEvent[] {
  if (!parsed) {
    return [];
  }
  const gens = parsed.generations.filter((g) => g.modelName || g.error || g.outputTokens > 0);
  const execEnum = gens.find((g) => g.executionModelEnum)?.executionModelEnum ?? null;
  const checkpoints = parsed.checkpointSteps;

  return gens.map((g) => {
    const stepCreated = g.stepIndices
      .map((s) => parsed.stepTimes.get(s)?.createdMs)
      .filter((ms): ms is number => Number.isFinite(ms));
    const timestampMs = stepCreated.length ? Math.min(...stepCreated) : null;
    const role: '' | 'planner' | 'execution' =
      g.role || (execEnum && g.modelEnum ? (g.modelEnum === execEnum ? 'execution' : 'planner') : '');
    const speed = computeSpeedMetrics({
      outputTokens: g.outputTokens,
      ttftMs: g.ttftMs,
      streamingMs: g.streamingMs,
    });
    const promptTotal = g.inputTokens + g.cacheReadTokens;
    const cacheHitPercent = promptTotal > 0 ? Number(((g.cacheReadTokens / promptTotal) * 100).toFixed(1)) : null;
    const firstStep = g.stepIndices.reduce<number | null>(
      (min, s) => (Number.isInteger(s) && (min == null || s < min) ? s : min),
      null
    );
    const hasCheckpointBefore =
      firstStep != null && checkpoints.some((cp) => cp <= firstStep && cp >= firstStep - 4);

    return {
      id: g.requestId || `${source}:${conversationId}:${g.executionId}:${g.index}:${timestampMs}:${g.modelName}`,
      sessionKey,
      conversationId,
      source,
      stepIndex: firstStep,
      timestampMs,
      model: g.modelName,
      role,
      inputTokens: g.inputTokens,
      cacheReadTokens: g.cacheReadTokens,
      outputTokens: g.outputTokens,
      thinkingTokens: g.thinkingTokens,
      contextUsedTokens: g.context?.usedTokens ?? null,
      hasCheckpointBefore,
      cacheHitPercent,
      ttftMs: g.ttftMs,
      streamingMs: g.streamingMs,
      durationMs: speed.durationMs,
      tpsDurationMs: speed.tpsDurationMs,
      tps: speed.tps,
      tpsMode: speed.tpsMode,
      retries: g.retries,
      retryErrors: g.retryErrors,
      error: g.error,
      status: g.error ? 'error' : g.outputTokens > 0 ? 'ok' : 'recorded',
    };
  });
}
