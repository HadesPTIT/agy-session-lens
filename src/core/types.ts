export type AgentSource = 'agy' | 'agy-cli' | 'gemini-cli';
export type Language = 'vi' | 'en';
export type PricingMode = 'standard' | 'promo';
export type UsageRange = '5h' | 'today' | '24h' | '7d' | '30d' | 'all';
export type SearchScope = 'all' | 'text' | 'code' | 'cmd';
export type ExportFormat = 'md' | 'jsonl' | 'fork';
export type ToolCategory = 'cmd' | 'read' | 'edit' | 'search' | 'subagent' | 'other';

export interface ModelRate {
  model: string;
  label: string;
  input: number;
  cache: number;
  output: number;
  promoUntil?: string;
  standard?: {
    input: number;
    cache: number;
    output: number;
  };
  custom?: boolean;
  discovered?: boolean;
}

export interface CustomRateEntry {
  input: number;
  cache: number;
  output: number;
}

export interface LensSettings {
  language: Language;
  pricingMode: PricingMode;
  contextWarnPercent: number;
  contextLimitOverride: number;
  dailyBudgetUsd: number;
  weeklyBudgetUsd: number;
  followLatest: boolean;
  customRates: Record<string, CustomRateEntry>;
}

export interface EngineOptions {
  geminiHome: string;
  storageDir: string;
  enableSqliteEnrichment: boolean;
  version: string;
}

export interface RecentSessionItem {
  sessionKey: string;
  rawId: string;
  source: AgentSource;
  title: string;
  updatedAtMs: number;
  filePath: string;
  dbPath?: string;
}

export interface ContextCategoryChild {
  label: string;
  tokens: number;
  percent: number;
}

export interface ContextCategory {
  key: string;
  label: string;
  tokens: number;
  percent: number;
  childCount: number;
  children: ContextCategoryChild[];
}

export interface ContextWindowSummary {
  usedTokens: number;
  maxTokens: number;
  nativeMaxTokens: number | null;
  usedPercent: number | null;
  categories: ContextCategory[];
  chatTokens: number;
  staticOverheadTokens: number;
  staticOverheadPercent: number;
  checkpointCount: number;
  latestInputTokens: number;
  latestCacheReadTokens: number;
  latestOutputTokens: number;
  latestRequestAtMs: number | null;
  cacheTtlMs: number;
  burnPerTurnTokens: number | null;
  estTurnsToWarn: number | null;
  warnPercent: number;
}

export interface ToolCallItem {
  id: string;
  toolName: string;
  category: ToolCategory;
  label: string;
  detail: string;
  durationMs: number | null;
  estOutputTokens: number;
  error: boolean;
}

export interface ToolBreakdownItem {
  category: ToolCategory;
  calls: number;
  errors: number;
  durationMs: number;
  estOutputTokens: number;
  sharePercent: number;
}

export interface TurnSummary {
  turnNumber: number;
  stepIndexStart: number;
  stepIndexEnd: number;
  promptTitle: string;
  model: string;
  startedAtMs: number | null;
  completedAtMs: number | null;
  durationMs: number | null;
  toolTimeMs: number;
  requestCount: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  totalTokens: number;
  cacheHitPercent: number | null;
  costUsd: number | null;
  toolCalls: ToolCallItem[];
  status: 'running' | 'complete' | 'error';
}

export interface RoleTelemetry {
  requests: number;
  tokens: number;
  tps: number | null;
  costUsd: number | null;
}

export interface SessionTelemetry {
  turnCount: number;
  requestCount: number;
  toolCount: number;
  errorCount: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  totalTokens: number;
  cacheHitPercent: number | null;
  tps: number | null;
  peakTps: number | null;
  avgTtftMs: number | null;
  modelTimeMs: number | null;
  toolTimeMs: number | null;
  costUsd: number | null;
  roles: Partial<Record<'planner' | 'execution', RoleTelemetry>> | null;
  toolBreakdown: ToolBreakdownItem[];
}

export interface SessionSeriesPoint {
  idx: number;
  timestampMs: number | null;
  usedTokens: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  cacheHitPercent: number | null;
  tps: number | null;
  ttftMs: number | null;
  costUsd: number | null;
  error: boolean;
}

export interface SubagentTelemetry {
  sessionKey: string;
  conversationId: string;
  role: string;
  model: string;
  requests: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheHitPercent: number | null;
  tps: number | null;
  avgTtftMs: number | null;
  latestRequestAtMs: number | null;
  contextUsed: number;
  contextMax: number;
  contextPercent: number | null;
  costUsd: number | null;
}

export interface SubagentSummary {
  count: number;
  requests: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  totalTokens: number;
  costUsd: number | null;
  combinedTotalTokens: number;
  combinedCostUsd: number | null;
}

export interface SessionPayload {
  unchanged?: boolean;
  empty?: boolean;
  rev: number;
  sessionKey: string;
  rawId: string;
  source: AgentSource | '';
  title: string;
  model: string;
  sqliteEnriched?: boolean;
  contextWindow?: ContextWindowSummary;
  telemetry?: SessionTelemetry;
  series?: SessionSeriesPoint[];
  turns?: TurnSummary[];
  subagents?: SubagentTelemetry[];
  subagentSummary?: SubagentSummary | null;
  recent: Array<Pick<RecentSessionItem, 'sessionKey' | 'rawId' | 'source' | 'title' | 'updatedAtMs'>>;
}

export interface NormalizedRequestEvent {
  id: string;
  sessionKey: string;
  conversationId: string;
  source: AgentSource;
  stepIndex: number | null;
  timestampMs: number | null;
  model: string;
  role: '' | 'planner' | 'execution';
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  contextUsedTokens: number | null;
  hasCheckpointBefore: boolean;
  cacheHitPercent: number | null;
  ttftMs: number | null;
  streamingMs: number | null;
  durationMs: number | null;
  tpsDurationMs: number | null;
  tps: number | null;
  tpsMode: 'stream' | 'whole';
  retries: number;
  retryErrors: string[];
  error: string;
  status: 'ok' | 'error' | 'recorded';
}

export interface UsageDayPoint {
  date: string;
  requests: number;
  tokens: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  costUsd: number;
  errors: number;
}

export interface UsageHeatmapPoint {
  date: string;
  requests: number;
  tokens: number;
  costUsd: number;
  errors: number;
}

export interface UsageModelRow {
  model: string;
  requests: number;
  tokens: number;
  sharePercent: number;
  costSharePercent: number;
  cacheHitPercent: number | null;
  avgTps: number | null;
  peakTps: number | null;
  costUsd: number | null;
}

export interface TopSessionRow {
  sessionKey: string;
  conversationId: string;
  source: AgentSource;
  title: string;
  model: string;
  requests: number;
  tokens: number;
  cacheHitPercent: number | null;
  costUsd: number | null;
  sharePercent: number;
  cacheDrops: number;
  latestAtMs: number | null;
}

export interface UsageRequestRow {
  id: string;
  sessionKey: string;
  conversationId: string;
  conversationTitle: string;
  source: AgentSource;
  timestampMs: number | null;
  model: string;
  role: string;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  cacheHitPercent: number | null;
  tps: number | null;
  ttftMs: number | null;
  costUsd: number | null;
  retries: number;
  retryErrors: string[];
  error: string;
  cacheDrop: boolean;
  cacheWasteUsd: number;
}

export interface UsagePayload {
  range: UsageRange;
  sourceFilter: AgentSource | '';
  modelFilter: string;
  convFilter: string;
  availableModels: string[];
  availableConversations: Array<{ sessionKey: string; title: string; source: AgentSource }>;
  totals: {
    requests: number;
    agyRequests: number;
    agyCliRequests: number;
    geminiCliRequests: number;
    inputTokens: number;
    cacheReadTokens: number;
    outputTokens: number;
    thinkingTokens: number;
    totalTokens: number;
    cacheHitPercent: number | null;
    costUsd: number | null;
    cacheWasteUsd: number;
    errors: number;
    retries: number;
    cacheDrops: number;
  };
  budget: {
    todayCostUsd: number;
    weekCostUsd: number;
    dailyBudgetUsd: number;
    weeklyBudgetUsd: number;
  };
  days: UsageDayPoint[];
  heatmap: UsageHeatmapPoint[];
  models: UsageModelRow[];
  topSessions: TopSessionRow[];
  recentRequests: UsageRequestRow[];
  updatedAtMs: number;
}

export interface SearchHit {
  sessionKey: string;
  conversationId: string;
  source: AgentSource;
  title: string;
  turnNumber: number;
  kind: 'prompt' | 'reply' | 'code' | 'cmd';
  snippet: string;
  matchStart: number;
  matchLength: number;
  copyText: string;
  timestampMs: number;
}

export interface SearchPayload {
  query: string;
  scope: SearchScope;
  results: SearchHit[];
  scanned: number;
  truncated: boolean;
}

export interface ExportResult {
  filename: string;
  mimeType: string;
  content: string;
  savedPath: string;
}

export interface BootstrapPayload {
  version: string;
  settings: LensSettings;
  catalog: ModelRate[];
  diagnostics: {
    geminiHome: string;
    sqliteAvailable: boolean;
    sqliteEnabled: boolean;
    detectedSources: AgentSource[];
  };
}

