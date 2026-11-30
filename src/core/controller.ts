import { exportSession } from './exporter';
import { detectAvailableSources, resolveGeminiHome } from './paths';
import { buildRateCatalog } from './pricing';
import { searchTranscripts } from './search';
import { clearSessionCache, getSessionTelemetry } from './session';
import { createSettingsStore } from './settings';
import { clearDbCache, isSqliteAvailable } from './sqlite-reader';
import type {
  AgentSource,
  BootstrapPayload,
  EngineOptions,
  ExportFormat,
  ExportResult,
  LensSettings,
  SearchPayload,
  SearchScope,
  SessionPayload,
  UsagePayload,
  UsageRange,
} from './types';
import { clearUsageCache, getDiscoveredModels, getUsageAnalytics } from './usage';

export interface LensController {
  getOptions(): EngineOptions;
  updateOptions(patch: Partial<EngineOptions>): void;
  bootstrap(): BootstrapPayload;
  getSession(params?: { sessionKey?: string; knownRev?: number; followLatest?: boolean }): SessionPayload;
  getUsage(params?: {
    range?: UsageRange;
    source?: AgentSource | '';
    model?: string;
    conv?: string;
    query?: string;
    force?: boolean;
  }): UsagePayload;
  search(params?: { query?: string; scope?: SearchScope }): SearchPayload;
  export(params: {
    sessionKey: string;
    format?: ExportFormat;
    untilTurn?: number | null;
    saveToDisk?: boolean;
    explicitTargetDir?: string;
  }): ExportResult;
  setSettings(patch: Partial<LensSettings>): { settings: LensSettings; catalog: BootstrapPayload['catalog'] };
  resetSettings(): { settings: LensSettings; catalog: BootstrapPayload['catalog'] };
  handleRpc(method: string, payload?: Record<string, unknown>): unknown;
}

function asObj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

export function createLensController(initial: Partial<EngineOptions> & { storageDir: string }): LensController {
  let opts: EngineOptions = {
    geminiHome: resolveGeminiHome(initial.geminiHome),
    storageDir: initial.storageDir,
    enableSqliteEnrichment: initial.enableSqliteEnrichment !== false,
    version: initial.version || '1.0.0',
  };

  const store = createSettingsStore(opts.storageDir);

  function catalogFor(settings: LensSettings) {
    return buildRateCatalog(settings.customRates, getDiscoveredModels());
  }

  function bootstrap(): BootstrapPayload {
    const settings = store.get();
    return {
      version: opts.version,
      settings,
      catalog: catalogFor(settings),
      diagnostics: {
        geminiHome: opts.geminiHome,
        sqliteAvailable: isSqliteAvailable(),
        sqliteEnabled: opts.enableSqliteEnrichment && isSqliteAvailable(),
        detectedSources: detectAvailableSources(opts.geminiHome),
      },
    };
  }

  function getSession(params: { sessionKey?: string; knownRev?: number; followLatest?: boolean } = {}): SessionPayload {
    const settings = store.get();
    const follow = params.followLatest ?? settings.followLatest;
    const requestedKey = follow && !params.sessionKey ? '' : String(params.sessionKey || '');
    return getSessionTelemetry(requestedKey, {
      geminiHome: opts.geminiHome,
      settings,
      enableSqlite: opts.enableSqliteEnrichment,
      knownRev: Number.isInteger(Number(params.knownRev)) ? Number(params.knownRev) : 0,
      includeSubagents: true,
    });
  }

  function getUsage(
    params: {
      range?: UsageRange;
      source?: AgentSource | '';
      model?: string;
      conv?: string;
      query?: string;
      force?: boolean;
    } = {}
  ): UsagePayload {
    const settings = store.get();
    const validRanges: UsageRange[] = ['5h', 'today', '24h', '7d', '30d', 'all'];
    const range: UsageRange = validRanges.includes(params.range as UsageRange) ? (params.range as UsageRange) : '7d';
    const validSources: Array<AgentSource | ''> = ['', 'agy', 'agy-cli', 'gemini-cli'];
    const sourceFilter: AgentSource | '' = validSources.includes(params.source as AgentSource | '')
      ? (params.source as AgentSource | '')
      : '';

    return getUsageAnalytics({
      geminiHome: opts.geminiHome,
      storageDir: opts.storageDir,
      enableSqlite: opts.enableSqliteEnrichment,
      settings,
      range,
      sourceFilter,
      modelFilter: typeof params.model === 'string' ? params.model.slice(0, 80) : '',
      convFilter: typeof params.conv === 'string' ? params.conv.slice(0, 200) : '',
      logQuery: typeof params.query === 'string' ? params.query.slice(0, 120) : '',
      force: params.force === true,
    });
  }

  function search(params: { query?: string; scope?: SearchScope } = {}): SearchPayload {
    return searchTranscripts(typeof params.query === 'string' ? params.query.slice(0, 200) : '', {
      geminiHome: opts.geminiHome,
      scope: params.scope,
      maxResults: 40,
    });
  }

  function exportFn(params: {
    sessionKey: string;
    format?: ExportFormat;
    untilTurn?: number | null;
    saveToDisk?: boolean;
    explicitTargetDir?: string;
  }): ExportResult {
    const settings = store.get();
    return exportSession(params.sessionKey, {
      geminiHome: opts.geminiHome,
      storageDir: opts.storageDir,
      settings,
      enableSqlite: opts.enableSqliteEnrichment,
      format: params.format,
      untilTurn: params.untilTurn ?? null,
      language: settings.language,
      saveToDisk: params.saveToDisk,
      explicitTargetDir: params.explicitTargetDir,
    });
  }

  function setSettings(patch: Partial<LensSettings>) {
    const settings = store.set(patch);
    clearSessionCache();
    return { settings, catalog: catalogFor(settings) };
  }

  function resetSettings() {
    const settings = store.reset();
    clearSessionCache();
    return { settings, catalog: catalogFor(settings) };
  }

  function updateOptions(patch: Partial<EngineOptions>) {
    const nextHome = patch.geminiHome !== undefined ? resolveGeminiHome(patch.geminiHome) : opts.geminiHome;
    const nextSqlite =
      patch.enableSqliteEnrichment !== undefined ? patch.enableSqliteEnrichment : opts.enableSqliteEnrichment;
    const changed = nextHome !== opts.geminiHome || nextSqlite !== opts.enableSqliteEnrichment;
    opts = { ...opts, ...patch, geminiHome: nextHome, enableSqliteEnrichment: nextSqlite };
    if (changed) {
      clearDbCache();
      clearSessionCache();
      clearUsageCache();
    }
  }

  function handleRpc(method: string, payload?: Record<string, unknown>): unknown {
    const p = asObj(payload);
    switch (method) {
      case 'bootstrap':
        return bootstrap();
      case 'session':
        return getSession({
          sessionKey: typeof p.sessionKey === 'string' ? p.sessionKey : '',
          knownRev: Number(p.knownRev) || 0,
          followLatest: typeof p.followLatest === 'boolean' ? p.followLatest : undefined,
        });
      case 'usage':
        return getUsage({
          range: p.range as UsageRange,
          source: p.source as AgentSource | '',
          model: typeof p.model === 'string' ? p.model : '',
          conv: typeof p.conv === 'string' ? p.conv : '',
          query: typeof p.query === 'string' ? p.query : '',
          force: p.force === true,
        });
      case 'search':
        return search({
          query: typeof p.query === 'string' ? p.query : '',
          scope: p.scope as SearchScope,
        });
      case 'export':
        return exportFn({
          sessionKey: typeof p.sessionKey === 'string' ? p.sessionKey : '',
          format: p.format as ExportFormat,
          untilTurn: p.untilTurn != null && p.untilTurn !== '' ? Number(p.untilTurn) : null,
          saveToDisk: p.saveToDisk !== false,
        });
      case 'settings/set':
        return setSettings(p as Partial<LensSettings>);
      case 'settings/reset':
        return resetSettings();
      default:
        throw new Error(`Unknown RPC method: ${method}`);
    }
  }

  return {
    getOptions: () => ({ ...opts }),
    updateOptions,
    bootstrap,
    getSession,
    getUsage,
    search,
    export: exportFn,
    setSettings,
    resetSettings,
    handleRpc,
  };
}

