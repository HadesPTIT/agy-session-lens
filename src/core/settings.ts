import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CustomRateEntry, LensSettings } from './types';

export const DEFAULT_SETTINGS: Readonly<LensSettings> = Object.freeze({
  language: 'vi',
  pricingMode: 'standard',
  contextWarnPercent: 80,
  contextLimitOverride: 1_000_000,
  dailyBudgetUsd: 0,
  weeklyBudgetUsd: 0,
  followLatest: true,
  customRates: {},
});

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sanitizeCustomRates(raw: unknown): Record<string, CustomRateEntry> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, CustomRateEntry> = Object.create(null);
  let count = 0;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= 100) {
      break;
    }
    const model = String(key || '').trim().toLowerCase().slice(0, 64);
    if (!model || FORBIDDEN_KEYS.has(model) || !/^[a-z0-9._-]+$/.test(model)) {
      continue;
    }
    if (!value || typeof value !== 'object') {
      continue;
    }
    const v = value as Record<string, unknown>;
    const input = Number(v.input);
    const cache = Number(v.cache);
    const output = Number(v.output);
    if ([input, cache, output].every((n) => Number.isFinite(n) && n >= 0 && n <= 1000)) {
      out[model] = { input, cache, output };
      count++;
    }
  }
  return { ...out };
}

function sanitizeBudget(val: unknown): number {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) {
    return 0;
  }
  return Math.min(10_000, Math.round(n * 100) / 100);
}

export function normalizeSettings(input: Partial<LensSettings> = {}): LensSettings {
  const warn = Number(input.contextWarnPercent);
  const limit = Number(input.contextLimitOverride);
  return {
    language: input.language === 'en' ? 'en' : 'vi',
    pricingMode: input.pricingMode === 'promo' ? 'promo' : 'standard',
    contextWarnPercent: [75, 80, 85, 90].includes(warn) ? warn : DEFAULT_SETTINGS.contextWarnPercent,
    contextLimitOverride: [0, 256_000, 512_000, 1_000_000, 2_000_000].includes(limit)
      ? limit
      : DEFAULT_SETTINGS.contextLimitOverride,
    dailyBudgetUsd: sanitizeBudget(input.dailyBudgetUsd),
    weeklyBudgetUsd: sanitizeBudget(input.weeklyBudgetUsd),
    followLatest: typeof input.followLatest === 'boolean' ? input.followLatest : DEFAULT_SETTINGS.followLatest,
    customRates: sanitizeCustomRates(input.customRates),
  };
}

export interface SettingsStore {
  get(): LensSettings;
  set(patch: Partial<LensSettings>): LensSettings;
  reset(): LensSettings;
  filePath: string;
}

export function createSettingsStore(storageDir: string): SettingsStore {
  const filePath = join(storageDir, 'settings.json');

  function get(): LensSettings {
    try {
      if (!existsSync(filePath)) {
        return normalizeSettings();
      }
      return normalizeSettings(JSON.parse(readFileSync(filePath, 'utf8')));
    } catch {
      return normalizeSettings();
    }
  }

  function writeAtomic(next: LensSettings): LensSettings {
    mkdirSync(storageDir, { recursive: true, mode: 0o700 });
    const tmp = join(storageDir, `.settings-${randomUUID()}.tmp`);
    try {
      writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
      renameSync(tmp, filePath);
    } finally {
      try {
        rmSync(tmp, { force: true });
      } catch {
        // ignore cleanup failure
      }
    }
    return next;
  }

  function set(patch: Partial<LensSettings>): LensSettings {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new Error('Invalid settings payload');
    }
    const merged: Partial<LensSettings> = { ...get() };
    if ('language' in patch) merged.language = patch.language;
    if ('pricingMode' in patch) merged.pricingMode = patch.pricingMode;
    if ('contextWarnPercent' in patch) merged.contextWarnPercent = patch.contextWarnPercent;
    if ('contextLimitOverride' in patch) merged.contextLimitOverride = patch.contextLimitOverride;
    if ('dailyBudgetUsd' in patch) merged.dailyBudgetUsd = patch.dailyBudgetUsd;
    if ('weeklyBudgetUsd' in patch) merged.weeklyBudgetUsd = patch.weeklyBudgetUsd;
    if ('followLatest' in patch) merged.followLatest = patch.followLatest;
    if ('customRates' in patch) merged.customRates = patch.customRates;
    return writeAtomic(normalizeSettings(merged));
  }

  function reset(): LensSettings {
    return writeAtomic(normalizeSettings());
  }

  return { get, set, reset, filePath };
}

