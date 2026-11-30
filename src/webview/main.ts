import type {
  AgentSource,
  BootstrapPayload,
  ExportFormat,
  LensSettings,
  ModelRate,
  SearchPayload,
  SearchScope,
  SessionPayload,
  UsagePayload,
  UsageRange,
  UsageRequestRow,
} from '../core/types';
import { copyBrowserClipboard, hostAction, isPreviewMode, isVsCodeHost, onHostEvent, rpc } from './bridge';
import {
  escHtml,
  fmtCost,
  fmtDuration,
  fmtTokens,
  modelShade,
  renderContextArcGauge,
  renderDailyBarChart,
  renderHeatmapChart,
  renderMiniSparkline,
  renderModelDonuts,
  renderModelStackBar,
  renderSessionContextChart,
  renderSessionSpeedChart,
  renderSessionTurnsChart,
} from './charts';
import { DICT, type I18nDict } from './i18n';
import { iconSvg } from './icons';

type TabId = 'usage' | 'session' | 'search' | 'config';
const TAB_ORDER: TabId[] = ['usage', 'session', 'search', 'config'];

const state = {
  tab: 'usage' as TabId,
  settings: {
    language: 'vi',
    pricingMode: 'standard',
    contextWarnPercent: 80,
    contextLimitOverride: 1_000_000,
    dailyBudgetUsd: 0,
    weeklyBudgetUsd: 0,
    followLatest: true,
    customRates: {},
  } as LensSettings,
  catalog: [] as ModelRate[],
  diagnostics: null as BootstrapPayload['diagnostics'] | null,
  selectedSessionKey: '',
  userPinnedSession: false,
  parentSessionKey: '',
  session: null as SessionPayload | null,
  sessionRev: 0,
  sessionLoading: true,
  sessionChart: 'context' as 'context' | 'turns' | 'speed',
  pickerOpen: false,
  pendingRender: false,
  ctxExpanded: true,
  openCats: new Set<string>(),
  openTurns: new Set<number>(),
  usage: null as UsagePayload | null,
  usageLoading: true,
  usageRange: '7d' as UsageRange,
  usageSource: '' as AgentSource | '',
  usageModel: '',
  usageConv: '',
  logQuery: '',
  usageMetric: 'tokens' as 'tokens' | 'cost' | 'requests' | 'cache',
  logFilter: 'all' as 'all' | 'err' | 'drop',
  searchQuery: '',
  searchScope: 'all' as SearchScope,
  searchData: null as SearchPayload | null,
  searchLoading: false,
  exportTurn: '',
  exportNotice: null as { text: string; detail: string; showPreview: boolean } | null,
  error: '',
  statusBadge: '',
};

let seqSession = 0;
let seqUsage = 0;
let seqSearch = 0;
let renderedLogRows: UsageRequestRow[] = [];
let lastExportBody = '';
let statusTimer: ReturnType<typeof setTimeout> | null = null;
let usageLogDebounce: ReturnType<typeof setTimeout> | null = null;
let searchDebounce: ReturnType<typeof setTimeout> | null = null;

const contentEl = document.getElementById('content')!;
const refreshBtn = document.getElementById('btn-refresh') as HTMLButtonElement;
const themeBtn = document.getElementById('btn-theme') as HTMLButtonElement;
const settingsBtn = document.getElementById('btn-settings') as HTMLButtonElement | null;
const tooltipEl = document.getElementById('chart-tooltip')!;

function t(): I18nDict {
  return DICT[state.settings.language === 'en' ? 'en' : 'vi'];
}

function sourceBadge(src: AgentSource | ''): string {
  if (src === 'gemini-cli') return '<span class="badge src-chip">G-CLI</span>';
  if (src === 'agy-cli') return '<span class="badge src-chip">AGY-CLI</span>';
  if (src === 'agy') return '<span class="badge src-chip">AGY</span>';
  return '';
}

function selectSession(sessionKey: string, opts: { parentKey?: string; pin?: boolean } = {}): void {
  state.selectedSessionKey = sessionKey;
  state.parentSessionKey = opts.parentKey || '';
  state.userPinnedSession = opts.pin !== false && Boolean(sessionKey);
  state.sessionRev = 0;
  state.openTurns.clear();
  state.exportTurn = '';
  state.exportNotice = null;
  lastExportBody = '';
}

function fmtAgo(ms: number | null | undefined): string {
  if (!Number.isFinite(ms)) return '—';
  const sec = Math.max(0, Math.floor((Date.now() - (ms as number)) / 1000));
  if (sec < 60) return state.settings.language === 'en' ? 'now' : 'vừa xong';
  if (sec < 3600) return `${Math.floor(sec / 60)}m`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h`;
  return `${Math.floor(sec / 86400)}d`;
}

function fmtClock(ms: number | null | undefined): string {
  if (!Number.isFinite(ms)) return '—';
  const d = new Date(ms as number);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function computeTtl(latestMs: number | null | undefined, ttlMs = 300_000): { warm: boolean; label: string } | null {
  if (!Number.isFinite(latestMs)) return null;
  const elapsed = Math.max(0, Date.now() - (latestMs as number));
  const rem = ttlMs - elapsed;
  if (rem <= 0) return { warm: false, label: t().cacheExpired };
  const sec = Math.ceil(rem / 1000);
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return { warm: true, label: `${t().cacheWarm} ${m}:${String(s).padStart(2, '0')}` };
}

async function copyText(text: string): Promise<boolean> {
  if (!text) return false;
  if (isVsCodeHost) {
    try {
      const res = await hostAction<{ copied?: boolean }>('copy-text', { text });
      return Boolean(res?.copied);
    } catch {
      return copyBrowserClipboard(text);
    }
  }
  return copyBrowserClipboard(text);
}

function syncTabIndicator(): void {
  const nav = document.querySelector<HTMLElement>('.tabs');
  if (!nav) return;
  const idx = Math.max(0, TAB_ORDER.indexOf(state.tab));
  nav.style.setProperty('--tab-idx', String(idx));
}

function renderChrome(): void {
  const dict = t();
  const isEn = state.settings.language === 'en';
  document.documentElement.lang = state.settings.language;
  const brandIcon = document.getElementById('brand-icon');
  if (brandIcon) brandIcon.innerHTML = iconSvg('lens', 14);

  const refreshLabel = isEn ? 'Refresh telemetry' : 'Làm mới dữ liệu';
  refreshBtn.innerHTML = iconSvg('refresh', 14);
  refreshBtn.title = refreshLabel;
  refreshBtn.setAttribute('aria-label', refreshLabel);

  if (settingsBtn) {
    const setLabel = isEn ? 'Open extension settings' : 'Mở cài đặt Extension';
    settingsBtn.hidden = !isVsCodeHost;
    settingsBtn.innerHTML = iconSvg('settings', 14);
    settingsBtn.title = setLabel;
    settingsBtn.setAttribute('aria-label', setLabel);
  }

  if (isPreviewMode) {
    themeBtn.hidden = false;
    const isDark = document.documentElement.dataset.theme === 'dark';
    const themeLabel = isDark ? 'Switch to light theme' : 'Switch to dark theme';
    themeBtn.innerHTML = iconSvg(isDark ? 'sun' : 'moon', 14);
    themeBtn.title = themeLabel;
    themeBtn.setAttribute('aria-label', themeLabel);
  }

  const tabIcons: Record<TabId, string> = {
    session: 'activity',
    usage: 'barChart',
    search: 'search',
    config: 'sliders',
  };
  document.querySelectorAll<HTMLButtonElement>('.tab').forEach((btn) => {
    const id = btn.dataset.tab as TabId;
    const active = id === state.tab;
    btn.setAttribute('aria-selected', String(active));
    btn.tabIndex = active ? 0 : -1;
    btn.innerHTML = `${iconSvg(tabIcons[id], 13)}<span>${dict.tabs[id]}</span>`;
  });
  requestAnimationFrame(syncTabIndicator);
}

function renderSkeleton(): string {
  return `
    <div class="skeleton" style="height:28px;width:100%"></div>
    <div class="skeleton" style="height:76px;width:100%"></div>
    <div class="skeleton" style="height:100px;width:100%"></div>
    <div class="skeleton" style="height:140px;width:100%"></div>
  `;
}

function toolIcon(cat: string): string {
  const map: Record<string, string> = {
    cmd: 'terminal',
    read: 'fileText',
    edit: 'edit',
    search: 'search',
    subagent: 'gitBranch',
  };
  return map[cat] || 'box';
}

function renderSessionTab(): string {
  const dict = t();
  if (state.sessionLoading && !state.session) return renderSkeleton();
  const s = state.session;
  if (!s || s.empty || !s.contextWindow || !s.telemetry) {
    const cta = isVsCodeHost
      ? `<button type="button" class="btn btn-primary btn-sm" id="btn-open-settings-cta">${iconSvg('settings', 12)}<span>${state.settings.language === 'en' ? 'Configure Folder' : 'Cấu hình thư mục'}</span></button>`
      : '';
    return `<div class="panel empty-state">${iconSvg('activity', 22)}<div class="empty-state-title">${escHtml(dict.noSession)}</div><div class="section-meta">${escHtml(dict.noSessionHint)}</div>${cta}</div>`;
  }

  const ctx = s.contextWindow;
  const tel = s.telemetry;
  const pct = ctx.usedPercent;
  const warnPct = state.settings.contextWarnPercent || 80;
  const ctxTone = pct == null ? 'tone-ok' : pct >= 90 ? 'tone-danger' : pct >= warnPct ? 'tone-warn' : 'tone-ok';
  const cacheTone =
    tel.cacheHitPercent == null ? '' : tel.cacheHitPercent >= 70 ? 'tone-ok' : tel.cacheHitPercent < 35 ? 'tone-warn' : '';

  const recent = s.recent || [];
  const activeItem = recent.find((r) => r.sessionKey === s.sessionKey) || recent[0];
  const triggerText = activeItem
    ? `${activeItem.title} (${fmtAgo(activeItem.updatedAtMs)})`
    : s.title || s.rawId.slice(0, 12);

  const pickerMenu = state.pickerOpen
    ? `<div class="combo-menu" id="session-picker-menu" role="listbox" aria-label="Session">${recent
        .map((r) => {
          const sel = r.sessionKey === s.sessionKey;
          return `<button type="button" class="combo-item" role="option" data-pick-session="${escHtml(r.sessionKey)}" aria-selected="${sel}">
            <span class="combo-item-check">${sel ? iconSvg('check', 12) : ''}</span>
            <span class="combo-item-title" title="${escHtml(r.title)}">${escHtml(r.title)}</span>
            ${sourceBadge(r.source)}
            <span class="combo-item-time">${fmtAgo(r.updatedAtMs)}</span>
          </button>`;
        })
        .join('')}</div>`
    : '';

  const catHtml = (ctx.categories || [])
    .map((cat) => {
      const hasKids = Array.isArray(cat.children) && cat.children.length > 0;
      const open = hasKids && state.openCats.has(cat.key);
      const kidsHtml = open
        ? `<div class="cat-children">${cat.children
            .map(
              (ch) => `<div class="cat-child-row">
              <span class="cat-child-name" title="${escHtml(ch.label)}">${escHtml(ch.label)}</span>
              <div class="cat-bar"><div class="cat-bar-fill cat-bar-sub" style="width:${Math.min(100, ch.percent)}%"></div></div>
              <span class="cat-val">${fmtTokens(ch.tokens)} · ${ch.percent}%</span>
            </div>`
            )
            .join('')}</div>`
        : '';

      if (hasKids) {
        return `<div class="cat-group" data-open="${open}">
          <button type="button" class="cat-row cat-row-btn" data-cat-key="${escHtml(cat.key)}" aria-expanded="${open}">
            <span class="cat-name" title="${escHtml(cat.label)}">${iconSvg(open ? 'chevronDown' : 'chevronRight', 11)}<span>${escHtml(cat.label)}</span>${cat.childCount > 1 ? `<span class="cat-cnt">(${cat.childCount})</span>` : ''}</span>
            <div class="cat-bar"><div class="cat-bar-fill" style="width:${Math.min(100, cat.percent)}%"></div></div>
            <span class="cat-val">${fmtTokens(cat.tokens)} · ${cat.percent}%</span>
          </button>
          ${kidsHtml}
        </div>`;
      }
      return `<div class="cat-row">
        <span class="cat-name" title="${escHtml(cat.label)}">${escHtml(cat.label)}</span>
        <div class="cat-bar"><div class="cat-bar-fill" style="width:${Math.min(100, cat.percent)}%"></div></div>
        <span class="cat-val">${fmtTokens(cat.tokens)} · ${cat.percent}%</span>
      </div>`;
    })
    .join('');

  const ttl = computeTtl(ctx.latestRequestAtMs, ctx.cacheTtlMs || 300_000);
  const ttlHtml = ttl
    ? `<span id="ttl-pill" class="ttl-pill ${ttl.warm ? 'is-warm' : 'is-cold'}" data-req-ms="${ctx.latestRequestAtMs}" data-ttl-ms="${ctx.cacheTtlMs || 300_000}"><i class="live-dot" aria-hidden="true"></i><span>${escHtml(ttl.label)}</span></span>`
    : '';

  const canCtx = (s.series?.length || 0) >= 2;
  const canTurns = (s.turns?.length || 0) >= 2;
  const canSpeed = (s.series || []).filter((x) => Number.isFinite(x.tps) && (x.tps as number) > 0).length >= 2;
  let activeChart = state.sessionChart;
  if (activeChart === 'context' && !canCtx) activeChart = canTurns ? 'turns' : canSpeed ? 'speed' : 'context';
  if (activeChart === 'speed' && !canSpeed) activeChart = canCtx ? 'context' : 'turns';
  if (activeChart === 'turns' && !canTurns) activeChart = canCtx ? 'context' : 'speed';

  let chartSvg = '';
  if (activeChart === 'context' && canCtx) chartSvg = renderSessionContextChart(s.series!, ctx.maxTokens || 1_000_000, warnPct);
  else if (activeChart === 'turns' && canTurns) chartSvg = renderSessionTurnsChart(s.turns!);
  else if (activeChart === 'speed' && canSpeed) chartSvg = renderSessionSpeedChart(s.series!);

  const chartSection = chartSvg
    ? `<section class="section">
      <div class="section-head">
        <h2 class="section-title">${iconSvg('trendingUp', 13)}<span>${dict.sessionTrend}</span></h2>
        <div class="seg" role="group">
          ${canCtx ? `<button type="button" class="seg-btn" data-schart="context" aria-pressed="${activeChart === 'context'}">${dict.chartCtx}</button>` : ''}
          ${canTurns ? `<button type="button" class="seg-btn" data-schart="turns" aria-pressed="${activeChart === 'turns'}">${dict.chartTurns}</button>` : ''}
          ${canSpeed ? `<button type="button" class="seg-btn" data-schart="speed" aria-pressed="${activeChart === 'speed'}">${dict.chartSpeed}</button>` : ''}
        </div>
      </div>
      <div class="panel chart-box">${chartSvg}</div>
    </section>`
    : '';

  const toolBurnHtml = tel.toolBreakdown?.length
    ? `<section class="section">
      <div class="section-head">
        <h2 class="section-title">${iconSvg('terminal', 13)}<span>${dict.toolBurn}</span></h2>
        <span class="section-meta num">${tel.toolCount} calls</span>
      </div>
      <div class="panel tool-burn-list">
        ${tel.toolBreakdown
          .map(
            (r) => `<div class="cat-row">
            <span class="cat-name">${iconSvg(toolIcon(r.category), 11)}<span>${escHtml(dict.toolCats[r.category] || r.category)}</span><span class="cat-cnt">×${r.calls}${r.errors ? ` · ${r.errors}!` : ''}</span></span>
            <div class="cat-bar"><div class="cat-bar-fill" style="width:${Math.min(100, r.sharePercent)}%"></div></div>
            <span class="cat-val">~${fmtTokens(r.estOutputTokens)}${r.durationMs ? ` · ${fmtDuration(r.durationMs)}` : ''}</span>
          </div>`
          )
          .join('')}
      </div>
    </section>`
    : '';

  const subagentsHtml = s.subagents?.length
    ? `<section class="section">
      <div class="section-head">
        <h2 class="section-title">${iconSvg('gitBranch', 13)}<span>${dict.subagents} (${s.subagents.length})</span></h2>
        ${s.subagentSummary ? `<span class="section-meta num">${dict.combined}: ${fmtTokens(s.subagentSummary.combinedTotalTokens)} · ${fmtCost(s.subagentSummary.combinedCostUsd)}</span>` : ''}
      </div>
      <div class="panel">${s.subagents
        .map((sub) => {
          const sp = sub.contextPercent != null ? Math.min(100, sub.contextPercent) : 0;
          const tone = sp >= 85 ? 'tone-danger' : sp >= 70 ? 'tone-warn' : '';
          return `<button type="button" class="sub-row" data-inspect-sub="${escHtml(sub.sessionKey)}" title="${escHtml(sub.role)}">
            <div class="sub-top">
              <span class="sub-role">${escHtml(sub.role)}</span>
              <span class="sub-right num">${sub.contextPercent != null ? `<span class="badge ${tone}">Ctx ${sub.contextPercent}%</span>` : ''}<span class="sub-cost">${fmtCost(sub.costUsd)}</span></span>
            </div>
            <div class="sub-meta num">
              <span class="sub-model">${escHtml(sub.model || '—')}</span>
              <span>${fmtTokens(sub.totalTokens)} tok</span>
              ${sub.cacheHitPercent != null ? `<span>Cache ${sub.cacheHitPercent}%</span>` : ''}
              ${sub.tps != null ? `<span>${sub.tps} t/s</span>` : ''}
              <span>${sub.requests} req</span>
            </div>
          </button>`;
        })
        .join('')}</div>
    </section>`
    : '';

  const roleStrip = tel.roles
    ? `<div class="role-strip num">
        ${tel.roles.planner ? `<span>Planner: ${tel.roles.planner.requests} req · ${fmtTokens(tel.roles.planner.tokens)}${tel.roles.planner.tps ? ` · ${tel.roles.planner.tps} t/s` : ''}</span>` : ''}
        ${tel.roles.execution ? `<span>Exec: ${tel.roles.execution.requests} req · ${fmtTokens(tel.roles.execution.tokens)}${tel.roles.execution.tps ? ` · ${tel.roles.execution.tps} t/s` : ''}</span>` : ''}
      </div>`
    : '';

  const turnsHtml = (s.turns || [])
    .slice()
    .reverse()
    .map((turn) => {
      const open = state.openTurns.has(turn.turnNumber);
      const tTot = Math.max(1, turn.totalTokens || 0);
      const tCachePct = (turn.cacheReadTokens / tTot) * 100;
      const tInPct = (turn.inputTokens / tTot) * 100;
      const tOutPct = Math.max(0, 100 - tCachePct - tInPct);
      const nodeCls = turn.status === 'error' ? 'st-error' : turn.status === 'running' ? 'st-running' : 'st-complete';
      const detail =
        turn.toolCalls
          .map(
            (tc) => `<div class="tool-item ${tc.error ? 'is-err' : ''}">
            <span class="tool-item-icon">${iconSvg(toolIcon(tc.category), 12)}</span>
            <span class="tool-item-label" title="${escHtml(tc.detail || tc.label)}">${escHtml(tc.label)}</span>
            <span class="tool-item-dur">${fmtDuration(tc.durationMs)}</span>
          </div>`
          )
          .join('') || `<div class="section-meta">${dict.noTools}</div>`;
      return `<div class="turn-row" data-open="${open}">
        <button type="button" class="turn-trigger" data-turn="${turn.turnNumber}" aria-expanded="${open}">
          <span class="turn-rail"><i class="turn-node ${nodeCls}" aria-hidden="true"></i></span>
          <span class="turn-main">
            <span class="turn-head-line">
              <span class="turn-num">#${turn.turnNumber}</span>
              <span class="turn-title">${escHtml(turn.promptTitle)}</span>
            </span>
            ${turn.totalTokens > 0 ? `<div class="mini-meter" style="height:3px">${tCachePct > 0 ? `<div class="mini-meter-fill seg-fill-cache" style="width:${tCachePct.toFixed(1)}%"></div>` : ''}${tInPct > 0 ? `<div class="mini-meter-fill seg-fill-input" style="width:${tInPct.toFixed(1)}%"></div>` : ''}${tOutPct > 0 ? `<div class="mini-meter-fill seg-fill-output" style="width:${tOutPct.toFixed(1)}%"></div>` : ''}</div>` : ''}
            <span class="turn-metrics">
              <span>${fmtTokens(turn.totalTokens)}</span>
              ${turn.cacheHitPercent != null ? `<span>C${turn.cacheHitPercent}%</span>` : ''}
              ${turn.costUsd != null ? `<span>${fmtCost(turn.costUsd)}</span>` : ''}
              ${turn.durationMs != null ? `<span>${fmtDuration(turn.durationMs)}</span>` : ''}
              ${turn.toolCalls.length ? `<span>${turn.toolCalls.length} tools</span>` : ''}
            </span>
          </span>
          <span class="turn-chev">${iconSvg('chevronRight', 13)}</span>
        </button>
        ${open ? `<div class="turn-detail">${detail}</div>` : ''}
      </div>`;
    })
    .join('');

  const gaugeSvg = renderContextArcGauge({
    usedPercent: pct,
    usedTokens: ctx.usedTokens,
    maxTokens: ctx.maxTokens,
    cacheTokens: ctx.latestCacheReadTokens,
    inputTokens: ctx.latestInputTokens,
    outputTokens: ctx.latestOutputTokens,
    tone: ctxTone,
  });

  const speedSpark = renderMiniSparkline((s.series || []).map((x) => x.tps || 0));
  const tokTotal = Math.max(1, tel.totalTokens);
  const tokCacheW = (tel.cacheReadTokens / tokTotal) * 100;
  const tokInW = (tel.inputTokens / tokTotal) * 100;
  const tokOutW = Math.max(0, 100 - tokCacheW - tokInW);

  return `
    <div class="session-bar">
      ${state.parentSessionKey && state.parentSessionKey !== s.sessionKey ? `<button type="button" id="btn-back-parent" class="back-pill">${iconSvg('arrowLeft', 12)}<span>${dict.backParent}</span></button>` : ''}
      <div class="combo" id="session-combo">
        <button type="button" id="session-picker-btn" class="combo-trigger" aria-haspopup="listbox" aria-expanded="${state.pickerOpen}" title="${escHtml(triggerText)}">
          <span class="combo-trigger-text">${escHtml(triggerText)}</span>
          <span class="combo-trigger-chev">${iconSvg('chevronDown', 12)}</span>
        </button>
        ${pickerMenu}
      </div>
    </div>

    <section class="hero-stage" aria-label="${dict.context}">
      <div class="hero-stage-grid">
        <div class="hero-gauge-col">${gaugeSvg}</div>
        <div class="hero-info-col">
          <div class="hero-model-row">
            <div class="hero-kicker">
              ${sourceBadge(s.source)}
              ${ttlHtml}
            </div>
            <div class="hero-model-name" title="${escHtml(s.model)}">${escHtml(s.model)}</div>
          </div>
          <div class="hero-tri-metrics">
            <div class="hero-mini">
              <span class="hero-mini-lbl"><i class="dot dot-cache"></i>Cache</span>
              <span class="hero-mini-val">${fmtTokens(ctx.latestCacheReadTokens)}</span>
            </div>
            <div class="hero-mini">
              <span class="hero-mini-lbl"><i class="dot dot-input"></i>In</span>
              <span class="hero-mini-val">${fmtTokens(ctx.latestInputTokens)}</span>
            </div>
            <div class="hero-mini">
              <span class="hero-mini-lbl"><i class="dot dot-output"></i>Out</span>
              <span class="hero-mini-val">${fmtTokens(ctx.latestOutputTokens)}</span>
            </div>
          </div>
        </div>
      </div>
      <div class="hero-foot num">
        <span class="hero-forecast">
          ${ctx.staticOverheadTokens > 0 ? `<span>${dict.overhead} <strong>${fmtTokens(ctx.staticOverheadTokens)}</strong> (${ctx.staticOverheadPercent}%)</span>` : `<span>${dict.turns}: <strong>${tel.turnCount}</strong></span>`}
          ${ctx.burnPerTurnTokens ? `<span class="nowrap"><strong>+${fmtTokens(ctx.burnPerTurnTokens)}</strong>${dict.perTurn}${ctx.estTurnsToWarn != null ? ` · ~${ctx.estTurnsToWarn} ${dict.turnsLeft}` : ''}</span>` : ''}
          ${ctx.checkpointCount ? `<span class="badge">${dict.checkpoints} ${ctx.checkpointCount}</span>` : ''}
        </span>
        ${ctx.categories.length ? `<button type="button" class="ctx-toggle" id="btn-ctx-toggle" aria-expanded="${state.ctxExpanded}">${dict.breakdown} ${iconSvg(state.ctxExpanded ? 'chevronDown' : 'chevronRight', 12)}</button>` : ''}
      </div>
      ${state.ctxExpanded && catHtml ? `<div class="ctx-cats">${catHtml}</div>` : ''}
    </section>

    <section class="bento-grid" aria-label="Telemetry">
      <div class="bento-tile">
        <div class="bento-head"><span class="bento-label">${iconSvg('database', 12)}<span>${dict.cacheHit}</span></span></div>
        <div class="bento-val-row"><span class="bento-val ${cacheTone}">${tel.cacheHitPercent != null ? `${tel.cacheHitPercent}%` : '—'}</span></div>
        <div class="mini-meter"><div class="mini-meter-fill seg-fill-cache" style="width:${Math.min(100, Math.max(0, tel.cacheHitPercent ?? 0))}%"></div></div>
        <span class="bento-sub">${fmtTokens(tel.cacheReadTokens)} read</span>
      </div>
      <div class="bento-tile">
        <div class="bento-head"><span class="bento-label">${iconSvg('zap', 12)}<span>${dict.speed}</span></span></div>
        <div class="bento-val-row">
          <span class="bento-val">${tel.tps != null ? `${tel.tps}` : '—'}</span>
          ${speedSpark || `<span class="section-meta">${tel.tps != null ? 't/s' : ''}</span>`}
        </div>
        <span class="bento-sub">${tel.tps != null ? 't/s · ' : ''}${tel.avgTtftMs != null ? `TTFT ${fmtDuration(tel.avgTtftMs)}` : s.source === 'gemini-cli' ? 'JSONL mode' : '—'}</span>
      </div>
      <div class="bento-tile">
        <div class="bento-head"><span class="bento-label">${iconSvg('cpu', 12)}<span>${dict.tokens}</span></span></div>
        <div class="bento-val-row"><span class="bento-val">${fmtTokens(tel.totalTokens)}</span></div>
        <div class="mini-meter">
          ${tokCacheW > 0 ? `<div class="mini-meter-fill seg-fill-cache" style="width:${tokCacheW.toFixed(1)}%"></div>` : ''}
          ${tokInW > 0 ? `<div class="mini-meter-fill seg-fill-input" style="width:${tokInW.toFixed(1)}%"></div>` : ''}
          ${tokOutW > 0 ? `<div class="mini-meter-fill seg-fill-output" style="width:${tokOutW.toFixed(1)}%"></div>` : ''}
        </div>
        <span class="bento-sub">In ${fmtTokens(tel.inputTokens)} · Out ${fmtTokens(tel.outputTokens)}</span>
      </div>
      <div class="bento-tile">
        <div class="bento-head"><span class="bento-label">${iconSvg('dollar', 12)}<span>${dict.cost}</span></span></div>
        <div class="bento-val-row"><span class="bento-val">${fmtCost(tel.costUsd)}</span></div>
        <span class="bento-sub">${tel.requestCount} req · ${tel.toolCount} tools${tel.errorCount ? ` · ${tel.errorCount} ${dict.errors}` : ''}</span>
      </div>
    </section>

    ${roleStrip}
    ${chartSection}
    ${toolBurnHtml}
    ${subagentsHtml}

    <section class="section">
      <div class="section-head">
        <h2 class="section-title">${iconSvg('activity', 13)}<span>${dict.turns}</span></h2>
        <span class="section-meta">${tel.turnCount}${tel.modelTimeMs ? ` · Model ${fmtDuration(tel.modelTimeMs)}` : ''}${tel.toolTimeMs ? ` · Tool ${fmtDuration(tel.toolTimeMs)}` : ''}</span>
      </div>
      <div class="panel timeline-list">${turnsHtml || `<div class="empty-state">${dict.noSession}</div>`}</div>
    </section>
  `;
}

function renderRequestRows(usage: UsagePayload | null, dict: I18nDict): string {
  const q = state.logQuery.trim().toLowerCase();
  const rows = (usage?.recentRequests || [])
    .filter((r) => {
      if (state.logFilter === 'err' && !r.error && !r.retryErrors?.length) return false;
      if (state.logFilter === 'drop' && !r.cacheDrop) return false;
      if (state.usageConv && r.sessionKey !== state.usageConv) return false;
      if (q) {
        const hay = `${r.model} ${r.conversationTitle} ${r.error} ${(r.retryErrors || []).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    })
    .slice(0, 40);

  renderedLogRows = rows;
  if (!rows.length) return `<div class="empty-state">${dict.noResults}</div>`;

  return rows
    .map((r, idx) => {
      const errText = r.error || r.retryErrors?.[0] || '';
      return `<div class="req-row ${r.error ? 'is-err' : r.cacheDrop ? 'is-drop' : ''}">
        <div class="req-top">
          <div class="req-left">
            <span class="req-clock mono">${fmtClock(r.timestampMs)}</span>
            <span class="req-model" title="${escHtml(r.model)}">${escHtml(r.model)}</span>
            ${sourceBadge(r.source)}
            ${r.error ? `<span class="badge tone-danger">${dict.filterErr}</span>` : ''}
            ${r.cacheDrop ? `<span class="badge tone-warn">Drop${r.cacheWasteUsd > 0 ? ` +${fmtCost(r.cacheWasteUsd)}` : ''}</span>` : ''}
          </div>
          <span class="req-right num">
            ${r.cacheHitPercent != null ? `<span class="section-meta">${r.cacheHitPercent}%</span>` : ''}
            <span>${fmtCost(r.costUsd)}</span>
          </span>
        </div>
        <div class="req-meta num">
          <span>${r.tps != null ? `${r.tps} t/s` : '—'}${r.ttftMs != null ? ` · ${fmtDuration(r.ttftMs)}` : ''} · In ${fmtTokens(r.inputTokens)} · Cache ${fmtTokens(r.cacheReadTokens)} · Out ${fmtTokens(r.outputTokens)}</span>
          ${r.sessionKey ? `<button type="button" class="req-conv" data-open-session="${escHtml(r.sessionKey)}" title="${escHtml(r.conversationTitle)}">${escHtml(r.conversationTitle || r.conversationId.slice(0, 8))}</button>` : ''}
        </div>
        ${errText ? `<div class="req-err-box"><span class="req-err-txt" title="${escHtml(errText)}">${escHtml(errText)}</span><button type="button" class="icon-btn" data-copy-req-err="${idx}" title="Copy">${iconSvg('copy', 12)}</button></div>` : ''}
      </div>`;
    })
    .join('');
}

function renderUsageTab(): string {
  const dict = t();
  if (state.usageLoading && !state.usage) return renderSkeleton();
  const u = state.usage;
  const tot = u?.totals || {
    requests: 0,
    agyRequests: 0,
    agyCliRequests: 0,
    geminiCliRequests: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
    thinkingTokens: 0,
    totalTokens: 0,
    cacheHitPercent: null,
    costUsd: null,
    cacheWasteUsd: 0,
    errors: 0,
    retries: 0,
    cacheDrops: 0,
  };

  const rangeBtns = (['5h', 'today', '24h', '7d', '30d', 'all'] as UsageRange[])
    .map((r) => `<button type="button" class="seg-btn" data-range="${r}" aria-pressed="${state.usageRange === r}">${dict.ranges[r]}</button>`)
    .join('');

  const modelOptions =
    `<option value="">${dict.allModels}</option>` +
    (u?.availableModels || [])
      .map((m) => `<option value="${escHtml(m)}" ${m === state.usageModel ? 'selected' : ''}>${escHtml(m)}</option>`)
      .join('');

  const convOptions =
    `<option value="">${dict.allConvs}</option>` +
    (u?.availableConversations || [])
      .map((c) => `<option value="${escHtml(c.sessionKey)}" ${c.sessionKey === state.usageConv ? 'selected' : ''}>${escHtml(c.title)}</option>`)
      .join('');

  const metricBtns = (
    [
      ['tokens', dict.tokens],
      ['cost', '$'],
      ['requests', 'Req'],
      ['cache', 'Cache %'],
    ] as const
  )
    .map(([m, lbl]) => `<button type="button" class="seg-btn" data-metric="${m}" aria-pressed="${state.usageMetric === m}">${lbl}</button>`)
    .join('');

  const budgets: string[] = [];
  if (u?.budget?.dailyBudgetUsd) {
    const p = Math.round((u.budget.todayCostUsd / u.budget.dailyBudgetUsd) * 100);
    const tone = p >= 100 ? 'tone-danger' : p >= 80 ? 'tone-warn' : 'tone-ok';
    budgets.push(`<div class="budget-item"><div class="budget-head num"><span>${dict.budgetDaily}</span><span>${fmtCost(u.budget.todayCostUsd)} / ${fmtCost(u.budget.dailyBudgetUsd)} (${p}%)</span></div><div class="ctx-track"><div class="ctx-fill ${tone}" style="width:${Math.min(100, Math.max(0, p))}%"></div></div></div>`);
  }
  if (u?.budget?.weeklyBudgetUsd) {
    const p = Math.round((u.budget.weekCostUsd / u.budget.weeklyBudgetUsd) * 100);
    const tone = p >= 100 ? 'tone-danger' : p >= 80 ? 'tone-warn' : 'tone-ok';
    budgets.push(`<div class="budget-item"><div class="budget-head num"><span>${dict.budgetWeekly}</span><span>${fmtCost(u.budget.weekCostUsd)} / ${fmtCost(u.budget.weeklyBudgetUsd)} (${p}%)</span></div><div class="ctx-track"><div class="ctx-fill ${tone}" style="width:${Math.min(100, Math.max(0, p))}%"></div></div></div>`);
  }

  const donutsHtml = u ? renderModelDonuts(u.models, tot) : '';
  const heatmapHtml = u?.heatmap ? renderHeatmapChart(u.heatmap) : '';
  const topHtml = u?.topSessions?.length
    ? `<section class="section">
        <div class="section-head"><h2 class="section-title">${iconSvg('dollar', 13)}<span>${dict.topSessions}</span></h2><span class="section-meta">${u.topSessions.length}</span></div>
        <div class="panel">${u.topSessions
          .map(
            (s) => `<button type="button" class="sub-row" data-open-session="${escHtml(s.sessionKey)}" title="${escHtml(s.title)}">
            <div class="sub-top"><span class="sub-role">${escHtml(s.title)}</span><span class="sub-right num">${sourceBadge(s.source)}<span class="badge">${s.sharePercent}%</span><span class="sub-cost">${fmtCost(s.costUsd)}</span></span></div>
            <div class="sub-meta num"><span class="sub-model">${escHtml(s.model)}</span><span>${fmtTokens(s.tokens)} tok</span>${s.cacheHitPercent != null ? `<span>Cache ${s.cacheHitPercent}%</span>` : ''}<span>${s.requests} req</span>${s.cacheDrops ? `<span class="badge tone-warn">${s.cacheDrops} drop</span>` : ''}</div>
          </button>`
          )
          .join('')}</div>
      </section>`
    : '';

  const srcSub = [
    tot.errors ? `${tot.errors} ${dict.errors}` : '0 err',
    tot.agyCliRequests ? `AGY-CLI ${tot.agyCliRequests}` : '',
    tot.geminiCliRequests ? `G-CLI ${tot.geminiCliRequests}` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  const sourcePills = (
    [
      ['', dict.allSources],
      ['agy', 'AGY'],
      ['agy-cli', 'AGY-CLI'],
      ['gemini-cli', 'G-CLI'],
    ] as const
  )
    .map(
      ([v, lbl]) =>
        `<button type="button" class="filter-pill" data-source-pill="${v}" aria-pressed="${state.usageSource === v}">${lbl}</button>`
    )
    .join('');

  return `
    <div class="toolbar">
      <div class="seg" role="group">${rangeBtns}</div>
      <select id="usage-model" class="select select-sm" aria-label="Model">${modelOptions}</select>
    </div>

    <div class="pill-row" role="group" aria-label="Source filter">${sourcePills}</div>

    <section class="usage-hero" aria-label="Usage overview">
      <div class="usage-hero-top">
        <div>
          <div class="usage-hero-kicker">${iconSvg('dollar', 12)}<span>${dict.cost} · ${dict.ranges[state.usageRange]}</span><span class="badge">${state.settings.pricingMode === 'promo' ? dict.modePromo : dict.modeStandard}</span></div>
          <div class="usage-hero-cost num">${fmtCost(tot.costUsd)}</div>
        </div>
        ${tot.cacheDrops ? `<span class="badge tone-warn">${tot.cacheDrops} drop${tot.cacheWasteUsd > 0 ? ` (+${fmtCost(tot.cacheWasteUsd)})` : ''}</span>` : tot.cacheHitPercent != null && tot.cacheHitPercent >= 70 ? `<span class="badge tone-ok">Cache ${tot.cacheHitPercent}%</span>` : ''}
      </div>
      <div class="usage-hero-stats num">
        <div class="usage-hero-stat">
          <span class="usage-hero-stat-lbl">${dict.requests}</span>
          <span class="usage-hero-stat-val">${tot.requests}</span>
          <span class="usage-hero-stat-sub">${escHtml(srcSub)}</span>
        </div>
        <div class="usage-hero-stat">
          <span class="usage-hero-stat-lbl">${dict.tokens}</span>
          <span class="usage-hero-stat-val">${fmtTokens(tot.totalTokens)}</span>
          <span class="usage-hero-stat-sub">In ${fmtTokens(tot.inputTokens)} · Out ${fmtTokens(tot.outputTokens)}</span>
        </div>
        <div class="usage-hero-stat">
          <span class="usage-hero-stat-lbl">${dict.cacheHit}</span>
          <span class="usage-hero-stat-val ${(tot.cacheHitPercent ?? 0) >= 70 ? 'tone-ok' : ''}">${tot.cacheHitPercent != null ? `${tot.cacheHitPercent}%` : '—'}</span>
          <span class="usage-hero-stat-sub">${fmtTokens(tot.cacheReadTokens)} read</span>
        </div>
      </div>
    </section>

    ${budgets.length ? `<section class="panel budget-panel" aria-label="${dict.budgetTitle}">${budgets.join('')}</section>` : ''}

    <section class="section">
      <div class="section-head">
        <h2 class="section-title">${iconSvg('barChart', 13)}<span>${dict.daily}</span></h2>
        <div class="seg" role="group">${metricBtns}</div>
      </div>
      <div class="panel chart-box">${u?.days?.length ? renderDailyBarChart(u.days, state.usageMetric) : `<div class="empty-state">${dict.noResults}</div>`}</div>
    </section>

    ${donutsHtml ? `<section class="section"><div class="section-head"><h2 class="section-title">${iconSvg('pieChart', 13)}<span>${dict.tokenMix}</span></h2><span class="section-meta">${fmtTokens(tot.totalTokens)}</span></div><div class="panel">${donutsHtml}</div></section>` : ''}

    ${heatmapHtml ? `<section class="section"><div class="section-head"><h2 class="section-title">${iconSvg('calendar', 13)}<span>${dict.heatmap}</span></h2><span class="section-meta num">${u?.heatmap.length || 0}d</span></div><div class="panel chart-box">${heatmapHtml}</div></section>` : ''}

    <section class="section">
      <div class="section-head"><h2 class="section-title">${iconSvg('layers', 13)}<span>${dict.byModel}</span></h2><span class="section-meta">${u?.models?.length || 0}</span></div>
      <div class="panel">
        ${renderModelStackBar(u?.models || [])}
        <div class="table-wrap">
          <table class="tbl">
            <thead><tr><th>${dict.colModel}</th><th class="r">${dict.colReq}</th><th class="r">${dict.colTokens}</th><th class="r">${dict.colCache}</th><th class="r">${dict.colCost}</th></tr></thead>
            <tbody>${(u?.models || [])
              .map(
                (m, idx) => `<tr>
                <td class="trunc" title="${escHtml(m.model)}"><span class="model-cell"><i class="swatch" style="background:${idx < 5 ? modelShade(idx) : 'var(--line-strong)'}"></i><span class="model-cell-stack"><span class="model-cell-name">${escHtml(m.model)}</span>${m.avgTps != null ? `<span class="model-speed mono">${m.avgTps}${m.peakTps ? ` / ${m.peakTps}` : ''} t/s</span>` : ''}</span></span></td>
                <td class="r">${m.requests}</td>
                <td class="r">${fmtTokens(m.tokens)}</td>
                <td class="r">${m.cacheHitPercent != null ? `${m.cacheHitPercent}%` : '—'}</td>
                <td class="r">${fmtCost(m.costUsd)}</td>
              </tr>`
              )
              .join('') || `<tr><td colspan="5" class="empty-state">${dict.noResults}</td></tr>`}</tbody>
          </table>
        </div>
      </div>
    </section>

    ${topHtml}

    <section class="section">
      <div class="section-head">
        <h2 class="section-title">${iconSvg('terminal', 13)}<span>${dict.recentLog}</span></h2>
        <div class="seg" role="group">
          <button type="button" class="seg-btn" data-log-filter="all" aria-pressed="${state.logFilter === 'all'}">${dict.filterAll}</button>
          <button type="button" class="seg-btn" data-log-filter="err" aria-pressed="${state.logFilter === 'err'}">${dict.filterErr}${tot.errors ? ` (${tot.errors})` : ''}</button>
          <button type="button" class="seg-btn" data-log-filter="drop" aria-pressed="${state.logFilter === 'drop'}">${dict.filterDrop}${tot.cacheDrops ? ` (${tot.cacheDrops})` : ''}</button>
        </div>
      </div>
      <div class="panel">
        <div class="log-controls">
          <input id="log-search" class="input" type="search" placeholder="${escHtml(dict.logSearchPlaceholder)}" autocomplete="off">
          <select id="log-conv" class="select select-sm" aria-label="Session">${convOptions}</select>
        </div>
        <div id="req-log-list">${renderRequestRows(u, dict)}</div>
      </div>
    </section>
  `;
}

function highlightSnippet(snippet: string, start: number, len: number): string {
  if (!len || start < 0 || start >= snippet.length) return escHtml(snippet);
  return `${escHtml(snippet.slice(0, start))}<mark>${escHtml(snippet.slice(start, start + len))}</mark>${escHtml(snippet.slice(start + len))}`;
}

function renderSearchTab(): string {
  const dict = t();
  const scopes = (['all', 'text', 'code', 'cmd'] as SearchScope[])
    .map((sc) => `<button type="button" class="seg-btn" data-scope="${sc}" aria-pressed="${state.searchScope === sc}">${dict.scopes[sc]}</button>`)
    .join('');

  let body = '';
  const qTrim = state.searchQuery.trim();
  if (state.searchLoading) {
    body = '<div class="panel" style="padding:10px;display:flex;flex-direction:column;gap:8px"><div class="skeleton" style="height:44px"></div><div class="skeleton" style="height:44px"></div></div>';
  } else if (!qTrim || (qTrim.length < 2 && !/[^\x00-\x7f]/.test(qTrim))) {
    body = `<div class="panel empty-state">${iconSvg('search', 18)}<div class="empty-state-title">${dict.searchPrompt}</div></div>`;
  } else if (!state.searchData?.results?.length) {
    body = `<div class="panel empty-state">${iconSvg('search', 18)}<div class="empty-state-title">${dict.noResults}</div></div>`;
  } else {
    const items = state.searchData.results
      .map(
        (hit, idx) => `<div class="search-item">
          <div class="search-item-head">
            <span class="search-item-title" title="${escHtml(hit.title)}">${escHtml(hit.title)}</span>
            <span class="search-item-actions">
              ${sourceBadge(hit.source)}
              <span class="badge">${escHtml(dict.kinds[hit.kind] || hit.kind)} #${hit.turnNumber}</span>
              <span class="section-meta">${fmtAgo(hit.timestampMs)}</span>
              ${hit.copyText ? `<button type="button" class="icon-btn" data-copy-idx="${idx}" title="Copy">${iconSvg('copy', 12)}</button>` : ''}
              <button type="button" class="icon-btn" data-open-session="${escHtml(hit.sessionKey)}" title="${dict.open}">${iconSvg('arrowUpRight', 12)}</button>
            </span>
          </div>
          <div class="search-snippet ${hit.kind === 'code' || hit.kind === 'cmd' ? 'is-code' : ''}">${highlightSnippet(hit.snippet, hit.matchStart, hit.matchLength)}</div>
        </div>`
      )
      .join('');
    body = `<div class="section-head"><span class="section-meta">${state.searchData.results.length} / ${state.searchData.scanned} sessions${state.searchData.truncated ? '+' : ''}</span></div><div class="panel">${items}</div>`;
  }

  return `
    <div class="search-bar">
      <div class="search-input-wrap">
        <span class="search-ic">${iconSvg('search', 13)}</span>
        <input id="search-input" class="input search-input" type="search" placeholder="${escHtml(dict.searchPlaceholder)}" autocomplete="off">
        <kbd class="search-kbd" aria-hidden="true">/</kbd>
      </div>
    </div>
    <div class="seg" role="group">${scopes}</div>
    ${body}
  `;
}

function renderConfigTab(): string {
  const dict = t();
  const s = state.session;
  const turnCount = s?.turns?.length || 0;
  const turnOpts =
    `<option value="">${dict.exportAll}${turnCount ? ` (${turnCount})` : ''}</option>` +
    Array.from({ length: turnCount }, (_, i) => i + 1)
      .map((n) => `<option value="${n}" ${String(state.exportTurn) === String(n) ? 'selected' : ''}>${dict.exportUntil} #${n}</option>`)
      .join('');

  const today = new Date().toISOString().slice(0, 10);
  const rateRows = state.catalog
    .map((m) => {
      const useBase =
        (!m.custom && state.settings.pricingMode === 'promo' && (!m.promoUntil || today < m.promoUntil)) ||
        !m.standard;
      const active = useBase ? m : m.standard!;
      return `<tr data-rate-model="${escHtml(m.model)}" data-custom="${m.custom ? '1' : '0'}" data-orig-input="${active.input}" data-orig-cache="${active.cache}" data-orig-output="${active.output}">
        <td class="trunc" title="${escHtml(m.model)}">${escHtml(m.label || m.model)}</td>
        <td class="r"><input type="number" step="0.01" min="0" max="1000" class="rate-input" data-field="input" value="${active.input}"></td>
        <td class="r"><input type="number" step="0.005" min="0" max="1000" class="rate-input" data-field="cache" value="${active.cache}"></td>
        <td class="r"><input type="number" step="0.1" min="0" max="1000" class="rate-input" data-field="output" value="${active.output}"></td>
      </tr>`;
    })
    .join('');

  const diag = state.diagnostics;

  return `
    <section class="section">
      <div class="section-head">
        <h2 class="section-title">${iconSvg('download', 13)}<span>${dict.exportTitle}</span></h2>
        ${s?.rawId ? `<span class="section-meta mono">${escHtml(s.rawId.slice(0, 10))}</span>` : ''}
      </div>
      <div class="panel">
        <div class="export-bar">
          <select id="export-turn" class="select select-sm export-turn-sel" ${turnCount ? '' : 'disabled'}>${turnOpts}</select>
          <div class="toolbar-group">
            <button type="button" class="btn btn-primary btn-sm" id="btn-export-fork" ${s?.sessionKey ? '' : 'disabled'}>${iconSvg('gitBranch', 12)}<span>${dict.exportFork}</span></button>
            <button type="button" class="btn btn-sm" id="btn-export-md" ${s?.sessionKey ? '' : 'disabled'}>${iconSvg('fileText', 12)}<span>${dict.exportMd}</span></button>
            <button type="button" class="btn btn-sm" id="btn-export-jsonl" ${s?.sessionKey ? '' : 'disabled'}>${iconSvg('terminal', 12)}<span>${dict.exportJsonl}</span></button>
          </div>
        </div>
        ${state.exportNotice ? `<div class="export-notice"><div class="export-notice-row"><span class="export-notice-txt" title="${escHtml(state.exportNotice.detail)}">${iconSvg('check', 12)}<span>${escHtml(state.exportNotice.text)}</span></span>${lastExportBody ? `<button type="button" class="btn btn-sm" id="btn-copy-export-body">${iconSvg('copy', 12)}<span>Copy</span></button>` : ''}</div>${state.exportNotice.showPreview && lastExportBody ? `<textarea id="export-preview-ta" class="export-preview mono" readonly rows="4">${escHtml(lastExportBody)}</textarea>` : ''}</div>` : ''}
      </div>
    </section>

    <section class="section">
      <div class="section-head">
        <h2 class="section-title">${iconSvg('sliders', 13)}<span>${dict.prefsTitle}</span></h2>
        ${state.statusBadge ? `<span class="badge tone-ok">${escHtml(state.statusBadge)}</span>` : ''}
      </div>
      <div class="panel row-list">
        <div class="setting-row">
          <span class="setting-label">${dict.language}</span>
          <div class="seg" role="group">
            <button type="button" class="seg-btn" data-set-lang="vi" aria-pressed="${state.settings.language === 'vi'}">VI</button>
            <button type="button" class="seg-btn" data-set-lang="en" aria-pressed="${state.settings.language === 'en'}">EN</button>
          </div>
        </div>
        <div class="setting-row">
          <span class="setting-label">${dict.followLatest}</span>
          <button type="button" id="switch-follow-latest" class="m-switch" role="switch" aria-checked="${state.settings.followLatest}" aria-label="${escHtml(dict.followLatest)}"></button>
        </div>
        <div class="setting-row">
          <span class="setting-label">${dict.pricingMode}</span>
          <div class="seg" role="group">
            <button type="button" class="seg-btn" data-set-pmode="standard" aria-pressed="${state.settings.pricingMode === 'standard'}">${dict.modeStandard}</button>
            <button type="button" class="seg-btn" data-set-pmode="promo" aria-pressed="${state.settings.pricingMode === 'promo'}">${dict.modePromo}</button>
          </div>
        </div>
        <div class="setting-row">
          <span class="setting-label">${dict.warnAt}</span>
          <div class="seg" role="group">
            ${[75, 80, 85, 90].map((v) => `<button type="button" class="seg-btn" data-set-warn="${v}" aria-pressed="${state.settings.contextWarnPercent === v}">${v}%</button>`).join('')}
          </div>
        </div>
        <div class="setting-row">
          <span class="setting-label">${dict.ctxLimit}</span>
          <select id="set-ctx-limit" class="select select-sm">
            ${[
              [1_000_000, '1M'],
              [512_000, '512K'],
              [256_000, '256K'],
              [2_000_000, '2M'],
              [0, dict.auto],
            ]
              .map(([v, lbl]) => `<option value="${v}" ${state.settings.contextLimitOverride === v ? 'selected' : ''}>${lbl}</option>`)
              .join('')}
          </select>
        </div>
        <div class="setting-row">
          <span class="setting-label">${dict.dailyBudget}</span>
          <input type="number" id="set-budget-daily" class="rate-input" min="0" step="1" value="${state.settings.dailyBudgetUsd || 0}">
        </div>
        <div class="setting-row">
          <span class="setting-label">${dict.weeklyBudget}</span>
          <input type="number" id="set-budget-weekly" class="rate-input" min="0" step="5" value="${state.settings.weeklyBudgetUsd || 0}">
        </div>
      </div>
    </section>

    <section class="section">
      <div class="section-head">
        <h2 class="section-title">${iconSvg('dollar', 13)}<span>${dict.ratesTitle}</span></h2>
        <div class="toolbar-group">
          <button type="button" class="btn btn-sm" id="btn-reset-settings">${iconSvg('rotateCcw', 12)}<span>${dict.resetAll}</span></button>
          <button type="button" class="btn btn-sm btn-primary" id="btn-save-rates">${iconSvg('check', 12)}<span>${dict.saveRates}</span></button>
        </div>
      </div>
      <div class="panel table-wrap">
        <table class="tbl rate-tbl">
          <thead><tr><th>${dict.colModel}</th><th class="r">Input</th><th class="r">Cache</th><th class="r">Output</th></tr></thead>
          <tbody>${rateRows}</tbody>
        </table>
      </div>
    </section>

    ${diag ? `<section class="section">
      <div class="section-head"><h2 class="section-title">${iconSvg('database', 13)}<span>${dict.diagTitle}</span></h2></div>
      <div class="panel diag-strip mono">
        <div class="diag-row"><span>Directory</span><span title="${escHtml(diag.geminiHome)}">${escHtml(diag.geminiHome)}</span></div>
        <div class="diag-row"><span>Sources</span><span>${diag.detectedSources.length ? diag.detectedSources.join(', ') : 'none'}</span></div>
        <div class="diag-row"><span>SQLite</span><span>${diag.sqliteEnabled ? 'read-only (node:sqlite)' : diag.sqliteAvailable ? 'disabled' : 'JSON/JSONL fallback'}</span></div>
      </div>
    </section>` : ''}
  `;
}

function render(): void {
  renderChrome();
  const dict = t();
  const errBanner = state.error
    ? `<div class="error-banner" role="alert"><span>${iconSvg('alert', 13)} ${escHtml(state.error)}</span><button type="button" class="btn btn-sm" id="btn-retry">${dict.retry}</button></div>`
    : '';
  const body =
    state.tab === 'session'
      ? renderSessionTab()
      : state.tab === 'usage'
        ? renderUsageTab()
        : state.tab === 'search'
          ? renderSearchTab()
          : renderConfigTab();

  const activeEl = document.activeElement as HTMLInputElement | null;
  const activeId = activeEl?.id;
  const selStart = activeEl?.selectionStart ?? null;
  const selEnd = activeEl?.selectionEnd ?? null;

  contentEl.innerHTML = errBanner + body;

  const searchInp = document.getElementById('search-input') as HTMLInputElement | null;
  if (searchInp && searchInp.value !== state.searchQuery) searchInp.value = state.searchQuery;
  const logInp = document.getElementById('log-search') as HTMLInputElement | null;
  if (logInp && logInp.value !== state.logQuery) logInp.value = state.logQuery;

  if (activeId === 'search-input' || activeId === 'log-search') {
    const restored = document.getElementById(activeId) as HTMLInputElement | null;
    if (restored) {
      restored.focus();
      if (typeof selStart === 'number' && typeof selEnd === 'number') {
        restored.setSelectionRange(selStart, selEnd);
      }
    }
  }
}

function isInteracting(): boolean {
  if (state.pickerOpen) return true;
  const tag = document.activeElement?.tagName;
  return tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA';
}

function flushPendingRender(): void {
  if (state.pendingRender && !isInteracting()) {
    state.pendingRender = false;
    render();
  }
}

function flashStatus(label: string): void {
  state.statusBadge = label;
  if (statusTimer) clearTimeout(statusTimer);
  statusTimer = setTimeout(() => {
    state.statusBadge = '';
    if (state.tab === 'config' && !isInteracting()) render();
  }, 1800);
}

async function loadSession(opts: { silent?: boolean } = {}): Promise<void> {
  const seq = ++seqSession;
  const silent = opts.silent === true;
  if (!silent) {
    state.sessionLoading = true;
    render();
  }
  let shouldRender = !silent;
  try {
    const queryKey = state.settings.followLatest && !state.userPinnedSession ? '' : state.selectedSessionKey;
    const data = await rpc<SessionPayload>('session', {
      sessionKey: queryKey,
      knownRev: silent ? state.sessionRev : 0,
      followLatest: state.settings.followLatest,
    });
    if (seq !== seqSession) return;
    if (state.error) shouldRender = true;
    state.error = '';
    if (!data.unchanged) {
      state.session = data;
      state.sessionRev = data.rev || 0;
      if (data.sessionKey) {
        state.selectedSessionKey = data.sessionKey;
      }
      shouldRender = true;
    }
  } catch (err) {
    if (seq !== seqSession) return;
    state.error = err instanceof Error ? err.message : String(err);
    shouldRender = true;
  } finally {
    if (seq !== seqSession) return;
    state.sessionLoading = false;
    if (!shouldRender) return;
    if (silent && isInteracting()) {
      state.pendingRender = true;
      return;
    }
    state.pendingRender = false;
    const scrollY = window.scrollY;
    render();
    if (silent && scrollY > 0) window.scrollTo(0, scrollY);
  }
}

async function loadUsage(opts: { force?: boolean; logOnly?: boolean } = {}): Promise<void> {
  const seq = ++seqUsage;
  if (!opts.logOnly) {
    state.usageLoading = true;
    render();
  }
  let reloadConv = false;
  try {
    const data = await rpc<UsagePayload>('usage', {
      range: state.usageRange,
      source: state.usageSource,
      model: state.usageModel,
      conv: state.usageConv,
      query: state.logQuery.trim(),
      force: opts.force === true,
    });
    if (seq !== seqUsage) return;
    if (state.usageConv && !data.availableConversations.some((c) => c.sessionKey === state.usageConv)) {
      state.usageConv = '';
      reloadConv = true;
    } else {
      state.usage = data;
      state.error = '';
    }
  } catch (err) {
    if (seq !== seqUsage) return;
    state.error = err instanceof Error ? err.message : String(err);
  } finally {
    if (seq !== seqUsage) return;
    state.usageLoading = false;
    if (!reloadConv) {
      if (opts.logOnly && !state.error && state.usage) {
        const listEl = document.getElementById('req-log-list');
        if (listEl) {
          listEl.innerHTML = renderRequestRows(state.usage, t());
          return;
        }
      }
      render();
    }
  }
  if (reloadConv) await loadUsage({ force: opts.force, logOnly: false });
}

async function runSearch(): Promise<void> {
  const seq = ++seqSearch;
  const q = state.searchQuery.trim();
  if (!q || (q.length < 2 && !/[^\x00-\x7f]/.test(q))) {
    state.searchData = null;
    state.searchLoading = false;
    render();
    return;
  }
  state.searchLoading = true;
  render();
  try {
    const data = await rpc<SearchPayload>('search', { query: q, scope: state.searchScope });
    if (seq !== seqSearch) return;
    state.searchData = data;
    state.error = '';
  } catch (err) {
    if (seq !== seqSearch) return;
    state.error = err instanceof Error ? err.message : String(err);
  } finally {
    if (seq !== seqSearch) return;
    state.searchLoading = false;
    render();
  }
}

async function saveSettings(patch: Partial<LensSettings>): Promise<void> {
  try {
    const res = await rpc<{ settings: LensSettings; catalog: ModelRate[] }>('settings/set', patch);
    state.settings = res.settings;
    state.catalog = res.catalog;
    state.sessionRev = 0;
    flashStatus(t().saved);
    if (state.tab === 'session') await loadSession();
    else if (state.tab === 'usage') await loadUsage({ force: true });
    else render();
  } catch (err) {
    state.error = err instanceof Error ? err.message : String(err);
    render();
  }
}

async function triggerExport(format: ExportFormat): Promise<void> {
  if (!state.session?.sessionKey) return;
  try {
    const res = await hostAction<{
      filename: string;
      mimeType: string;
      content: string;
      savedPath?: string;
      copied?: boolean;
      cancelled?: boolean;
    }>('export-dialog', {
      sessionKey: state.session.sessionKey,
      format,
      untilTurn: state.exportTurn || null,
    });
    if (res.cancelled) return;
    lastExportBody = res.content || '';
    const isEn = state.settings.language === 'en';

    if (format === 'fork') {
      const ok = res.copied ? true : await copyText(lastExportBody);
      state.exportNotice = {
        text: ok
          ? isEn
            ? `Copied Fork prompt (${fmtTokens(lastExportBody.length)} chars)`
            : `Đã chép Fork prompt (${fmtTokens(lastExportBody.length)} ký tự)`
          : isEn
            ? 'Copy from preview below'
            : 'Chép nội dung bên dưới',
        detail: res.filename,
        showPreview: !ok,
      };
      render();
      return;
    }

    if (isPreviewMode) {
      const blob = new Blob([lastExportBody], { type: res.mimeType || 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = res.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    state.exportNotice = {
      text: res.savedPath
        ? isEn
          ? `Saved: ${res.filename}`
          : `Đã lưu: ${res.filename}`
        : isEn
          ? `Ready: ${res.filename}`
          : `Sẵn sàng: ${res.filename}`,
      detail: res.savedPath || res.filename,
      showPreview: !res.savedPath && !isPreviewMode,
    };
    render();
  } catch (err) {
    state.error = err instanceof Error ? err.message : String(err);
    render();
  }
}

const tabsEl = document.querySelector<HTMLElement>('.tabs')!;
const activateTab = (next: TabId) => {
  if (next === state.tab) return;
  state.tab = next;
  state.pickerOpen = false;
  state.error = '';
  render();
  if (next === 'session') void loadSession();
  else if (next === 'usage') void loadUsage();
  else if (next === 'search') document.getElementById('search-input')?.focus();
};

tabsEl.addEventListener('click', (ev) => {
  const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('.tab');
  if (!btn) return;
  activateTab(btn.dataset.tab as TabId);
});

tabsEl.addEventListener('keydown', (ev) => {
  const tabs = [...tabsEl.querySelectorAll<HTMLButtonElement>('.tab')];
  const curIdx = tabs.findIndex((b) => b.dataset.tab === state.tab);
  if (curIdx < 0) return;
  let nextIdx = -1;
  if (ev.key === 'ArrowRight') nextIdx = (curIdx + 1) % tabs.length;
  else if (ev.key === 'ArrowLeft') nextIdx = (curIdx - 1 + tabs.length) % tabs.length;
  else if (ev.key === 'Home') nextIdx = 0;
  else if (ev.key === 'End') nextIdx = tabs.length - 1;
  if (nextIdx >= 0) {
    ev.preventDefault();
    const targetTab = tabs[nextIdx];
    activateTab(targetTab.dataset.tab as TabId);
    targetTab.focus();
  }
});

window.addEventListener('resize', () => requestAnimationFrame(syncTabIndicator));

refreshBtn.addEventListener('click', async () => {
  refreshBtn.classList.add('spinning');
  try {
    if (state.tab === 'session') await loadSession();
    else if (state.tab === 'usage') await loadUsage({ force: true });
    else if (state.tab === 'search') await runSearch();
    else await loadSession();
  } finally {
    refreshBtn.classList.remove('spinning');
  }
});

settingsBtn?.addEventListener('click', () => {
  void hostAction('open-settings');
});

themeBtn.addEventListener('click', () => {
  const cur = document.documentElement.dataset.theme;
  document.documentElement.dataset.theme = cur === 'dark' ? 'light' : 'dark';
  renderChrome();
});

contentEl.addEventListener('click', async (ev) => {
  const target = ev.target as HTMLElement;
  if (target.closest('#btn-retry')) {
    state.error = '';
    refreshBtn.click();
    return;
  }
  if (target.closest('#session-picker-btn')) {
    ev.stopPropagation();
    state.pickerOpen = !state.pickerOpen;
    render();
    if (!state.pickerOpen) flushPendingRender();
    return;
  }
  const pickBtn = target.closest<HTMLElement>('[data-pick-session]');
  if (pickBtn) {
    ev.stopPropagation();
    const key = pickBtn.dataset.pickSession || '';
    const isLatest = state.session?.recent?.[0]?.sessionKey === key;
    state.pickerOpen = false;
    state.pendingRender = false;
    if (key && key !== state.selectedSessionKey) {
      selectSession(key, { pin: !isLatest });
      await loadSession();
    } else {
      state.parentSessionKey = '';
      if (isLatest) state.userPinnedSession = false;
      render();
    }
    return;
  }
  const subBtn = target.closest<HTMLElement>('[data-inspect-sub]');
  if (subBtn) {
    const subKey = subBtn.dataset.inspectSub || '';
    if (subKey) {
      selectSession(subKey, {
        parentKey: state.parentSessionKey || state.selectedSessionKey || state.session?.sessionKey || '',
        pin: true,
      });
      await loadSession();
    }
    return;
  }
  if (target.closest('#btn-back-parent') && state.parentSessionKey) {
    selectSession(state.parentSessionKey, { pin: false });
    await loadSession();
    return;
  }
  const chartBtn = target.closest<HTMLElement>('[data-schart]');
  if (chartBtn) {
    state.sessionChart = chartBtn.dataset.schart as 'context' | 'turns' | 'speed';
    render();
    return;
  }
  if (target.closest('#btn-ctx-toggle')) {
    state.ctxExpanded = !state.ctxExpanded;
    render();
    return;
  }
  const catBtn = target.closest<HTMLElement>('[data-cat-key]');
  if (catBtn) {
    const k = catBtn.dataset.catKey || '';
    if (state.openCats.has(k)) state.openCats.delete(k);
    else state.openCats.add(k);
    render();
    return;
  }
  const turnBtn = target.closest<HTMLElement>('.turn-trigger');
  if (turnBtn) {
    const num = Number(turnBtn.dataset.turn);
    if (state.openTurns.has(num)) state.openTurns.delete(num);
    else state.openTurns.add(num);
    render();
    return;
  }
  const rangeBtn = target.closest<HTMLElement>('[data-range]');
  if (rangeBtn) {
    state.usageRange = rangeBtn.dataset.range as UsageRange;
    await loadUsage();
    return;
  }
  const srcPill = target.closest<HTMLElement>('[data-source-pill]');
  if (srcPill) {
    state.usageSource = (srcPill.dataset.sourcePill || '') as AgentSource | '';
    await loadUsage();
    return;
  }
  const metricBtn = target.closest<HTMLElement>('[data-metric]');
  if (metricBtn) {
    state.usageMetric = metricBtn.dataset.metric as 'tokens' | 'cost' | 'requests' | 'cache';
    render();
    return;
  }
  const logFilterBtn = target.closest<HTMLElement>('[data-log-filter]');
  if (logFilterBtn) {
    state.logFilter = logFilterBtn.dataset.logFilter as 'all' | 'err' | 'drop';
    render();
    return;
  }
  const scopeBtn = target.closest<HTMLElement>('[data-scope]');
  if (scopeBtn) {
    state.searchScope = scopeBtn.dataset.scope as SearchScope;
    await runSearch();
    return;
  }
  const openBtn = target.closest<HTMLElement>('[data-open-session]');
  if (openBtn) {
    const key = openBtn.dataset.openSession || '';
    if (key) {
      selectSession(key, { pin: true });
      state.tab = 'session';
      await loadSession();
    }
    return;
  }
  if (target.closest('#btn-open-settings-cta')) {
    void hostAction('open-settings');
    return;
  }
  const copyIdxBtn = target.closest<HTMLElement>('[data-copy-idx]');
  if (copyIdxBtn) {
    const hit = state.searchData?.results?.[Number(copyIdxBtn.dataset.copyIdx)];
    if (hit?.copyText) {
      await copyText(hit.copyText);
      copyIdxBtn.innerHTML = iconSvg('check', 12);
      setTimeout(() => {
        copyIdxBtn.innerHTML = iconSvg('copy', 12);
      }, 1600);
    }
    return;
  }
  const copyErrBtn = target.closest<HTMLElement>('[data-copy-req-err]');
  if (copyErrBtn) {
    const row = renderedLogRows[Number(copyErrBtn.dataset.copyReqErr)];
    const txt = row?.error || row?.retryErrors?.[0] || '';
    if (txt) {
      await copyText(txt);
      copyErrBtn.innerHTML = iconSvg('check', 12);
      setTimeout(() => {
        copyErrBtn.innerHTML = iconSvg('copy', 12);
      }, 1600);
    }
    return;
  }
  if (target.closest('#btn-copy-export-body') && lastExportBody) {
    const btn = target.closest('#btn-copy-export-body')!;
    const ok = await copyText(lastExportBody);
    if (!ok && state.exportNotice) {
      state.exportNotice = { ...state.exportNotice, showPreview: true };
      render();
      return;
    }
    btn.innerHTML = `${iconSvg('check', 12)}<span>${t().copied}</span>`;
    setTimeout(() => {
      btn.innerHTML = `${iconSvg('copy', 12)}<span>Copy</span>`;
    }, 1600);
    return;
  }
  if (target.closest('#btn-export-fork')) return triggerExport('fork');
  if (target.closest('#btn-export-md')) return triggerExport('md');
  if (target.closest('#btn-export-jsonl')) return triggerExport('jsonl');

  const langBtn = target.closest<HTMLElement>('[data-set-lang]');
  if (langBtn) return saveSettings({ language: langBtn.dataset.setLang as 'vi' | 'en' });

  if (target.closest('#switch-follow-latest')) {
    const nextFollow = !state.settings.followLatest;
    if (nextFollow) state.userPinnedSession = false;
    return saveSettings({ followLatest: nextFollow });
  }

  const pmodeBtn = target.closest<HTMLElement>('[data-set-pmode]');
  if (pmodeBtn) return saveSettings({ pricingMode: pmodeBtn.dataset.setPmode as 'standard' | 'promo' });

  const warnBtn = target.closest<HTMLElement>('[data-set-warn]');
  if (warnBtn) return saveSettings({ contextWarnPercent: Number(warnBtn.dataset.setWarn) });

  if (target.closest('#btn-save-rates')) {
    const customRates: LensSettings['customRates'] = {};
    let invalid = false;
    contentEl.querySelectorAll<HTMLTableRowElement>('tr[data-rate-model]').forEach((tr) => {
      const model = tr.dataset.rateModel || '';
      const iStr = (tr.querySelector<HTMLInputElement>('[data-field="input"]')?.value || '').trim();
      const cStr = (tr.querySelector<HTMLInputElement>('[data-field="cache"]')?.value || '').trim();
      const oStr = (tr.querySelector<HTMLInputElement>('[data-field="output"]')?.value || '').trim();
      if (!iStr || !cStr || !oStr) {
        invalid = true;
        return;
      }
      const input = Number(iStr);
      const cache = Number(cStr);
      const output = Number(oStr);
      if (![input, cache, output].every((n) => Number.isFinite(n) && n >= 0 && n <= 1000)) {
        invalid = true;
        return;
      }
      const wasCustom = tr.dataset.custom === '1';
      const changed =
        Math.abs(input - Number(tr.dataset.origInput)) > 1e-9 ||
        Math.abs(cache - Number(tr.dataset.origCache)) > 1e-9 ||
        Math.abs(output - Number(tr.dataset.origOutput)) > 1e-9;
      if (wasCustom || changed) {
        customRates[model] = { input, cache, output };
      }
    });
    if (invalid) {
      state.error = t().invalidRate;
      render();
      return;
    }
    return saveSettings({ customRates });
  }

  if (target.closest('#btn-reset-settings')) {
    try {
      const res = await rpc<{ settings: LensSettings; catalog: ModelRate[] }>('settings/reset', {});
      state.settings = res.settings;
      state.catalog = res.catalog;
      state.sessionRev = 0;
      state.error = '';
      flashStatus(t().saved);
      render();
    } catch (err) {
      state.error = err instanceof Error ? err.message : String(err);
      render();
    }
  }
});

contentEl.addEventListener('change', async (ev) => {
  const el = ev.target as HTMLInputElement | HTMLSelectElement;
  if (el.id === 'usage-source') {
    state.usageSource = el.value as AgentSource | '';
    await loadUsage();
  } else if (el.id === 'usage-model') {
    state.usageModel = el.value;
    await loadUsage();
  } else if (el.id === 'log-conv') {
    state.usageConv = el.value;
    await loadUsage({ logOnly: true });
  } else if (el.id === 'export-turn') {
    state.exportTurn = el.value;
  } else if (el.id === 'set-ctx-limit') {
    await saveSettings({ contextLimitOverride: Number(el.value) });
  } else if (el.id === 'set-budget-daily') {
    await saveSettings({ dailyBudgetUsd: Number(el.value) || 0 });
  } else if (el.id === 'set-budget-weekly') {
    await saveSettings({ weeklyBudgetUsd: Number(el.value) || 0 });
  }
});

contentEl.addEventListener('focusout', () => setTimeout(flushPendingRender, 0));

document.addEventListener('click', (ev) => {
  if (state.pickerOpen && !(ev.target as HTMLElement).closest('#session-combo')) {
    state.pickerOpen = false;
    render();
    flushPendingRender();
  }
});

contentEl.addEventListener('input', (ev) => {
  const el = ev.target as HTMLInputElement;
  if (el.id === 'search-input') {
    state.searchQuery = el.value;
    if (searchDebounce) clearTimeout(searchDebounce);
    searchDebounce = setTimeout(() => void runSearch(), 220);
  } else if (el.id === 'log-search') {
    state.logQuery = el.value;
    const listEl = document.getElementById('req-log-list');
    if (listEl && state.usage) listEl.innerHTML = renderRequestRows(state.usage, t());
    if (usageLogDebounce) clearTimeout(usageLogDebounce);
    usageLogDebounce = setTimeout(() => void loadUsage({ logOnly: true }), 260);
  }
});

contentEl.addEventListener('pointermove', (ev) => {
  const tipEl = (ev.target as HTMLElement).closest<HTMLElement>('[data-tip]');
  if (!tipEl) {
    tooltipEl.hidden = true;
    return;
  }
  tooltipEl.textContent = tipEl.dataset.tip || '';
  tooltipEl.hidden = false;
  const x = Math.min(window.innerWidth - tooltipEl.offsetWidth - 8, ev.clientX + 10);
  const y = Math.max(8, ev.clientY - tooltipEl.offsetHeight - 10);
  tooltipEl.style.left = `${Math.max(8, x)}px`;
  tooltipEl.style.top = `${y}px`;
});

contentEl.addEventListener('pointerleave', () => {
  tooltipEl.hidden = true;
});

window.addEventListener('keydown', (ev) => {
  if (state.pickerOpen && ev.key === 'Escape') {
    ev.preventDefault();
    state.pickerOpen = false;
    render();
    document.getElementById('session-picker-btn')?.focus();
    flushPendingRender();
    return;
  }
  if (ev.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName || '')) {
    ev.preventDefault();
    state.tab = 'search';
    state.pickerOpen = false;
    render();
    document.getElementById('search-input')?.focus();
  }
});

onHostEvent((event, data) => {
  if (event === 'refresh') {
    if (state.tab === 'session') void loadSession();
    else if (state.tab === 'usage') void loadUsage({ force: true });
    else if (state.tab === 'search') void runSearch();
  } else if (event === 'switch-tab' && typeof data.tab === 'string') {
    const next = data.tab as TabId;
    if (['session', 'usage', 'search', 'config'].includes(next)) {
      state.tab = next;
      render();
      if (next === 'search') document.getElementById('search-input')?.focus();
      else if (next === 'usage') void loadUsage();
      else if (next === 'session') void loadSession();
    }
  }
});

async function boot(): Promise<void> {
  renderChrome();
  render();
  try {
    const data = await rpc<BootstrapPayload>('bootstrap', {});
    state.settings = data.settings || state.settings;
    state.catalog = data.catalog || [];
    state.diagnostics = data.diagnostics || null;
  } catch (err) {
    state.error = err instanceof Error ? err.message : String(err);
  }

  await loadUsage();
  void loadSession({ silent: true });

  const pollMs = Math.max(1500, Number(document.body.dataset.pollMs) || 4000);
  setInterval(() => {
    if (state.tab === 'session' && !document.hidden) {
      void loadSession({ silent: true });
    }
  }, pollMs);

  setInterval(() => {
    const pill = document.getElementById('ttl-pill');
    if (!pill || state.tab !== 'session' || document.hidden) return;
    const reqMs = Number(pill.dataset.reqMs);
    const ttlMs = Number(pill.dataset.ttlMs) || 300_000;
    const next = computeTtl(reqMs, ttlMs);
    if (!next) return;
    pill.classList.toggle('is-warm', next.warm);
    pill.classList.toggle('is-cold', !next.warm);
    const span = pill.querySelector('span');
    if (span && span.textContent !== next.label) span.textContent = next.label;
  }, 1000);
}

window.addEventListener('error', (ev) => {
  state.error = ev.message || 'UI error';
  render();
});

void boot();

