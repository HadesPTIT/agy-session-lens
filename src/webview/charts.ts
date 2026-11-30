import type {
  SessionSeriesPoint,
  TurnSummary,
  UsageDayPoint,
  UsageHeatmapPoint,
  UsageModelRow,
  UsagePayload,
} from '../core/types';

export function escHtml(v: unknown): string {
  return String(v ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

export function fmtTokens(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(Math.round(n));
}

export function fmtCost(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  if (n === 0) return '$0.00';
  if (n < 0.01) return `$${n.toFixed(4)}`;
  if (n < 10) return `$${n.toFixed(3)}`;
  return `$${n.toFixed(2)}`;
}

export function fmtDuration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const min = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${min}m ${rem}s`;
}

// Taste Skill compliant data palette: zero violet/lavender
const MODEL_COLORS = ['var(--viz-1)', 'var(--viz-2)', 'var(--viz-3)', 'var(--viz-4)', 'var(--viz-5)'];

export function modelShade(idx: number): string {
  return MODEL_COLORS[idx % MODEL_COLORS.length];
}

/**
 * Precision 240-degree Radial Arc Gauge for the Hero Context Window Instrument.
 * Segments the filled arc cleanly into Cache Read / Uncached Input / Output.
 */
export function renderContextArcGauge(params: {
  usedPercent: number | null;
  usedTokens: number;
  maxTokens: number;
  cacheTokens: number;
  inputTokens: number;
  outputTokens: number;
  tone: 'tone-ok' | 'tone-warn' | 'tone-danger';
}): string {
  const r = 43;
  const cx = 54;
  const cy = 54;
  const fullCirc = 2 * Math.PI * r;
  const sweepRatio = 250 / 360;
  const arcLen = fullCirc * sweepRatio;
  const pct = Math.max(0, Math.min(100, params.usedPercent ?? 0));
  const fillLen = arcLen * (pct / 100);

  const segSum = params.cacheTokens + params.inputTokens + params.outputTokens;
  let segsHtml = '';

  if (fillLen > 0) {
    if (params.tone !== 'tone-ok' || segSum <= 0) {
      const color =
        params.tone === 'tone-danger'
          ? 'var(--danger)'
          : params.tone === 'tone-warn'
            ? 'var(--warn)'
            : 'var(--accent)';
      segsHtml = `<circle class="gauge-seg" cx="${cx}" cy="${cy}" r="${r}" stroke="${color}" stroke-dasharray="${fillLen.toFixed(2)} ${fullCirc.toFixed(2)}" stroke-dashoffset="0"/>`;
    } else {
      const parts = [
        { val: params.cacheTokens, color: 'var(--seg-cache)', label: `Cache Read\n${fmtTokens(params.cacheTokens)} tok` },
        { val: params.inputTokens, color: 'var(--seg-input)', label: `Uncached Input\n${fmtTokens(params.inputTokens)} tok` },
        { val: params.outputTokens, color: 'var(--seg-output)', label: `Output\n${fmtTokens(params.outputTokens)} tok` },
      ].filter((p) => p.val > 0);

      let offset = 0;
      const gap = parts.length > 1 ? 2.4 : 0;
      segsHtml = parts
        .map((p, idx) => {
          const rawLen = fillLen * (p.val / segSum);
          const isLast = idx === parts.length - 1;
          const drawLen = isLast ? Math.max(1.5, rawLen) : Math.max(1.5, rawLen - gap);
          const el = `<circle class="gauge-seg" cx="${cx}" cy="${cy}" r="${r}" stroke="${p.color}" stroke-dasharray="${drawLen.toFixed(2)} ${fullCirc.toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" data-tip="${escHtml(p.label)}"/>`;
          offset += rawLen;
          return el;
        })
        .join('');
    }
  }

  const pctText = params.usedPercent != null ? `${Math.round(params.usedPercent)}%` : '—';
  const ratioText = `${fmtTokens(params.usedTokens)} / ${fmtTokens(params.maxTokens)}`;

  return `
    <svg class="gauge-svg" viewBox="0 0 108 94" width="108" height="94" role="img" aria-label="Context window ${escHtml(pctText)}">
      <g transform="rotate(145 ${cx} ${cy})">
        <circle class="gauge-track" cx="${cx}" cy="${cy}" r="${r}" stroke-dasharray="${arcLen.toFixed(2)} ${fullCirc.toFixed(2)}"/>
        ${segsHtml}
      </g>
      <text class="gauge-val ${params.tone}" x="${cx}" y="${cy + 3}" text-anchor="middle">${escHtml(pctText)}</text>
      <text class="gauge-kicker" x="${cx}" y="${cy + 17}" text-anchor="middle">Context</text>
    </svg>
    <span class="gauge-ratio-pill">${escHtml(ratioText)}</span>
  `;
}

/**
 * Compact inline sparkline for Speed KPI Bento tile.
 */
export function renderMiniSparkline(values: number[], color = 'var(--seg-cache)'): string {
  const clean = values.filter((v) => Number.isFinite(v) && v > 0).slice(-14);
  if (clean.length < 2) return '';
  const w = 96;
  const h = 22;
  const min = Math.min(...clean);
  const max = Math.max(...clean);
  const span = Math.max(1, max - min);
  const pts = clean
    .map((v, i) => {
      const x = 2 + (i / (clean.length - 1)) * (w - 4);
      const y = h - 3 - ((v - min) / span) * (h - 6);
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  const lastX = w - 2;
  const lastY = h - 3 - ((clean[clean.length - 1] - min) / span) * (h - 6);
  return `<svg class="spark-svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true"><path d="${pts}" fill="none" stroke="${color}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><circle cx="${lastX.toFixed(1)}" cy="${lastY.toFixed(1)}" r="2.2" fill="${color}"/></svg>`;
}

export function renderHeatmapChart(days: UsageHeatmapPoint[] = []): string {
  const byDate = new Map<string, UsageHeatmapPoint>();
  for (const d of days) {
    if (d?.date) byDate.set(d.date, d);
  }
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const end = new Date(today);
  end.setDate(end.getDate() + (6 - end.getDay()));
  const totalDays = 371;
  const start = new Date(end);
  start.setDate(end.getDate() - totalDays + 1);

  const maxTok = Math.max(...days.map((d) => d.tokens || 0), 1);
  const cells: Array<{
    col: number;
    row: number;
    level: number;
    isFuture: boolean;
    tip: string;
    date: string;
    isFirstOfMonth: boolean;
  }> = [];

  for (let i = 0; i < totalDays; i++) {
    const cur = new Date(start);
    cur.setDate(start.getDate() + i);
    const col = Math.floor(i / 7);
    const row = i % 7;
    const date = `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, '0')}-${String(
      cur.getDate()
    ).padStart(2, '0')}`;
    const isFuture = cur.getTime() > today.getTime();
    const rec = byDate.get(date);
    let level = 0;
    if (!isFuture && rec && rec.tokens > 0) {
      const ratio = Math.sqrt(rec.tokens / maxTok);
      level = ratio > 0.72 ? 4 : ratio > 0.45 ? 3 : ratio > 0.2 ? 2 : 1;
    }
    const tip = rec
      ? `${date}\n${fmtTokens(rec.tokens)} tok · ${rec.requests} req · ${fmtCost(rec.costUsd)}${
          rec.errors ? `\n${rec.errors} errors` : ''
        }`
      : `${date}\n0 tok`;
    cells.push({ col, row, level, isFuture, tip, date, isFirstOfMonth: cur.getDate() === 1 });
  }

  const padL = 18;
  const padT = 14;
  const size = 5.4;
  const step = size + 1.5;
  const width = padL + 53 * step + 2;
  const height = padT + 7 * step + 2;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  const monthLabels: string[] = [];
  let lastCol = -4;
  for (const c of cells) {
    if (c.isFirstOfMonth && !c.isFuture && c.col - lastCol >= 3) {
      lastCol = c.col;
      const mIdx = Number(c.date.slice(5, 7)) - 1;
      monthLabels.push(
        `<text class="chart-axis" x="${(padL + c.col * step).toFixed(1)}" y="10">${months[mIdx] || ''}</text>`
      );
    }
  }

  const dayLabels = [
    [1, 'M'],
    [3, 'W'],
    [5, 'F'],
  ]
    .map(
      ([r, lbl]) =>
        `<text class="chart-axis" x="12" y="${(padT + (r as number) * step + size - 0.6).toFixed(
          1
        )}" text-anchor="end">${lbl}</text>`
    )
    .join('');

  const rects = cells
    .map((c) => {
      if (c.isFuture) return '';
      const x = padL + c.col * step;
      const y = padT + c.row * step;
      return `<rect class="hm-cell hm-l${c.level}" x="${x.toFixed(1)}" y="${y.toFixed(
        1
      )}" width="${size}" height="${size}" rx="1.2" data-tip="${escHtml(c.tip)}"/>`;
    })
    .join('');

  return `
    <svg class="chart-svg" viewBox="0 0 ${width.toFixed(1)} ${height.toFixed(1)}" role="img" aria-label="53-week activity heatmap">
      ${monthLabels.join('')}${dayLabels}${rects}
    </svg>
    <div class="hm-foot">
      <span>Less</span>
      <span class="hm-scale">
        <i class="hm-swatch hm-l0"></i>
        <i class="hm-swatch hm-l1"></i>
        <i class="hm-swatch hm-l2"></i>
        <i class="hm-swatch hm-l3"></i>
        <i class="hm-swatch hm-l4"></i>
      </span>
      <span>More</span>
    </div>
  `;
}

export function renderDailyBarChart(
  days: UsageDayPoint[],
  metric: 'tokens' | 'cost' | 'requests' | 'cache' = 'tokens'
): string {
  if (!Array.isArray(days) || !days.length) return '';
  const W = 520;
  const H = 158;
  const padL = 46;
  const padR = 10;
  const padT = 12;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const slice = days.slice(-21);
  const tickStep = slice.length <= 7 ? 1 : slice.length <= 14 ? 2 : 3;

  if (metric === 'cache') {
    const pts = slice.map((d, idx) => {
      const prompt = (d.inputTokens || 0) + (d.cacheReadTokens || 0);
      const pct = prompt > 0 ? Number(((d.cacheReadTokens / prompt) * 100).toFixed(1)) : 0;
      const x = slice.length === 1 ? padL + plotW / 2 : padL + (idx / (slice.length - 1)) * plotW;
      const y = padT + plotH * (1 - Math.min(100, pct) / 100);
      return { d, pct, x, y, idx };
    });
    const grid = [0, 50, 100]
      .map((v) => {
        const y = padT + plotH * (1 - v / 100);
        return `<line class="chart-grid" x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}"/><text class="chart-axis" x="${padL - 7}" y="${(y + 3.5).toFixed(1)}" text-anchor="end">${v}%</text>`;
      })
      .join('');
    const ref70 = padT + plotH * 0.3;
    const lineD = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    const areaD =
      pts.length > 1
        ? `${lineD} L${pts[pts.length - 1].x.toFixed(1)},${(padT + plotH).toFixed(1)} L${pts[0].x.toFixed(1)},${(padT + plotH).toFixed(1)} Z`
        : '';
    const dots = pts
      .map((p) => {
        const showLbl = p.idx % tickStep === 0 || p.idx === pts.length - 1;
        const tip = `${p.d.date}\nCache Hit: ${p.pct}%\nRead ${fmtTokens(p.d.cacheReadTokens)} · In ${fmtTokens(p.d.inputTokens)}`;
        return `<circle class="chart-dot chart-dot-ok" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.4" data-tip="${escHtml(tip)}"/>${showLbl ? `<text class="chart-axis" x="${p.x.toFixed(1)}" y="${H - 5}" text-anchor="middle">${p.d.date.slice(5)}</text>` : ''}`;
      })
      .join('');
    return `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Daily cache trend"><defs><linearGradient id="sl-grad-cache" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="var(--seg-cache)" stop-opacity="0.22"/><stop offset="100%" stop-color="var(--seg-cache)" stop-opacity="0.01"/></linearGradient></defs>${grid}<line class="chart-ref" x1="${padL}" y1="${ref70.toFixed(1)}" x2="${W - padR}" y2="${ref70.toFixed(1)}"/>${areaD ? `<path d="${areaD}" fill="url(#sl-grad-cache)"/>` : ''}${pts.length > 1 ? `<path class="chart-line chart-line-ok" d="${lineD}"/>` : ''}${dots}</svg>`;
  }

  const getVal = (d: UsageDayPoint) => (metric === 'cost' ? d.costUsd : metric === 'requests' ? d.requests : d.tokens);
  const fmtVal = (v: number) => (metric === 'cost' ? fmtCost(v) : metric === 'requests' ? String(Math.round(v)) : fmtTokens(v));
  const maxV = Math.max(...slice.map(getVal), metric === 'cost' ? 0.01 : 1);
  const slotW = plotW / slice.length;
  const barW = Math.max(6, Math.min(26, slotW * 0.62));

  const grid = [0, 0.5, 1]
    .map((f) => {
      const y = padT + plotH * (1 - f);
      return `<line class="chart-grid" x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}"/><text class="chart-axis" x="${padL - 7}" y="${(y + 3.5).toFixed(1)}" text-anchor="end">${fmtVal(maxV * f)}</text>`;
    })
    .join('');

  const bars = slice
    .map((d, idx) => {
      const x = padL + idx * slotW + (slotW - barW) / 2;
      const lbl =
        idx % tickStep === 0 || idx === slice.length - 1
          ? `<text class="chart-axis" x="${(x + barW / 2).toFixed(1)}" y="${H - 5}" text-anchor="middle">${d.date.slice(5)}</text>`
          : '';
      const tip = `${d.date}\n${fmtTokens(d.tokens)} tok · ${d.requests} req · ${fmtCost(d.costUsd)}\nCache ${fmtTokens(d.cacheReadTokens)} · In ${fmtTokens(d.inputTokens)} · Out ${fmtTokens(d.outputTokens)}${d.errors ? `\n${d.errors} errors` : ''}`;
      if (metric === 'tokens') {
        const tot = d.tokens || 0;
        const barH = Math.max(tot > 0 ? 2 : 0, (tot / maxV) * plotH);
        if (!barH) return lbl;
        const hCache = tot > 0 ? barH * (d.cacheReadTokens / tot) : 0;
        const hIn = tot > 0 ? barH * (d.inputTokens / tot) : 0;
        const hOut = Math.max(0, barH - hCache - hIn);
        const yCache = padT + plotH - hCache;
        const yIn = yCache - hIn;
        const yOut = yIn - hOut;
        return `<g class="chart-bar-group" data-tip="${escHtml(tip)}">${hCache > 0 ? `<rect class="seg-fill-cache" x="${x.toFixed(1)}" y="${yCache.toFixed(1)}" width="${barW.toFixed(1)}" height="${hCache.toFixed(1)}"/>` : ''}${hIn > 0 ? `<rect class="seg-fill-input" x="${x.toFixed(1)}" y="${yIn.toFixed(1)}" width="${barW.toFixed(1)}" height="${hIn.toFixed(1)}"/>` : ''}${hOut > 0 ? `<rect class="seg-fill-output" x="${x.toFixed(1)}" y="${yOut.toFixed(1)}" width="${barW.toFixed(1)}" height="${hOut.toFixed(1)}" rx="1.5"/>` : ''}</g>${lbl}`;
      }
      const val = getVal(d);
      const barH = Math.max(val > 0 ? 2 : 0, (val / maxV) * plotH);
      const y = padT + plotH - barH;
      const errDot =
        metric === 'requests' && d.errors > 0
          ? `<circle class="chart-dot-err" cx="${(x + barW / 2).toFixed(1)}" cy="${Math.max(padT + 3, y - 5).toFixed(1)}" r="2.6"/>`
          : '';
      return `<rect class="chart-bar" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}" rx="2" data-tip="${escHtml(tip)}"/>${errDot}${lbl}`;
    })
    .join('');

  const legend =
    metric === 'tokens'
      ? '<div class="chart-legend"><span class="legend-item"><i class="dot dot-cache"></i>Cache</span><span class="legend-item"><i class="dot dot-input"></i>Input</span><span class="legend-item"><i class="dot dot-output"></i>Output</span></div>'
      : '';
  return `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Daily usage chart">${grid}${bars}</svg>${legend}`;
}

function renderDonut(params: {
  centerVal: string;
  centerSub: string;
  segments: Array<{ value: number; color: string; tip: string }>;
}): string {
  const r = 46;
  const cx = 58;
  const cy = 58;
  const circ = 2 * Math.PI * r;
  const total = params.segments.reduce((s, x) => s + Math.max(0, x.value || 0), 0);
  const active = params.segments.filter((s) => s.value > 0);
  let offset = 0;
  const segs =
    total > 0
      ? active
          .map((s) => {
            const frac = s.value / total;
            const len = active.length === 1 || frac >= 0.999 ? circ + 1 : frac * circ;
            const gap = active.length === 1 || frac >= 0.999 ? 0 : Math.max(0, circ - len);
            const el = `<circle class="donut-seg" style="stroke:${s.color}" cx="${cx}" cy="${cy}" r="${r}" stroke-dasharray="${len.toFixed(2)} ${gap.toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" data-tip="${escHtml(s.tip)}"/>`;
            offset += frac * circ;
            return el;
          })
          .join('')
      : '';
  return `<svg class="donut-svg" width="108" height="108" viewBox="0 0 116 116" role="img" aria-label="${escHtml(params.centerSub)}"><circle class="donut-track" cx="${cx}" cy="${cy}" r="${r}"/><g transform="rotate(-90 ${cx} ${cy})">${segs}</g><text class="donut-center-val" x="${cx}" y="${cy - 1}" text-anchor="middle">${escHtml(params.centerVal)}</text><text class="donut-center-sub" x="${cx}" y="${cy + 14}" text-anchor="middle">${escHtml(params.centerSub)}</text></svg>`;
}

export function renderModelDonuts(models: UsageModelRow[] = [], totals: UsagePayload['totals']): string {
  if (!models.length && !(totals.totalTokens > 0)) return '';
  const top5 = models.slice(0, 5);
  const restTok = models.slice(5).reduce((s, m) => s + m.tokens, 0);
  const restCost = models.slice(5).reduce((s, m) => s + (m.costUsd || 0), 0);

  const tokSegs = top5.map((m, i) => ({
    value: m.tokens,
    color: modelShade(i),
    tip: `${m.model}\n${fmtTokens(m.tokens)} tok (${m.sharePercent}%)`,
  }));
  if (restTok > 0) tokSegs.push({ value: restTok, color: 'var(--line-strong)', tip: `Other\n${fmtTokens(restTok)} tok` });

  const costSegs = top5.map((m, i) => ({
    value: m.costUsd || 0,
    color: modelShade(i),
    tip: `${m.model}\n${fmtCost(m.costUsd)} (${m.costSharePercent}%)`,
  }));
  if (restCost > 0) costSegs.push({ value: restCost, color: 'var(--line-strong)', tip: `Other\n${fmtCost(restCost)}` });

  const hasCost = (totals.costUsd || 0) > 0;
  const c = totals.cacheReadTokens || 0;
  const inp = totals.inputTokens || 0;
  const out = totals.outputTokens || 0;
  const sum = c + inp + out;

  const mix =
    sum > 0
      ? `<div class="mix-strip"><div class="stack-bar" role="img" aria-label="Token mix">${c > 0 ? `<div class="stack-seg seg-fill-cache" style="width:${((c / sum) * 100).toFixed(2)}%" data-tip="Cache Read\n${fmtTokens(c)} tok (${((c / sum) * 100).toFixed(1)}%)"></div>` : ''}${inp > 0 ? `<div class="stack-seg seg-fill-input" style="width:${((inp / sum) * 100).toFixed(2)}%" data-tip="Uncached Input\n${fmtTokens(inp)} tok (${((inp / sum) * 100).toFixed(1)}%)"></div>` : ''}${out > 0 ? `<div class="stack-seg seg-fill-output" style="width:${((out / sum) * 100).toFixed(2)}%" data-tip="Output\n${fmtTokens(out)} tok (${((out / sum) * 100).toFixed(1)}%)"></div>` : ''}</div><div class="chart-legend"><span class="legend-item"><i class="dot dot-cache"></i>Cache ${fmtTokens(c)} (${((c / sum) * 100).toFixed(0)}%)</span><span class="legend-item"><i class="dot dot-input"></i>In ${fmtTokens(inp)}</span><span class="legend-item"><i class="dot dot-output"></i>Out ${fmtTokens(out)}</span>${totals.thinkingTokens > 0 ? `<span class="legend-item">Think ${fmtTokens(totals.thinkingTokens)}</span>` : ''}</div></div>`
      : '';

  return `<div class="dual-donut-wrap"><div class="dual-donuts ${hasCost ? '' : 'single'}"><div class="donut-box">${renderDonut({ centerVal: fmtTokens(totals.totalTokens), centerSub: 'Token', segments: tokSegs })}</div>${hasCost ? `<div class="donut-box">${renderDonut({ centerVal: fmtCost(totals.costUsd), centerSub: 'USD', segments: costSegs })}</div>` : ''}</div>${mix}</div>`;
}

export function renderSessionContextChart(series: SessionSeriesPoint[], maxTokens = 1_000_000, warnPct = 80): string {
  if (!Array.isArray(series) || series.length < 2) return '';
  const W = 520;
  const H = 138;
  const padL = 46;
  const padR = 10;
  const padT = 12;
  const padB = 20;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const maxUsed = Math.max(...series.map((s) => s.usedTokens || 0), 1);
  const warnVal = maxTokens > 0 ? maxTokens * (warnPct / 100) : 0;
  const yMax = maxTokens > 0 && maxUsed >= maxTokens * 0.55 ? maxTokens : Math.max(maxUsed * 1.18, 1000);

  const grid = [0, 0.5, 1]
    .map((f) => {
      const y = padT + plotH * (1 - f);
      return `<line class="chart-grid" x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}"/><text class="chart-axis" x="${padL - 7}" y="${(y + 3.5).toFixed(1)}" text-anchor="end">${fmtTokens(yMax * f)}</text>`;
    })
    .join('');

  const warnLine =
    warnVal > 0 && warnVal <= yMax
      ? `<line class="chart-ref chart-ref-warn" x1="${padL}" y1="${(padT + plotH * (1 - warnVal / yMax)).toFixed(1)}" x2="${W - padR}" y2="${(padT + plotH * (1 - warnVal / yMax)).toFixed(1)}"/>`
      : '';

  const pts = series.map((s, i) => ({
    s,
    i,
    x: padL + (i / (series.length - 1)) * plotW,
    y: padT + plotH * (1 - Math.min(1, (s.usedTokens || 0) / yMax)),
  }));
  const lineD = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const areaD = `${lineD} L${pts[pts.length - 1].x.toFixed(1)},${(padT + plotH).toFixed(1)} L${pts[0].x.toFixed(1)},${(padT + plotH).toFixed(1)} Z`;
  const step = Math.max(1, Math.ceil(pts.length / 6));

  const dots = pts
    .map((p) => {
      const pct = maxTokens > 0 ? ` (${((p.s.usedTokens / maxTokens) * 100).toFixed(1)}%)` : '';
      const tip = `Req #${p.s.idx}\nContext: ${fmtTokens(p.s.usedTokens)}${pct}${p.s.cacheHitPercent != null ? `\nCache Hit: ${p.s.cacheHitPercent}%` : ''}`;
      const showLbl = p.i === 0 || p.i === pts.length - 1 || p.i % step === 0;
      return `<circle class="chart-dot ${p.s.error ? 'chart-dot-err' : ''}" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${pts.length > 25 ? 2.5 : 3.2}" data-tip="${escHtml(tip)}"/>${showLbl ? `<text class="chart-axis" x="${p.x.toFixed(1)}" y="${H - 4}" text-anchor="middle">#${p.s.idx}</text>` : ''}`;
    })
    .join('');

  return `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Session context trend"><defs><linearGradient id="sl-grad-ctx" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="var(--accent)" stop-opacity="0.22"/><stop offset="100%" stop-color="var(--accent)" stop-opacity="0.01"/></linearGradient></defs>${grid}${warnLine}<path d="${areaD}" fill="url(#sl-grad-ctx)"/><path class="chart-line" d="${lineD}"/>${dots}</svg>`;
}

export function renderSessionTurnsChart(turns: TurnSummary[]): string {
  if (!Array.isArray(turns) || !turns.length) return '';
  const slice = turns.slice(-24);
  const W = 520;
  const H = 138;
  const padL = 46;
  const padR = 10;
  const padT = 12;
  const padB = 20;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const maxTok = Math.max(...slice.map((t) => t.totalTokens || 0), 1);
  const slotW = plotW / slice.length;
  const barW = Math.max(6, Math.min(26, slotW * 0.62));
  const step = slice.length <= 10 ? 1 : slice.length <= 18 ? 2 : 3;

  const grid = [0, 0.5, 1]
    .map((f) => {
      const y = padT + plotH * (1 - f);
      return `<line class="chart-grid" x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}"/><text class="chart-axis" x="${padL - 7}" y="${(y + 3.5).toFixed(1)}" text-anchor="end">${fmtTokens(maxTok * f)}</text>`;
    })
    .join('');

  const bars = slice
    .map((t, idx) => {
      const x = padL + idx * slotW + (slotW - barW) / 2;
      const tot = t.totalTokens || 0;
      const barH = Math.max(tot > 0 ? 2 : 0, (tot / maxTok) * plotH);
      const lbl =
        idx % step === 0 || idx === slice.length - 1
          ? `<text class="chart-axis" x="${(x + barW / 2).toFixed(1)}" y="${H - 4}" text-anchor="middle">#${t.turnNumber}</text>`
          : '';
      if (!barH) return lbl;
      const hC = barH * (t.cacheReadTokens / tot);
      const hI = barH * (t.inputTokens / tot);
      const hO = Math.max(0, barH - hC - hI);
      const base = padT + plotH;
      const tip = `Turn #${t.turnNumber}\n${fmtTokens(tot)} tok${t.costUsd != null ? ` · ${fmtCost(t.costUsd)}` : ''}\nCache ${fmtTokens(t.cacheReadTokens)} · In ${fmtTokens(t.inputTokens)} · Out ${fmtTokens(t.outputTokens)}`;
      return `<g class="chart-bar-group" data-tip="${escHtml(tip)}">${hC > 0 ? `<rect class="seg-fill-cache" x="${x.toFixed(1)}" y="${(base - hC).toFixed(1)}" width="${barW.toFixed(1)}" height="${hC.toFixed(1)}"/>` : ''}${hI > 0 ? `<rect class="seg-fill-input" x="${x.toFixed(1)}" y="${(base - hC - hI).toFixed(1)}" width="${barW.toFixed(1)}" height="${hI.toFixed(1)}"/>` : ''}${hO > 0 ? `<rect class="seg-fill-output" x="${x.toFixed(1)}" y="${(base - hC - hI - hO).toFixed(1)}" width="${barW.toFixed(1)}" height="${hO.toFixed(1)}" rx="1.5"/>` : ''}</g>${lbl}`;
    })
    .join('');

  return `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Per-turn token chart">${grid}${bars}</svg><div class="chart-legend"><span class="legend-item"><i class="dot dot-cache"></i>Cache</span><span class="legend-item"><i class="dot dot-input"></i>Input</span><span class="legend-item"><i class="dot dot-output"></i>Output</span></div>`;
}

export function renderSessionSpeedChart(series: SessionSeriesPoint[]): string {
  const valid = (series || []).filter((s) => Number.isFinite(s.tps) && (s.tps as number) > 0);
  if (valid.length < 2) return '';
  const W = 520;
  const H = 138;
  const padL = 46;
  const padR = 10;
  const padT = 12;
  const padB = 20;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const maxTps = Math.max(...valid.map((s) => s.tps as number), 10);
  const avgTps = valid.reduce((a, s) => a + (s.tps as number), 0) / valid.length;
  const yMax = maxTps * 1.15;

  const grid = [0, 0.5, 1]
    .map((f) => {
      const y = padT + plotH * (1 - f);
      return `<line class="chart-grid" x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}"/><text class="chart-axis" x="${padL - 7}" y="${(y + 3.5).toFixed(1)}" text-anchor="end">${Math.round(yMax * f)}</text>`;
    })
    .join('');

  const avgY = padT + plotH * (1 - avgTps / yMax);
  const pts = valid.map((s, i) => ({
    s,
    i,
    x: padL + (i / (valid.length - 1)) * plotW,
    y: padT + plotH * (1 - (s.tps as number) / yMax),
  }));
  const lineD = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const step = Math.max(1, Math.ceil(pts.length / 6));
  const dots = pts
    .map((p) => {
      const tip = `Req #${p.s.idx}\nSpeed: ${p.s.tps} t/s${p.s.ttftMs != null ? ` · TTFT ${fmtDuration(p.s.ttftMs)}` : ''}\nOutput: ${fmtTokens(p.s.outputTokens)} tok`;
      const showLbl = p.i === 0 || p.i === pts.length - 1 || p.i % step === 0;
      return `<circle class="chart-dot chart-dot-ok" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${pts.length > 25 ? 2.5 : 3.2}" data-tip="${escHtml(tip)}"/>${showLbl ? `<text class="chart-axis" x="${p.x.toFixed(1)}" y="${H - 4}" text-anchor="middle">#${p.s.idx}</text>` : ''}`;
    })
    .join('');

  return `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Session speed trend">${grid}<line class="chart-ref" x1="${padL}" y1="${avgY.toFixed(1)}" x2="${W - padR}" y2="${avgY.toFixed(1)}"/><path class="chart-line chart-line-ok" d="${lineD}"/>${dots}</svg>`;
}

export function renderModelStackBar(models: UsageModelRow[]): string {
  if (!Array.isArray(models) || !models.length) return '';
  const top5 = models.slice(0, 5);
  const restPct = models.slice(5).reduce((s, m) => s + m.sharePercent, 0);
  const restTok = models.slice(5).reduce((s, m) => s + m.tokens, 0);
  let html = top5
    .map(
      (m, i) =>
        `<div class="stack-seg" style="width:${Math.max(1, m.sharePercent)}%;background:${modelShade(i)}" data-tip="${escHtml(`${m.model}\n${m.sharePercent}% · ${fmtTokens(m.tokens)} tok`)}"></div>`
    )
    .join('');
  if (restTok > 0 || restPct > 0) {
    html += `<div class="stack-seg" style="width:${Math.max(1, restPct)}%;background:var(--line-strong)" data-tip="${escHtml(`Other\n${restPct.toFixed(1)}% · ${fmtTokens(restTok)} tok`)}"></div>`;
  }
  return `<div class="stack-bar" role="img" aria-label="Model share">${html}</div>`;
}
