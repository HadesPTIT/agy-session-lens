import type { CustomRateEntry, ModelRate, PricingMode } from './types';

export const BUILTIN_RATES: readonly ModelRate[] = Object.freeze([
  { model: 'gemini-4-neon', label: 'Gemini 4 Neon', input: 3, cache: 0.15, output: 15 },
  {
    model: 'gemini-4-carbon',
    label: 'Gemini 4 Carbon',
    input: 2,
    cache: 0.1,
    output: 10,
    promoUntil: '2026-12-01',
    standard: { input: 4, cache: 0.2, output: 20 },
  },
  {
    model: 'gemini-4-argon',
    label: 'Gemini 4 Argon',
    input: 2,
    cache: 0.1,
    output: 10,
    promoUntil: '2026-12-01',
    standard: { input: 4, cache: 0.2, output: 20 },
  },
  { model: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', input: 1.5, cache: 0.075, output: 7.5 },
  { model: 'gemini-3-pro', label: 'Gemini 3 Pro', input: 2, cache: 0.2, output: 12 },
  { model: 'gemini-3-flash', label: 'Gemini 3 Flash', input: 0.5, cache: 0.05, output: 3 },
  { model: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', input: 1.25, cache: 0.125, output: 10 },
  { model: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', input: 0.3, cache: 0.03, output: 2.5 },
  { model: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash-Lite', input: 0.1, cache: 0.01, output: 0.4 },
  { model: 'gemini-2.0-flash', label: 'Gemini 2.0 Flash', input: 0.1, cache: 0.025, output: 0.4 },
  { model: 'claude-opus-5-5', label: 'Claude Opus 5.5', input: 4, cache: 0.2, output: 20 },
  { model: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', input: 2, cache: 0.1, output: 10 },
  { model: 'claude-opus-4-6', label: 'Claude Opus 4.6', input: 5, cache: 0.5, output: 25 },
  { model: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', input: 3, cache: 0.3, output: 15 },
  { model: 'claude-haiku-4-5', label: 'Claude Haiku 4.5', input: 1, cache: 0.1, output: 5 },
]);

export function normalizeModelKey(raw = ''): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    return '';
  }
  if (/^orchestrator\b/i.test(trimmed)) {
    const inner = trimmed.match(/\(([^)]+)\)/)?.[1];
    if (inner) {
      return normalizeModelKey(inner);
    }
  }
  return trimmed
    .toLowerCase()
    .replace(/^models\//, '')
    .replace(/\([^)]*\)/g, '')
    .replace(/\b(minimal|low|medium|high|xhigh|max|thinking|extra\s+high|preview|latest|exp)\b/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/(claude-(?:opus|sonnet|haiku)-\d+)\.(\d+)/g, '$1-$2')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

export function formatModelLabel(raw = ''): string {
  const trimmed = String(raw || '').trim().replace(/^models\//, '');
  if (!trimmed) {
    return '';
  }
  return trimmed
    .replace(/\s*\((?:Extra\s+High|XHigh|High|Medium|Low|Minimal|Thinking)\)\s*/gi, (m) => {
      const inner = m.replace(/[()\s]/g, '');
      return inner ? ` (${inner})` : '';
    })
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildRateCatalog(
  customRates: Record<string, CustomRateEntry> = {},
  discoveredModels: string[] = []
): ModelRate[] {
  const map = new Map<string, ModelRate>();
  for (const item of BUILTIN_RATES) {
    map.set(item.model, { ...item });
  }

  for (const [rawKey, entry] of Object.entries(customRates || {})) {
    const key = normalizeModelKey(rawKey);
    if (!key || !entry) {
      continue;
    }
    const input = Number(entry.input);
    const cache = Number(entry.cache);
    const output = Number(entry.output);
    if (![input, cache, output].every((n) => Number.isFinite(n) && n >= 0 && n <= 1000)) {
      continue;
    }
    const prev = map.get(key);
    map.set(key, {
      model: key,
      label: prev?.label || rawKey,
      input,
      cache,
      output,
      custom: true,
    });
  }

  for (const modelName of discoveredModels || []) {
    const key = normalizeModelKey(modelName);
    if (!key || key === 'orchestrator' || key === 'unknown') {
      continue;
    }
    const alreadyMatched = [...map.values()].some(
      (r) => key === r.model || key.startsWith(`${r.model}-`)
    );
    if (!alreadyMatched) {
      map.set(key, {
        model: key,
        label: formatModelLabel(modelName).replace(/\s*\([^)]*\)\s*/g, '').trim() || key,
        input: 0,
        cache: 0,
        output: 0,
        discovered: true,
      });
    }
  }

  return [...map.values()];
}

export function resolveActiveRate(
  rate: ModelRate | null | undefined,
  opts: { pricingMode?: PricingMode; date?: string } = {}
): { input: number; cache: number; output: number } | null {
  if (!rate) {
    return null;
  }
  if (rate.custom) {
    return { input: rate.input, cache: rate.cache, output: rate.output };
  }
  if (rate.promoUntil && rate.standard) {
    const day = opts.date || new Date().toISOString().slice(0, 10);
    if ((opts.pricingMode || 'standard') === 'standard' || day >= rate.promoUntil) {
      return rate.standard;
    }
  }
  return { input: rate.input, cache: rate.cache, output: rate.output };
}

export function matchModelRate(modelName: string, catalog: ModelRate[], role = ''): ModelRate | null {
  const raw = String(modelName || '');
  let key = normalizeModelKey(raw);
  if (/orchestrator/i.test(raw) && (!key || key === 'orchestrator')) {
    key = role === 'execution' ? 'gemini-4-hydrogen' : 'gemini-4-carbon';
  }
  if (!key) {
    return null;
  }

  let matched = catalog.find((r) => key === r.model) || null;
  if (!matched) {
    let bestLen = 0;
    for (const r of catalog) {
      if (key.startsWith(`${r.model}-`) && r.model.length > bestLen) {
        bestLen = r.model.length;
        matched = r;
      }
    }
  }
  if (
    matched &&
    matched.discovered &&
    matched.input === 0 &&
    matched.cache === 0 &&
    matched.output === 0 &&
    !matched.custom
  ) {
    return null;
  }
  return matched;
}

export interface CostInput {
  model?: string;
  modelName?: string;
  role?: string;
  inputTokens?: number;
  cacheReadTokens?: number;
  outputTokens?: number;
  timestampMs?: number | null;
}

export function estimateRequestCost(
  req: CostInput,
  catalog: ModelRate[],
  opts: { pricingMode?: PricingMode } = {}
): number | null {
  const rate = matchModelRate(req.model || req.modelName || '', catalog, req.role || '');
  if (!rate) {
    return null;
  }
  const date = Number.isFinite(req.timestampMs)
    ? new Date(req.timestampMs as number).toISOString().slice(0, 10)
    : undefined;
  const active = resolveActiveRate(rate, { pricingMode: opts.pricingMode || 'standard', date });
  if (!active) {
    return null;
  }
  const input = Math.max(0, Number(req.inputTokens) || 0);
  const cache = Math.max(0, Number(req.cacheReadTokens) || 0);
  const output = Math.max(0, Number(req.outputTokens) || 0);
  return (input * active.input + cache * active.cache + output * active.output) / 1_000_000;
}

export function sumRequestCosts(
  reqs: CostInput[],
  catalog: ModelRate[],
  opts: { pricingMode?: PricingMode } = {}
): number | null {
  let total = 0;
  let counted = 0;
  for (const r of reqs) {
    const c = estimateRequestCost(r, catalog, opts);
    if (c != null) {
      total += c;
      counted++;
    }
  }
  return counted > 0 ? total : null;
}

