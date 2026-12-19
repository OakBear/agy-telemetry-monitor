// Antigravity Telemetry Monitor Frontend (Zero-dependency ES Module)

const CTX_LIMIT_STORAGE_KEY = 'agy_telemetry_ctx_limit_k';
const QUOTA_INTERVAL_STORAGE_KEY = 'agy_telemetry_quota_interval_sec';
const DEFAULT_CUSTOM_LIMIT_K = 512;

const QUOTA_GROUP_COLORS = [
  '#3b82f6', // Gemini
  '#d97706', // Claude / GPT
  '#10b981',
  '#8b5cf6',
  '#ec4899',
];

function quotaColorForGroup(id, shortName, idx = 0) {
  const s = `${id || ''} ${shortName || ''}`.toLowerCase();
  if (s.includes('gemini')) return '#3b82f6';
  if (s.includes('claude') || s.includes('gpt') || s.includes('3p')) return '#d97706';
  return QUOTA_GROUP_COLORS[idx % QUOTA_GROUP_COLORS.length];
}

function fmtDurationShort(sec) {
  const s = Number(sec || 0);
  if (s <= 0) return '暂停';
  if (s < 60) return `${s}s`;
  if (s % 3600 === 0) return `${s / 3600}h`;
  return `${Math.round(s / 60)}m`;
}

function fmtBytes(n) {
  const v = Number(n || 0);
  if (v >= 1024 * 1024) return `${(v / (1024 * 1024)).toFixed(2)} MB`;
  if (v >= 1024) return `${(v / 1024).toFixed(1)} KB`;
  return `${v} B`;
}

const BREAKDOWN_META = [
  { key: 'userInput', label: '用户输入', color: '#3b82f6' },
  { key: 'assistant', label: '模型回复', color: '#8b5cf6' },
  { key: 'toolResults', label: '工具结果', color: '#14b8a6' },
  { key: 'systemTools', label: '系统工具', color: '#f59e0b' },
  { key: 'mcpTools', label: 'MCP工具', color: '#ec4899' },
  { key: 'systemPrompt', label: '系统提示', color: '#64748b' },
  { key: 'userRules', label: '用户规则', color: '#10b981' },
  { key: 'skills', label: 'Skills', color: '#06b6d4' },
  { key: 'subagent', label: '子代理', color: '#f97316' },
  { key: 'checkpoint', label: '压缩摘要', color: '#eab308' },
];

const FAMILY_COLORS = {
  gemini: '#3b82f6',
  claude: '#d97706',
  gpt: '#10b981',
  other: '#8b5cf6',
};

function loadCustomContextLimitK() {
  try {
    const raw = window.localStorage.getItem(CTX_LIMIT_STORAGE_KEY);
    if (raw === null) return DEFAULT_CUSTOM_LIMIT_K;
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) return n;
  } catch {}
  return DEFAULT_CUSTOM_LIMIT_K;
}

function saveCustomContextLimitK(valK) {
  try {
    window.localStorage.setItem(CTX_LIMIT_STORAGE_KEY, String(valK));
  } catch {}
}

function getTodayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function getDaysAgoIso(days) {
  const d = new Date(Date.now() - days * 86400000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const state = {
  activeTab: 'overview',
  autoPoll: true,
  hostConversationId: (window.sidecar && window.sidecar.conversationId) || '',
  selectedConversationId: (window.sidecar && window.sidecar.conversationId) || '',
  customContextLimitK: loadCustomContextLimitK(),
  sparkMetric: 'contextUsed',
  callsFilter: 'all',
  callsSortKey: 'turn',
  callsSortDir: 'desc',
  liveData: null,
  preset: '7d',
  startDate: getDaysAgoIso(6),
  endDate: getTodayIso(),
  statsData: null,
  quotaData: null,
  selectedModel: null,
  detailTab: 'turns',
  detailPage: 1,
  modelDetail: null,
  quotaGroupFilter: 'gemini', // default: Gemini only
  quotaWindow: '5h',
  quotaRange: '24h',
  homeQuotaAxis: 'auto', // 'auto' | 'weekCycle'
  quotaHistory: null,
  quotaHistoryError: '',
  quotaCollector: null,
  quotaConfig: {
    enabled: true,
    passiveOnly: true,
    activeIntervalSec: 60,
    idleIntervalSec: 900,
    idleThresholdMin: 10,
    retentionDays: 14,
    recordOnChangeOnly: false,
  },
  quotaSettingsOpen: false,
  quotaNextRefreshAt: 0,
  hourlyMode: '24h',
  hourlyMetric: 'total',
  hourlyStats: null,
};

function apiFetch(url, options = { method: 'GET' }) {
  if (window.sidecar && typeof window.sidecar.fetch === 'function') {
    return window.sidecar.fetch(url, options);
  }
  return fetch(url, options);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtCompact(n) {
  const v = Number(n || 0);
  if (v >= 1_000_000_000) return `${(v / 1_000_000_000).toFixed(2)}B`;
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}K`;
  return String(Math.round(v));
}

function fmtAlwaysK(n, { wholeIfExact = false } = {}) {
  const v = Number(n || 0);
  if (v <= 0) return '0K';
  const k = v / 1000;
  if (wholeIfExact && Math.abs(k - Math.round(k)) < 0.05) return `${Math.round(k)}K`;
  if (k >= 100) return `${k.toFixed(1).replace(/\.0$/, '')}K`;
  return `${k.toFixed(1)}K`;
}

function fmtUsd(n) {
  const v = Number(n || 0);
  if (v <= 0) return '$0.00';
  if (v < 0.01) return `$${v.toFixed(4)}`;
  if (v < 1) return `$${v.toFixed(3)}`;
  return `$${v.toFixed(2)}`;
}

function fmtTime(ms) {
  if (!ms || !Number.isFinite(ms)) return '--:--:--';
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

function fmtResetCountdown(iso) {
  if (!iso) return '';
  const diff = Date.parse(iso) - Date.now();
  if (!Number.isFinite(diff) || diff <= 0) return '即将重置';
  const mins = Math.floor(diff / 60000);
  const days = Math.floor(mins / 1440);
  const hours = Math.floor((mins % 1440) / 60);
  const remMins = mins % 60;
  if (days > 0) return `${days}天${hours}时`;
  if (hours > 0) return `${hours}时${remMins}分`;
  return `${remMins}分`;
}

function resolveEffectiveLimit(nativeLimit) {
  return nativeLimit > 0 ? nativeLimit : 512000;
}

function colorForContextPct(pct) {
  if (pct >= 85) return 'var(--danger)';
  if (pct >= 65) return 'var(--warn)';
  return 'var(--accent)';
}

function colorForQuotaPct(pct) {
  if (pct <= 15) return 'var(--danger)';
  if (pct <= 35) return 'var(--warn)';
  return 'var(--ok)';
}

function showToast(msg) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => { el.hidden = true; }, 2200);
}

/* ==================== RENDER: OVERVIEW (ULTRA-CLEAN HOME) ==================== */

function renderConversationSelect(data) {
  const sel = document.getElementById('convo-select');
  const followBtn = document.getElementById('btn-follow-host');
  const convos = data.conversations || [];
  const activeId = data.conversationId || state.selectedConversationId;

  const optsHtml = convos.map((c) => {
    const label = `${c.title || c.conversationId.slice(0, 8)}${c.projectName ? ` · ${c.projectName}` : ''}`;
    const selected = c.conversationId === activeId ? 'selected' : '';
    return `<option value="${escapeHtml(c.conversationId)}" ${selected}>${escapeHtml(label)}</option>`;
  }).join('');

  if (sel.innerHTML !== optsHtml) sel.innerHTML = optsHtml;
  if (activeId) sel.value = activeId;

  const showFollow = Boolean(state.hostConversationId && activeId && state.hostConversationId !== activeId);
  followBtn.hidden = !showFollow;
}

function renderContextBreakdown(bd) {
  const card = document.getElementById('breakdown-card');
  const totalEl = document.getElementById('breakdown-total');
  const barEl = document.getElementById('breakdown-bar');
  const legendEl = document.getElementById('breakdown-legend');

  if (!bd || !bd.channels || bd.totalTokens <= 0) {
    card.hidden = true;
    return;
  }
  card.hidden = false;
  const total = bd.totalTokens;
  totalEl.textContent = fmtAlwaysK(total);

  const items = BREAKDOWN_META
    .map((m) => ({ ...m, tokens: Number(bd.channels[m.key] || 0) }))
    .filter((x) => x.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens);

  barEl.innerHTML = items.map((x) => {
    const pct = Math.max(0.8, (x.tokens / total) * 100);
    return `<div class="seg-slice" style="width:${pct.toFixed(2)}%;background:${x.color}" title="${escapeHtml(x.label)}: ${fmtAlwaysK(x.tokens)} (${((x.tokens / total) * 100).toFixed(1)}%)"></div>`;
  }).join('');

  legendEl.innerHTML = items.map((x) => {
    const pct = ((x.tokens / total) * 100).toFixed(0);
    return `<span class="seg-item" title="${escapeHtml(x.label)} ${x.tokens.toLocaleString()} tok"><span class="seg-dot" style="background:${x.color}"></span>${escapeHtml(x.label)} <b>${fmtAlwaysK(x.tokens)}</b> (${pct}%)</span>`;
  }).join('');
}

function renderQuotaChipStrip(containerEl, quota) {
  if (!containerEl) return;
  let pools = quota?.groups || quota?.pools || [];
  if (state.quotaGroupFilter === 'gemini') {
    const gOnly = pools.filter((p) => /gemini/i.test(`${p.id || ''} ${p.shortName || ''} ${p.displayName || ''}`));
    if (gOnly.length > 0) pools = gOnly;
  }
  if (!pools.length) {
    containerEl.innerHTML = `<span class="muted-xs">${escapeHtml(quota?.error || '读取额度中…')}</span>`;
    return;
  }
  const metaByGroup = new Map();
  for (const m of state.quotaHistory?.seriesMeta || []) {
    metaByGroup.set(m.id, m);
  }
  containerEl.innerHTML = pools.slice(0, 4).map((p, idx) => {
    const gm = metaByGroup.get(p.id);
    const col = quotaColorForGroup(p.id, p.shortName || p.displayName, idx);
    const w5 = p.fiveHour || p.shortWindow || null;
    const wk = p.weekly || p.longWindow || null;
    const parts = [];
    if (w5) {
      const pct = Number(w5.remainingPercent ?? w5.percentRemaining ?? 0);
      const reset = w5.resetTime ? ` ${fmtResetCountdown(w5.resetTime)}` : '';
      const d = gm?.deltaFiveHour;
      const dHtml = d !== null && d !== undefined && Math.abs(d) >= 0.1
        ? ` <span class="${d < 0 ? 'warn' : 'ok'}">${d > 0 ? '+' : ''}${d}%</span>` : '';
      parts.push(`5h <b>${pct.toFixed(1).replace(/\.0$/, '')}%</b>${dHtml}${reset ? ` (${escapeHtml(reset.trim())})` : ''}`);
    }
    if (wk) {
      const pct = Number(wk.remainingPercent ?? wk.percentRemaining ?? 0);
      parts.push(`周 <b>${pct.toFixed(1).replace(/\.0$/, '')}%</b>`);
    }
    return `
      <span class="q-chip" title="${escapeHtml(p.modelsSummary || p.displayName || '')}">
        <span class="seg-dot" style="background:${col};border-radius:50%;"></span>
        <span class="q-chip-name">${escapeHtml(p.shortName || p.displayName || 'Pool')}</span>
        <span>${parts.join(' · ')}</span>
      </span>
    `;
  }).join('');
}

function renderHomeQuota(quota) {
  renderQuotaChipStrip(document.getElementById('home-quota-chips'), quota);
  if (state.quotaHistory) {
    renderQuotaTrendInto({
      chartEl: document.getElementById('home-quota-trend-chart'),
      legendEl: document.getElementById('home-quota-trend-legend'),
      ttEl: document.getElementById('home-quota-trend-tooltip'),
      history: state.quotaHistory,
      compact: true,
      weekCycle: state.homeQuotaAxis === 'weekCycle',
    });
  } else {
    const chartEl = document.getElementById('home-quota-trend-chart');
    if (chartEl && !chartEl.innerHTML) {
      chartEl.innerHTML = '<div class="muted-xs" style="text-align:center;padding:36px 8px;">加载额度走势…</div>';
    }
  }
}

function renderHomeCacheTrend(turns) {
  const chartEl = document.getElementById('home-cache-trend-chart');
  const metaEl = document.getElementById('home-cache-trend-meta');
  const ttEl = document.getElementById('home-cache-trend-tooltip');
  if (!chartEl) return;
  if (ttEl) ttEl.hidden = true;

  const valid = (turns || []).filter((t) => !t.compacted && Number.isFinite(Number(t.cacheHitRate)));
  if (valid.length === 0) {
    if (metaEl) metaEl.textContent = '--';
    chartEl.innerHTML = '<div class="muted-xs" style="text-align:center;padding:32px 8px;">暂无轮次命中率数据</div>';
    return;
  }

  const vals = valid.map((t) => Math.max(0, Math.min(100, Number(t.cacheHitRate || 0))));
  const latest = vals[vals.length - 1];
  const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
  if (metaEl) {
    const cls = latest >= 70 ? 'ok' : (latest < 50 ? 'warn' : '');
    metaEl.innerHTML = `最新 <b class="${cls}">${latest.toFixed(1)}%</b> · 均 ${avg.toFixed(1)}%`;
  }

  const w = 360;
  const h = 98;
  const padL = 30;
  const padR = 8;
  const padT = 8;
  const padB = 18;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const xAt = (i) => (valid.length === 1 ? padL + plotW / 2 : padL + (i / (valid.length - 1)) * plotW);
  const yAt = (pct) => padT + (1 - pct / 100) * plotH;

  const gridHtml = [0, 50, 70, 100].map((tick) => {
    const y = yAt(tick);
    const isRef = tick === 70;
    return `
      <line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" stroke="${isRef ? 'var(--ok)' : 'var(--border-col)'}" stroke-width="${isRef ? '0.8' : '0.6'}" ${tick > 0 && tick < 100 ? 'stroke-dasharray="3,3"' : ''} opacity="${isRef ? '0.55' : '1'}" />
      ${isRef ? '' : `<text x="${padL - 4}" y="${(y + 3).toFixed(1)}" text-anchor="end" fill="var(--muted-fg)" font-size="8" font-family="var(--mono)">${tick}%</text>`}
    `;
  }).join('');

  const xTicks = valid.length === 1
    ? [{ idx: 0, anchor: 'middle' }]
    : [{ idx: 0, anchor: 'start' }, { idx: valid.length - 1, anchor: 'end' }];
  const xAxisHtml = xTicks.map((t) => {
    const row = valid[t.idx];
    return `<text x="${xAt(t.idx).toFixed(1)}" y="${h - 4}" text-anchor="${t.anchor}" fill="var(--muted-fg)" font-size="8" font-family="var(--mono)">#${row.turn} ${escapeHtml(fmtTime(row.timestampMs).slice(0, 5))}</text>`;
  }).join('');

  const strokeCol = latest >= 70 ? 'var(--ok)' : (latest < 50 ? 'var(--warn)' : 'var(--accent)');
  let pathSvg = '';
  if (valid.length === 1) {
    pathSvg = `<circle cx="${xAt(0).toFixed(1)}" cy="${yAt(vals[0]).toFixed(1)}" r="3.4" fill="${strokeCol}" />`;
  } else {
    const pts = vals.map((v, i) => `${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`);
    const area = `${xAt(0).toFixed(1)},${(padT + plotH).toFixed(1)} ${pts.join(' ')} ${xAt(vals.length - 1).toFixed(1)},${(padT + plotH).toFixed(1)}`;
    pathSvg = `
      <polygon points="${area}" fill="${strokeCol}" opacity="0.12" />
      <polyline points="${pts.join(' ')}" fill="none" stroke="${strokeCol}" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" />
      <circle cx="${xAt(vals.length - 1).toFixed(1)}" cy="${yAt(latest).toFixed(1)}" r="2.8" fill="${strokeCol}" stroke="var(--bg)" stroke-width="1" />
    `;
  }

  chartEl.innerHTML = `
    <svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}">
      ${gridHtml}
      ${xAxisHtml}
      ${pathSvg}
      <line id="hc-hover-line" x1="0" y1="${padT}" x2="0" y2="${padT + plotH}" stroke="var(--muted-fg)" stroke-width="0.9" stroke-dasharray="2,2" visibility="hidden" />
      <rect id="hc-hover-area" x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="transparent" style="cursor:crosshair" />
    </svg>
  `;

  const svg = chartEl.querySelector('svg');
  const hoverArea = chartEl.querySelector('#hc-hover-area');
  const hoverLine = chartEl.querySelector('#hc-hover-line');
  if (svg && hoverArea && ttEl) {
    hoverArea.addEventListener('mousemove', (ev) => {
      const rect = svg.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const scale = Math.min(rect.width / w, rect.height / h);
      const offsetX = (rect.width - w * scale) / 2;
      const svgX = (ev.clientX - rect.left - offsetX) / scale;
      const ratio = Math.max(0, Math.min(1, (svgX - padL) / plotW));
      const idx = valid.length === 1 ? 0 : Math.round(ratio * (valid.length - 1));
      const row = valid[idx];
      const lx = xAt(idx);
      const pxX = offsetX + lx * scale;
      if (hoverLine) {
        hoverLine.setAttribute('x1', lx.toFixed(1));
        hoverLine.setAttribute('x2', lx.toFixed(1));
        hoverLine.setAttribute('visibility', 'visible');
      }
      ttEl.innerHTML = `
        <div class="tt-title">#${row.turn} · ${escapeHtml(fmtTime(row.timestampMs))}</div>
        <div class="tt-row"><span class="tt-lbl">缓存命中</span><b>${Number(row.cacheHitRate || 0).toFixed(1)}%</b></div>
        <div class="tt-row"><span class="tt-lbl">上下文</span><b>${fmtAlwaysK(row.contextUsed)}</b></div>
      `;
      ttEl.hidden = false;
      const onRight = ratio < 0.55;
      ttEl.style.left = onRight ? `${Math.min(rect.width - 140, pxX + 10)}px` : 'auto';
      ttEl.style.right = onRight ? 'auto' : `${Math.max(8, rect.width - pxX + 10)}px`;
    });
    hoverArea.addEventListener('mouseleave', () => {
      ttEl.hidden = true;
      if (hoverLine) hoverLine.setAttribute('visibility', 'hidden');
    });
  }
}

function renderOverview(data) {
  renderConversationSelect(data);
  const tel = data.telemetry;
  const modelPill = document.getElementById('active-model-pill');
  modelPill.textContent = tel?.activeModel && tel.activeModel !== 'Unknown' ? tel.activeModel : 'Antigravity';

  const emptyEl = document.getElementById('live-empty');
  const bodyEl = document.getElementById('live-body');

  if (!tel || !tel.latest) {
    emptyEl.hidden = false;
    bodyEl.hidden = true;
    return;
  }
  emptyEl.hidden = true;
  bodyEl.hidden = false;

  const latest = tel.latest;
  const effLimit = resolveEffectiveLimit(latest.contextLimit);
  const pct = effLimit > 0 ? Math.min(100, (latest.contextUsed / effLimit) * 100) : 0;
  const peakUsed = Math.max(latest.contextUsed, ...((tel.turns || []).map((t) => t.contextUsed || 0)));
  const remaining = Math.max(0, effLimit - latest.contextUsed);

  // 1. Compact Context Window
  document.getElementById('ctx-used-k').textContent = fmtAlwaysK(latest.contextUsed);
  document.getElementById('ctx-limit-k').textContent = fmtAlwaysK(effLimit, { wholeIfExact: true });
  const pctBadge = document.getElementById('ctx-pct-badge');
  pctBadge.textContent = `${pct.toFixed(1)}%`;
  pctBadge.style.color = colorForContextPct(pct);

  const barFill = document.getElementById('ctx-bar-fill');
  barFill.style.width = `${pct.toFixed(1)}%`;
  barFill.style.background = colorForContextPct(pct);

  const peakRemEl = document.getElementById('ctx-peak-rem');
  if (peakRemEl) {
    peakRemEl.textContent = `峰 ${fmtAlwaysK(peakUsed)} · 余 ${fmtAlwaysK(remaining)}`;
  }
  document.getElementById('ctx-compacted-tag').hidden = !latest.compacted;

  // 2. Quota Trend Chart
  renderHomeQuota(data.quota);

  // 3. Recent Steps (last 6 steps with HH:MM:SS)
  const recent = [...(tel.turns || [])].reverse().slice(0, 6);
  const tbody = document.getElementById('home-turns-tbody');
  tbody.innerHTML = recent.map((t) => {
    const cls = t.compacted ? 'row-compact' : (t.ttftSec > 5 ? 'row-slow' : '');
    return `
      <tr class="${cls}">
        <td>${t.compacted ? '⚡' : `#${t.turn}`}</td>
        <td>${fmtTime(t.timestampMs)}</td>
        <td>${fmtAlwaysK(t.contextUsed)}</td>
        <td class="${t.cacheHitRate >= 70 ? 'ok' : (t.cacheHitRate > 0 && t.cacheHitRate < 50 ? 'warn' : '')}">${t.compacted ? '压缩' : `${t.cacheHitRate}%`}</td>
        <td>${t.overallTokPerSec > 0 ? t.overallTokPerSec : '--'}</td>
        <td>${t.ttftSec > 0 ? `${t.ttftSec}s` : '--'}</td>
      </tr>
    `;
  }).join('') || '<tr><td colspan="6" style="text-align:center;color:var(--muted-fg)">暂无步骤记录</td></tr>';

  // 4. Cache Hit Rate Trend (below Recent Steps, above Context Breakdown)
  renderHomeCacheTrend(tel.turns || []);

  // 5. Context Breakdown (bottom)
  renderContextBreakdown(tel.contextBreakdown);
}

/* ==================== RENDER: CALLS & DIAGNOSTICS TAB ==================== */

function renderSparkChart(turns) {
  const box = document.getElementById('spark-chart');
  const valid = (turns || []).filter((t) => !t.compacted);
  if (valid.length < 2) {
    box.innerHTML = '<div class="muted-xs" style="text-align:center;padding-top:34px;">至少需要 2 轮数据以绘制趋势</div>';
    return;
  }
  const metric = state.sparkMetric;
  const vals = valid.map((t) => Number(t[metric] || 0));
  const maxV = Math.max(...vals, 1);
  const w = 320;
  const h = 86;
  const padX = 6;
  const padY = 10;
  const stepX = (w - padX * 2) / Math.max(1, valid.length - 1);

  const pts = vals.map((v, i) => {
    const x = padX + i * stepX;
    const y = h - padY - (v / maxV) * (h - padY * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const areaPts = `${padX},${h - padY} ${pts.join(' ')} ${(padX + (valid.length - 1) * stepX).toFixed(1)},${h - padY}`;
  const lastVal = vals[vals.length - 1];
  const lastLabel =
    metric === 'contextUsed' ? fmtAlwaysK(lastVal)
      : metric === 'cacheHitRate' ? `${lastVal}%`
        : metric === 'ttftSec' ? `${lastVal}s`
          : `${lastVal} tok/s`;

  box.innerHTML = `
    <svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" preserveAspectRatio="none">
      <polygon points="${areaPts}" fill="var(--accent)" opacity="0.14" />
      <polyline points="${pts.join(' ')}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
      <text x="${w - 6}" y="13" text-anchor="end" fill="var(--muted-fg)" font-size="10" font-family="var(--mono)">最新: ${escapeHtml(lastLabel)}</text>
    </svg>
  `;
}

function renderCallsTab(data) {
  const tel = data?.telemetry;
  if (!tel) return;
  const latest = tel.latest || {};
  const cum = tel.cumulative || {};
  const effLimit = resolveEffectiveLimit(latest.contextLimit);

  document.getElementById('calls-speed').textContent = latest.overallTokPerSec > 0 ? `${latest.overallTokPerSec} tok/s` : '--';
  document.getElementById('calls-stream').textContent = `流式 ${latest.streamTokPerSec > 0 ? latest.streamTokPerSec : '--'} tok/s`;
  document.getElementById('calls-ttft').textContent = cum.avgTtftSec > 0 ? `${cum.avgTtftSec}s` : '--';
  document.getElementById('calls-turns').textContent = `${cum.turns || 0} 轮 · ${cum.compactions || 0} 压缩`;
  document.getElementById('calls-cost').textContent = fmtUsd(cum.costUsd);
  document.getElementById('calls-saved').textContent = `缓存省 ${fmtUsd(cum.cacheSavedUsd)}`;
  document.getElementById('calls-total-tok').textContent = fmtCompact(cum.totalTokens || 0);
  document.getElementById('calls-think').textContent = `思考 ${fmtCompact(cum.thinkingTokens || 0)}`;

  renderSparkChart(tel.turns || []);

  // Filter
  let rows = [...(tel.turns || [])];
  if (state.callsFilter === 'slow') rows = rows.filter((t) => !t.compacted && t.ttftSec > 5);
  else if (state.callsFilter === 'lowcache') rows = rows.filter((t) => !t.compacted && t.cacheHitRate < 50);
  else if (state.callsFilter === 'highctx') rows = rows.filter((t) => !t.compacted && effLimit > 0 && (t.contextUsed / effLimit) >= 0.6);
  else if (state.callsFilter === 'compact') rows = rows.filter((t) => t.compacted);

  // Sort
  const key = state.callsSortKey;
  const dir = state.callsSortDir === 'asc' ? 1 : -1;
  rows.sort((a, b) => (Number(a[key] || 0) - Number(b[key] || 0)) * dir);

  document.getElementById('calls-filter-count').textContent = `${rows.length} / ${(tel.turns || []).length} 条`;

  document.querySelectorAll('#tab-calls th[data-sort]').forEach((th) => {
    th.classList.toggle('sorted', th.dataset.sort === state.callsSortKey);
  });

  const tbody = document.getElementById('calls-turns-tbody');
  tbody.innerHTML = rows.map((t) => {
    const cls = t.compacted ? 'row-compact' : (t.ttftSec > 5 ? 'row-slow' : '');
    const outTitle = t.thinkingTokens > 0 ? `思考 ${t.thinkingTokens} / 可见 ${t.visibleOutTokens}` : '';
    return `
      <tr class="${cls}">
        <td>${t.compacted ? '⚡' : `#${t.turn}`}</td>
        <td>${fmtTime(t.timestampMs)}</td>
        <td>${fmtAlwaysK(t.contextUsed)}</td>
        <td class="${t.cacheHitRate >= 70 ? 'ok' : (t.cacheHitRate > 0 && t.cacheHitRate < 50 ? 'warn' : '')}">${t.compacted ? '压缩' : `${t.cacheHitRate}%`}</td>
        <td>${t.overallTokPerSec > 0 ? t.overallTokPerSec : '--'}</td>
        <td>${t.ttftSec > 0 ? `${t.ttftSec}s` : '--'}</td>
        <td title="${escapeHtml(outTitle)}">${fmtCompact(t.outputTokens)}</td>
        <td>${t.costUsd > 0 ? fmtUsd(t.costUsd) : '--'}</td>
      </tr>
    `;
  }).join('') || '<tr><td colspan="8" style="text-align:center;color:var(--muted-fg)">当前筛选无匹配记录</td></tr>';
}

/* ==================== RENDER: ANALYTICS TAB ==================== */

function renderAnalytics(stats) {
  if (!stats) return;
  const s = stats.summary || {};
  document.getElementById('kpi-total-tokens').textContent = fmtCompact(s.totalTokens || 0);
  document.getElementById('kpi-convos').textContent = `${s.conversations || 0} 会话`;
  document.getElementById('kpi-cache-rate').textContent = `${Number(s.cacheHitRate || 0).toFixed(1)}%`;
  document.getElementById('kpi-cache-read').textContent = `读 ${fmtCompact(s.cacheReadTokens || 0)}`;
  document.getElementById('kpi-cost-usd').textContent = fmtUsd(s.costUsd || 0);
  document.getElementById('kpi-saved-usd').textContent = `缓存省 ${fmtUsd(s.cacheSavedUsd || 0)}`;
  document.getElementById('kpi-turns').textContent = String(s.turns || 0);
  document.getElementById('kpi-sub-split').textContent = `主 ${s.rootTurns || 0} / 子 ${s.subagentTurns || 0}`;

  // Trend chart
  const buckets = stats.trend?.buckets || [];
  document.getElementById('trend-title').textContent = stats.trend?.granularity === 'hour' ? '按小时消耗趋势' : '按日消耗趋势';
  document.getElementById('trend-range-label').textContent = `${stats.range?.startDate || ''} ~ ${stats.range?.endDate || ''}`;
  const maxB = Math.max(...buckets.map((b) => b.totalTokens || 0), 1);
  const trendEl = document.getElementById('trend-chart');
  const showEvery = buckets.length > 14 ? Math.ceil(buckets.length / 7) : 1;
  trendEl.innerHTML = buckets.map((b, idx) => {
    const hPct = Math.max(2, ((b.totalTokens || 0) / maxB) * 100);
    const lbl = idx % showEvery === 0 ? b.label : '';
    return `
      <div class="trend-col" title="${escapeHtml(b.key)}: ${fmtCompact(b.totalTokens)} tok · 缓存 ${b.cacheHitRate}% · ${b.turns} 轮">
        <div class="trend-bar-wrap">
          <div class="trend-bar" style="height:${hPct.toFixed(1)}%"></div>
        </div>
        <span class="trend-lbl">${escapeHtml(lbl)}</span>
      </div>
    `;
  }).join('') || '<div class="muted-xs">暂无趋势数据</div>';

  // Models
  const modelEl = document.getElementById('model-list');
  modelEl.innerHTML = (stats.byModel || []).map((m) => {
    const col = FAMILY_COLORS[m.family] || FAMILY_COLORS.other;
    return `
      <div class="bar-row clickable" data-model="${escapeHtml(m.model)}">
        <div class="bar-row-top">
          <span class="bar-name">${escapeHtml(m.label)}</span>
          <span class="bar-val">${fmtCompact(m.totalTokens)} · ${fmtUsd(m.costUsd)} · 缓存 ${m.cacheHitRate}%</span>
        </div>
        <div class="bar-track">
          <div class="bar-fill" style="width:${Math.max(2, m.sharePercent)}%;background:${col}"></div>
        </div>
      </div>
    `;
  }).join('') || '<div class="muted-xs">暂无模型记录</div>';

  // Workspaces
  const wsEl = document.getElementById('workspace-list');
  wsEl.innerHTML = (stats.byWorkspace || []).map((w) => `
    <div class="bar-row">
      <div class="bar-row-top">
        <span class="bar-name">${escapeHtml(w.workspace)}</span>
        <span class="bar-val">${fmtCompact(w.totalTokens)} · ${fmtUsd(w.costUsd)} · ${w.conversations} 会话</span>
      </div>
      <div class="bar-track">
        <div class="bar-fill" style="width:${Math.max(2, w.sharePercent)}%;background:var(--teal)"></div>
      </div>
    </div>
  `).join('') || '<div class="muted-xs">暂无工作区数据</div>';

  // Top Conversations
  const convoEl = document.getElementById('convo-rank-list');
  convoEl.innerHTML = (stats.topConversations || []).map((c) => `
    <div class="rank-item" data-cid="${escapeHtml(c.conversationId)}">
      <div class="rank-left">
        <div class="rank-title">${escapeHtml(c.title)}</div>
        <div class="rank-sub">${escapeHtml(c.primaryModel)} · ${c.turns}轮 · 缓存 ${c.cacheHitRate}%</div>
      </div>
      <div class="rank-right">
        <div>${fmtCompact(c.totalTokens)}</div>
        <div class="muted-xs">${fmtUsd(c.costUsd)}</div>
      </div>
    </div>
  `).join('') || '<div class="muted-xs">暂无会话数据</div>';

  // Top Tools
  document.getElementById('tool-total-label').textContent = `共 ${s.toolCalls || 0} 次`;
  const toolEl = document.getElementById('tool-list');
  toolEl.innerHTML = (stats.topTools || []).map((t) => `
    <div class="bar-row">
      <div class="bar-row-top">
        <span class="bar-name">${escapeHtml(t.name)}</span>
        <span class="bar-val">${t.count} 次 (${t.sharePercent}%)</span>
      </div>
      <div class="bar-track">
        <div class="bar-fill" style="width:${Math.max(2, t.sharePercent)}%;background:var(--purple)"></div>
      </div>
    </div>
  `).join('') || '<div class="muted-xs">暂无工具调用</div>';
}

function renderModelDetail(detail) {
  const card = document.getElementById('model-detail-card');
  if (!detail) { card.hidden = true; return; }
  card.hidden = false;
  document.getElementById('detail-model-title').textContent = `${detail.modelLabel} 明细`;
  const listEl = document.getElementById('detail-list');
  const items = detail.items || [];

  if (state.detailTab === 'turns') {
    listEl.innerHTML = items.map((it) => `
      <div class="rank-item" data-cid="${escapeHtml(it.conversationId)}">
        <div class="rank-left">
          <div class="rank-title">${escapeHtml(it.title)}</div>
          <div class="rank-sub">${fmtTime(it.tsMs)} · 读 ${fmtCompact(it.cacheReadTokens)} / 新 ${fmtCompact(it.inputTokens)} / 出 ${fmtCompact(it.outputTokens)}</div>
        </div>
        <div class="rank-right">${fmtCompact(it.totalTokens)}</div>
      </div>
    `).join('') || '<div class="muted-xs">无调用记录</div>';
  } else {
    listEl.innerHTML = items.map((it) => `
      <div class="rank-item" data-cid="${escapeHtml(it.conversationId)}">
        <div class="rank-left">
          <div class="rank-title">${escapeHtml(it.title)}</div>
          <div class="rank-sub">${it.turns} 轮 · 缓存 ${it.cacheHitRate}%</div>
        </div>
        <div class="rank-right">${fmtCompact(it.totalTokens)}</div>
      </div>
    `).join('') || '<div class="muted-xs">无会话记录</div>';
  }

  document.getElementById('detail-page-info').textContent = `${detail.page || 1} / ${detail.totalPages || 1}`;
  document.getElementById('btn-detail-prev').disabled = (detail.page || 1) <= 1;
  document.getElementById('btn-detail-next').disabled = (detail.page || 1) >= (detail.totalPages || 1);
}

/* ==================== RENDER: QUOTA TAB, TREND & HOURLY ==================== */

function fmtShortAxisTime(tsMs, range) {
  const d = new Date(tsMs);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (range === '7d' || range === '14d' || range === 'all') {
    return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${hh}:${mm}`;
  }
  return `${hh}:${mm}`;
}

function fmtDateTimeFull(tsMs) {
  if (!tsMs) return '--';
  const d = new Date(tsMs);
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

function updateQuotaIntervalUI() {
  const col = state.quotaCollector;
  const cfg = col?.config || state.quotaConfig;
  state.quotaConfig = cfg;

  const badge = document.getElementById('quota-mode-badge');
  if (badge) {
    badge.classList.remove('idle', 'paused');
    if (!col) {
      badge.textContent = '⚠ 待重启后端';
      badge.classList.add('idle');
    } else {
      const mode = col.mode || (cfg.enabled ? 'active' : 'paused');
      const sec = col.currentIntervalSec ?? (mode === 'idle' ? cfg.idleIntervalSec : cfg.activeIntervalSec);
      const prefix = cfg.passiveOnly ? '被动' : '主动';
      if (mode === 'paused' || !cfg.enabled) {
        badge.textContent = '❚❚ 已暂停';
        badge.classList.add('paused');
      } else if (mode === 'idle') {
        badge.textContent = `○ ${prefix}·空闲 ${fmtDurationShort(sec)}`;
        badge.classList.add('idle');
      } else {
        badge.textContent = `● ${prefix}·活跃 ${fmtDurationShort(sec)}`;
      }
    }
  }

  // Sync settings controls
  const enabledEl = document.getElementById('qs-enabled');
  if (enabledEl) enabledEl.checked = Boolean(cfg.enabled);
  const passiveEl = document.getElementById('qs-passive-only');
  if (passiveEl) passiveEl.checked = cfg.passiveOnly !== false;
  const onChangeEl = document.getElementById('qs-on-change');
  if (onChangeEl) onChangeEl.checked = Boolean(cfg.recordOnChangeOnly);

  const syncTabs = (sel, val) => {
    document.querySelectorAll(`${sel} .seg-btn`).forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.val) === Number(val));
    });
  };
  syncTabs('#qs-active-tabs', cfg.activeIntervalSec);
  syncTabs('#qs-idle-tabs', cfg.idleIntervalSec);
  syncTabs('#qs-threshold-tabs', cfg.idleThresholdMin);
  syncTabs('#qs-retention-tabs', cfg.retentionDays);

  const stInfo = document.getElementById('qs-storage-info');
  if (stInfo) {
    const st = col?.storage || state.quotaHistory?.storage;
    if (st) {
      const srcLabel = col?.activitySource === 'conversation' ? '会话活动'
        : col?.activitySource === 'ui' ? '界面交互' : '无近期活动';
      stInfo.textContent =
        `本地文件：${st.historyFile} · 大小 ${fmtBytes(st.fileBytes)} · 采样 ${st.totalCount} 点 · 活动源：${srcLabel}`;
    } else {
      stInfo.textContent = '本地文件：等待后端初始化（重启 Antigravity 后启用新采集器）';
    }
  }

  updateQuotaCountdownUI();
}

function updateQuotaCountdownUI() {
  const el = document.getElementById('quota-countdown');
  if (!el) return;
  const col = state.quotaCollector;
  if (!col) {
    el.textContent = '后端未加载新接口';
    el.classList.add('paused');
    return;
  }
  const cfg = col.config || state.quotaConfig;
  if (!cfg.enabled || col.mode === 'paused' || (col.currentIntervalSec ?? 0) <= 0) {
    el.textContent = col.currentIntervalSec === 0 && col.mode === 'idle' ? '空闲暂停' : '手动模式';
    el.classList.add('paused');
    return;
  }
  if (cfg.passiveOnly) {
    el.textContent = `被动 · 最小间隔 ${fmtDurationShort(col.currentIntervalSec)}`;
    el.classList.remove('paused');
    return;
  }
  el.classList.remove('paused');
  const targetTs = col.nextPollAt || state.quotaNextRefreshAt;
  if (!targetTs) {
    el.textContent = `每 ${fmtDurationShort(col.currentIntervalSec)}`;
    return;
  }
  const rem = Math.max(0, Math.ceil((targetTs - Date.now()) / 1000));
  if (rem >= 120) el.textContent = `${Math.ceil(rem / 60)}m 后采样`;
  else el.textContent = `${rem}s 后采样`;
}

function renderQuotaTab(quota) {
  const chipEl = document.getElementById('quota-chip-strip');
  const metaEl = document.getElementById('quota-meta-line');
  const pools = quota?.groups || quota?.pools || [];

  const ts = quota?.updatedAt || quota?.fetchedAt;
  const count = state.quotaCollector?.historyCount ?? state.quotaHistory?.totalCount ?? 0;
  const metaParts = [];
  if (ts) metaParts.push(`最近同步：${fmtTime(ts)}`);
  if (count > 0) metaParts.push(`本地已存 ${count} 点`);
  if (state.quotaCollector?.lastError) metaParts.push(`⚠ ${state.quotaCollector.lastError}`);
  if (!state.quotaCollector) metaParts.push('提示：重启 Antigravity 后启用后台自动采样');
  metaEl.textContent = metaParts.join(' · ') || '通过本地 Language Server RPC 读取';

  if (!chipEl) return;
  if (!pools.length) {
    chipEl.innerHTML = `<span class="muted-xs">${escapeHtml(quota?.error || '暂未获取到额度数据')}</span>`;
    return;
  }

  const metaByGroup = new Map();
  for (const m of state.quotaHistory?.seriesMeta || []) {
    metaByGroup.set(m.id, m);
  }

  chipEl.innerHTML = pools.map((p, idx) => {
    const gm = metaByGroup.get(p.id);
    const col = quotaColorForGroup(p.id, p.shortName || p.displayName, idx);
    const w5 = p.fiveHour || p.shortWindow || null;
    const wk = p.weekly || p.longWindow || null;
    const parts = [];
    if (w5) {
      const pct = Number(w5.remainingPercent ?? w5.percentRemaining ?? 0);
      const reset = w5.resetTime ? ` ${fmtResetCountdown(w5.resetTime)}` : '';
      const d = gm?.deltaFiveHour;
      const dHtml = d !== null && d !== undefined && Math.abs(d) >= 0.1
        ? ` <span class="${d < 0 ? 'warn' : 'ok'}">${d > 0 ? '+' : ''}${d}%</span>` : '';
      parts.push(`5h <b>${pct.toFixed(1).replace(/\.0$/, '')}%</b>${dHtml}${reset ? ` (${escapeHtml(reset.trim())})` : ''}`);
    }
    if (wk) {
      const pct = Number(wk.remainingPercent ?? wk.percentRemaining ?? 0);
      const reset = wk.resetTime ? ` ${fmtResetCountdown(wk.resetTime)}` : '';
      parts.push(`周 <b>${pct.toFixed(1).replace(/\.0$/, '')}%</b>${reset ? ` (${escapeHtml(reset.trim())})` : ''}`);
    }
    return `
      <span class="q-chip" title="${escapeHtml(p.modelsSummary || p.displayName || '')}">
        <span class="seg-dot" style="background:${col};border-radius:50%;"></span>
        <span class="q-chip-name">${escapeHtml(p.shortName || p.displayName || 'Pool')}</span>
        <span>${parts.join(' · ')}</span>
      </span>
    `;
  }).join('');
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function resolveWeeklyCycleBounds(quota, history, preferGemini = true) {
  let resetIso = '';
  const groups = quota?.groups || [];
  const targetGroups = preferGemini
    ? [...groups.filter((g) => /gemini/i.test(`${g.id} ${g.shortName}`)), ...groups]
    : groups;
  for (const g of targetGroups) {
    if (g?.weekly?.resetTime) { resetIso = g.weekly.resetTime; break; }
  }
  if (!resetIso) {
    const metaList = history?.seriesMeta || [];
    const targetMeta = preferGemini
      ? [...metaList.filter((m) => /gemini/i.test(`${m.id} ${m.shortName}`)), ...metaList]
      : metaList;
    for (const m of targetMeta) {
      if (m?.latestWeeklyReset) { resetIso = m.latestWeeklyReset; break; }
    }
  }
  if (!resetIso && Array.isArray(history?.points)) {
    for (let i = history.points.length - 1; i >= 0 && !resetIso; i--) {
      for (const g of history.points[i].groups || []) {
        if (g?.weeklyReset && (!preferGemini || /gemini/i.test(`${g.id} ${g.shortName}`))) {
          resetIso = g.weeklyReset;
          break;
        }
      }
    }
  }

  const nowMs = Date.now();
  let cycleEnd = resetIso ? Date.parse(resetIso) : NaN;
  const hasExactReset = Number.isFinite(cycleEnd) && cycleEnd > nowMs - 1000 * 60 * 60;
  if (!hasExactReset) {
    cycleEnd = nowMs;
  }
  const cycleStart = cycleEnd - WEEK_MS;
  const idealAt = (ts) => Math.max(0, Math.min(100, (1 - (ts - cycleStart) / WEEK_MS) * 100));
  return { cycleStart, cycleEnd, hasExactReset, resetIso, idealAt };
}

function fmtMonthDay(tsMs) {
  const d = new Date(tsMs);
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function renderQuotaTrendChart(history) {
  renderQuotaTrendInto({
    chartEl: document.getElementById('quota-trend-chart'),
    legendEl: document.getElementById('quota-trend-legend'),
    ttEl: document.getElementById('quota-trend-tooltip'),
    history,
    compact: false,
    weekCycle: state.quotaRange === 'weekCycle',
  });
  renderQuotaTrendInto({
    chartEl: document.getElementById('home-quota-trend-chart'),
    legendEl: document.getElementById('home-quota-trend-legend'),
    ttEl: document.getElementById('home-quota-trend-tooltip'),
    history,
    compact: true,
    weekCycle: state.homeQuotaAxis === 'weekCycle',
  });
}

function renderQuotaTrendInto({ chartEl, legendEl, ttEl, history, compact = false, weekCycle = false }) {
  if (!chartEl || !legendEl) return;
  if (ttEl) ttEl.hidden = true;

  const allPoints = history?.points || [];
  if (allPoints.length === 0) {
    chartEl.innerHTML = `<div class="muted-xs" style="text-align:center;padding:${compact ? '36px' : '56px'} 8px;">正在积累额度采样点，请等待自动采样…</div>`;
    legendEl.innerHTML = '';
    return;
  }

  const cycle = weekCycle
    ? resolveWeeklyCycleBounds(state.quotaData, history, state.quotaGroupFilter === 'gemini')
    : null;
  const points = weekCycle
    ? allPoints.filter((p) => p.ts >= cycle.cycleStart && p.ts <= cycle.cycleEnd)
    : allPoints;

  // Build series list from history groups (default: Gemini only)
  const groupOrderAll = [];
  const groupSeen = new Set();
  for (const p of (points.length ? points : allPoints)) {
    for (const g of p.groups || []) {
      if (!groupSeen.has(g.id)) {
        groupSeen.add(g.id);
        groupOrderAll.push({ id: g.id, shortName: g.shortName || g.id });
      }
    }
  }
  let groupOrder = groupOrderAll;
  if (state.quotaGroupFilter === 'gemini') {
    const geminiOnly = groupOrderAll.filter((g) => /gemini/i.test(`${g.id} ${g.shortName}`));
    if (geminiOnly.length > 0) groupOrder = geminiOnly;
  }

  const mode = weekCycle ? 'weekly' : state.quotaWindow; // weekCycle always plots weekly vs 7-day pace
  const series = [];
  groupOrder.forEach((grp, idx) => {
    const color = quotaColorForGroup(grp.id, grp.shortName, idx);
    if (mode === '5h' || mode === 'both') {
      const vals = points.map((p) => {
        const found = (p.groups || []).find((g) => g.id === grp.id);
        return found && Number.isFinite(found.fiveHour) ? found.fiveHour : null;
      });
      if (vals.some((v) => v !== null)) {
        series.push({
          key: `${grp.id}:5h`,
          label: `${grp.shortName} 5h`,
          color,
          dashed: false,
          vals,
        });
      }
    }
    if (mode === 'weekly' || mode === 'both') {
      const vals = points.map((p) => {
        const found = (p.groups || []).find((g) => g.id === grp.id);
        return found && Number.isFinite(found.weekly) ? found.weekly : null;
      });
      if (vals.some((v) => v !== null)) {
        series.push({
          key: `${grp.id}:wk`,
          label: `${grp.shortName} 周`,
          color,
          dashed: mode === 'both',
          vals,
        });
      }
    }
  });

  if (series.length === 0 && !weekCycle) {
    chartEl.innerHTML = `<div class="muted-xs" style="text-align:center;padding:${compact ? '36px' : '56px'} 8px;">当前窗口暂无额度数据</div>`;
    legendEl.innerHTML = '';
    return;
  }

  const w = 360;
  const h = compact ? 114 : 162;
  const padL = 32;
  const padR = 10;
  const padT = compact ? 9 : 12;
  const padB = compact ? 18 : 22;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const minTs = weekCycle ? cycle.cycleStart : points[0].ts;
  const maxTs = weekCycle ? cycle.cycleEnd : (points.length > 1 ? points[points.length - 1].ts : minTs + 60000);
  const spanTs = Math.max(1000, maxTs - minTs);

  const xAt = (ts) => (
    !weekCycle && points.length === 1
      ? padL + plotW / 2
      : padL + Math.max(0, Math.min(1, (ts - minTs) / spanTs)) * plotW
  );
  const yAt = (pct) => padT + (1 - Math.max(0, Math.min(100, pct)) / 100) * plotH;

  // Gridlines at 0, 25, 50, 75, 100
  const gridHtml = [0, 25, 50, 75, 100].map((tick) => {
    const y = yAt(tick);
    return `
      <line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" stroke="var(--border-col)" stroke-width="0.7" ${tick > 0 && tick < 100 ? 'stroke-dasharray="3,3"' : ''} />
      <text x="${padL - 4}" y="${(y + 3).toFixed(1)}" text-anchor="end" fill="var(--muted-fg)" font-size="8.5" font-family="var(--mono)">${tick}%</text>
    `;
  }).join('');

  // Day gridlines & X-axis labels
  let dayGridHtml = '';
  let xTicks = [];
  if (weekCycle) {
    for (let d = 1; d < 7; d++) {
      const dx = xAt(cycle.cycleStart + d * 86400000);
      dayGridHtml += `<line x1="${dx.toFixed(1)}" y1="${padT}" x2="${dx.toFixed(1)}" y2="${(padT + plotH).toFixed(1)}" stroke="var(--border-col)" stroke-width="0.5" stroke-dasharray="2,3" opacity="0.7" />`;
    }
    xTicks = [
      { ts: cycle.cycleStart, anchor: 'start', text: fmtMonthDay(cycle.cycleStart) },
      { ts: cycle.cycleStart + 3.5 * 86400000, anchor: 'middle', text: fmtMonthDay(cycle.cycleStart + 3.5 * 86400000) },
      { ts: cycle.cycleEnd, anchor: 'end', text: fmtMonthDay(cycle.cycleEnd) },
    ];
  } else if (points.length === 1) {
    xTicks = [{ ts: minTs, anchor: 'middle', text: fmtShortAxisTime(minTs, history.range) }];
  } else {
    xTicks = [
      { ts: minTs, anchor: 'start', text: fmtShortAxisTime(minTs, history.range) },
      { ts: minTs + spanTs / 2, anchor: 'middle', text: fmtShortAxisTime(minTs + spanTs / 2, history.range) },
      { ts: maxTs, anchor: 'end', text: fmtShortAxisTime(maxTs, history.range) },
    ];
  }
  const xAxisHtml = xTicks.map((t) => `
    <text x="${xAt(t.ts).toFixed(1)}" y="${h - 5}" text-anchor="${t.anchor}" fill="var(--muted-fg)" font-size="8.5" font-family="var(--mono)">${escapeHtml(t.text)}</text>
  `).join('');

  // Standard 7-day uniform burn-rate dashed reference line (100% -> 0%)
  let idealLineHtml = '';
  let nowIdealPct = null;
  if (weekCycle) {
    const x0 = xAt(cycle.cycleStart);
    const y0 = yAt(100);
    const x1 = xAt(cycle.cycleEnd);
    const y1 = yAt(0);
    const nowClamped = Math.max(cycle.cycleStart, Math.min(cycle.cycleEnd, Date.now()));
    nowIdealPct = cycle.idealAt(nowClamped);
    const nx = xAt(nowClamped);
    const ny = yAt(nowIdealPct);
    idealLineHtml = `
      <line x1="${x0.toFixed(1)}" y1="${y0.toFixed(1)}" x2="${x1.toFixed(1)}" y2="${y1.toFixed(1)}" stroke="var(--muted-fg)" stroke-width="1.35" stroke-dasharray="5,4" opacity="0.88" />
      <line x1="${nx.toFixed(1)}" y1="${padT}" x2="${nx.toFixed(1)}" y2="${(padT + plotH).toFixed(1)}" stroke="var(--muted-fg)" stroke-width="0.7" stroke-dasharray="2,2" opacity="0.45" />
      <circle cx="${nx.toFixed(1)}" cy="${ny.toFixed(1)}" r="2.6" fill="var(--bg)" stroke="var(--muted-fg)" stroke-width="1.2" />
      <text x="${(x0 + 4).toFixed(1)}" y="${(y0 + 10).toFixed(1)}" fill="var(--muted-fg)" font-size="7.5" font-family="var(--mono)">标准匀速 (7天)</text>
    `;
  }

  // Lines & markers
  const linesHtml = series.map((s) => {
    const segments = [];
    let current = [];
    const resetDots = [];
    let prevValid = null;
    for (let i = 0; i < points.length; i++) {
      const v = s.vals[i];
      if (v === null) {
        if (current.length) { segments.push(current); current = []; }
        continue;
      }
      const x = xAt(points[i].ts);
      const y = yAt(v);
      current.push([x, y, v]);
      if (prevValid !== null && v - prevValid >= 5) {
        resetDots.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.2" fill="var(--ok)" stroke="var(--bg)" stroke-width="1" />`);
      }
      prevValid = v;
    }
    if (current.length) segments.push(current);

    let pathSvg = '';
    for (const seg of segments) {
      if (seg.length === 1) {
        pathSvg += `<circle cx="${seg[0][0].toFixed(1)}" cy="${seg[0][1].toFixed(1)}" r="3.2" fill="${s.color}" />`;
      } else {
        const d = seg.map((pt) => `${pt[0].toFixed(1)},${pt[1].toFixed(1)}`).join(' ');
        if (!s.dashed) {
          const area = `${seg[0][0].toFixed(1)},${(padT + plotH).toFixed(1)} ${d} ${seg[seg.length - 1][0].toFixed(1)},${(padT + plotH).toFixed(1)}`;
          pathSvg += `<polygon points="${area}" fill="${s.color}" opacity="${weekCycle ? '0.10' : '0.08'}" />`;
        }
        pathSvg += `<polyline points="${d}" fill="none" stroke="${s.color}" stroke-width="${s.dashed ? 1.5 : 2}" ${s.dashed ? 'stroke-dasharray="4,3"' : ''} stroke-linejoin="round" stroke-linecap="round" />`;
        const last = seg[seg.length - 1];
        pathSvg += `<circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="3" fill="${s.color}" stroke="var(--bg)" stroke-width="1" />`;
      }
    }
    return pathSvg + resetDots.join('');
  }).join('');

  const noteSvg = !weekCycle && points.length === 1
    ? `<text x="${padL + plotW / 2}" y="${padT + 14}" text-anchor="middle" fill="var(--muted-fg)" font-size="8.5">已采 1 点，继续使用后自动连线</text>`
    : '';

  chartEl.innerHTML = `
    <svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" class="qt-svg">
      ${gridHtml}
      ${dayGridHtml}
      ${xAxisHtml}
      ${idealLineHtml}
      ${linesHtml}
      ${noteSvg}
      <line class="qt-hover-line" x1="0" y1="${padT}" x2="0" y2="${padT + plotH}" stroke="var(--muted-fg)" stroke-width="0.9" stroke-dasharray="2,2" visibility="hidden" />
      <rect class="qt-hover-area" x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="transparent" style="cursor:crosshair" />
    </svg>
  `;

  // Bind hover tooltip
  const svg = chartEl.querySelector('svg');
  const hoverArea = chartEl.querySelector('.qt-hover-area');
  const hoverLine = chartEl.querySelector('.qt-hover-line');
  if (svg && hoverArea && ttEl) {
    hoverArea.addEventListener('mousemove', (ev) => {
      const rect = svg.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const scale = Math.min(rect.width / w, rect.height / h);
      const offsetX = (rect.width - w * scale) / 2;
      const svgX = (ev.clientX - rect.left - offsetX) / scale;
      const ratio = Math.max(0, Math.min(1, (svgX - padL) / plotW));
      const targetTs = minTs + ratio * spanTs;

      let bestIdx = -1;
      let bestDiff = Infinity;
      for (let i = 0; i < points.length; i++) {
        const d = Math.abs(points[i].ts - targetTs);
        if (d < bestDiff) { bestDiff = d; bestIdx = i; }
      }

      const showTs = (!weekCycle && bestIdx >= 0) ? points[bestIdx].ts : targetTs;
      const lx = xAt(showTs);
      const pxX = offsetX + lx * scale;
      if (hoverLine) {
        hoverLine.setAttribute('x1', lx.toFixed(1));
        hoverLine.setAttribute('x2', lx.toFixed(1));
        hoverLine.setAttribute('visibility', 'visible');
      }

      let rows = '';
      if (weekCycle) {
        const idealHere = cycle.idealAt(showTs);
        rows += `<div class="tt-row"><span class="tt-lbl"><span class="qt-swatch dashed" style="color:var(--muted-fg);width:9px"></span>标准剩余</span><b>${idealHere.toFixed(1)}%</b></div>`;
      }
      if (bestIdx >= 0 && (!weekCycle || bestDiff <= 6 * 3600000)) {
        const pt = points[bestIdx];
        rows += series.map((s) => {
          const val = s.vals[bestIdx];
          let diffStr = '';
          if (weekCycle && val !== null) {
            const diff = val - cycle.idealAt(pt.ts);
            diffStr = ` (${diff >= 0 ? '+' : ''}${diff.toFixed(1)}%)`;
          }
          return `<div class="tt-row"><span class="tt-lbl"><span class="seg-dot" style="background:${s.color}"></span>${escapeHtml(s.label)}</span><b>${val !== null ? `${val.toFixed(1)}%${diffStr}` : '--'}</b></div>`;
        }).join('');
        ttEl.innerHTML = `<div class="tt-title">${escapeHtml(fmtDateTimeFull(weekCycle && bestDiff > 300000 ? showTs : pt.ts))}</div>${rows}`;
      } else {
        ttEl.innerHTML = `<div class="tt-title">${escapeHtml(fmtDateTimeFull(showTs))}</div>${rows}`;
      }
      ttEl.hidden = false;
      const onRight = ratio < 0.55;
      ttEl.style.left = onRight ? `${Math.min(rect.width - 165, pxX + 10)}px` : 'auto';
      ttEl.style.right = onRight ? 'auto' : `${Math.max(8, rect.width - pxX + 10)}px`;
    });
    hoverArea.addEventListener('mouseleave', () => {
      ttEl.hidden = true;
      if (hoverLine) hoverLine.setAttribute('visibility', 'hidden');
    });
  }

  // Legend with window delta & 7-day pace comparison
  const legItems = series.map((s) => {
    const valid = s.vals.filter((v) => v !== null);
    const first = valid[0];
    const last = valid[valid.length - 1];
    let tail = '';
    if (weekCycle && nowIdealPct !== null) {
      const lastPtIdx = s.vals.lastIndexOf(last);
      const refIdeal = lastPtIdx >= 0 ? cycle.idealAt(points[lastPtIdx].ts) : nowIdealPct;
      const paceDiff = Number((last - refIdeal).toFixed(1));
      const cls = paceDiff >= 0 ? 'ok' : 'warn';
      tail = `<span class="${cls}" title="相对 7 天匀速标准线的余量（正=省着/充足，负=消耗偏快）">${paceDiff >= 0 ? '余 +' : '超 '}${Math.abs(paceDiff)}%</span>`;
    } else if (valid.length >= 2) {
      const delta = Number((last - first).toFixed(1));
      if (Math.abs(delta) >= 0.1) {
        tail = `<span class="${delta < 0 ? 'warn' : 'ok'}">${delta > 0 ? '+' : ''}${delta}%</span>`;
      }
    }
    return `
      <span class="qt-leg-item">
        <span class="qt-swatch ${s.dashed ? 'dashed' : ''}" style="background:${s.color};color:${s.color}"></span>
        ${escapeHtml(s.label)} <b>${last.toFixed(1).replace(/\.0$/, '')}%</b> ${tail}
      </span>
    `;
  }).join('');

  const idealLegend = weekCycle && nowIdealPct !== null
    ? `<span class="qt-leg-item"><span class="qt-swatch dashed" style="color:var(--muted-fg)"></span>标准匀速 <b>${nowIdealPct.toFixed(1)}%</b></span>`
    : '';

  legendEl.innerHTML = legItems + idealLegend + `<span class="muted-xs" style="margin-left:auto;">${points.length} 采样</span>`;
}

function renderHourlyUsage(hourly) {
  const titleEl = document.getElementById('hourly-card-title');
  const kTotal = document.getElementById('hk-total');
  const kAvgTok = document.getElementById('hk-avg-tok');
  const kNonCache = document.getElementById('hk-noncache');
  const kNonCachePct = document.getElementById('hk-noncache-pct');
  const kCache = document.getElementById('hk-cache');
  const kSaved = document.getElementById('hk-saved');
  const kCost = document.getElementById('hk-cost');
  const kAvgCost = document.getElementById('hk-avg-cost');
  const kPeak = document.getElementById('hk-peak');
  const chartEl = document.getElementById('hourly-bar-chart');
  const ttEl = document.getElementById('hourly-tooltip');
  const modelsEl = document.getElementById('hourly-models-strip');
  const tbody = document.getElementById('hourly-tbody');
  if (!chartEl) return;

  if (!hourly || !Array.isArray(hourly.buckets)) {
    chartEl.innerHTML = '<div class="muted-xs" style="margin:auto;">暂无用量数据</div>';
    return;
  }

  const isDaily = hourly.granularity === 'day';
  if (titleEl) {
    titleEl.textContent = isDaily ? '每日用量（类 MagPie）' : '每小时用量（类 MagPie）';
  }

  const s = hourly.summary || {};
  kTotal.textContent = fmtCompact(s.totalTokens || 0);
  if (kAvgTok) kAvgTok.textContent = `均 ${fmtCompact(s.avgTokensPerHour || 0)}/h`;
  kNonCache.textContent = fmtCompact(s.nonCacheTokens || 0);
  if (kNonCachePct) kNonCachePct.textContent = `占 ${Number(s.nonCacheSharePercent || 0).toFixed(1)}%`;
  kCache.textContent = `${Number(s.cacheHitRate || 0).toFixed(1)}%`;
  if (kSaved) kSaved.textContent = `省 ${fmtUsd(s.cacheSavedUsd || 0)}`;
  kCost.textContent = fmtUsd(s.costUsd || 0);
  if (kAvgCost) kAvgCost.textContent = `均 ${fmtUsd(s.avgCostPerHour || 0)}/h`;
  kPeak.textContent = s.peakHourLabel && s.peakHourLabel !== '--'
    ? `峰值 ${s.peakHourLabel} (${fmtCompact(s.peakTotalTokens)})`
    : '峰值 --';

  const buckets = hourly.buckets;
  const metric = state.hourlyMetric; // 'total' | 'nonCache' | 'cost' | 'turns'
  const valOf = (b) => {
    if (metric === 'nonCache') return b.nonCacheTokens || 0;
    if (metric === 'cost') return b.costUsd || 0;
    if (metric === 'turns') return b.turns || 0;
    return b.totalTokens || 0;
  };
  const maxV = Math.max(...buckets.map(valOf), metric === 'cost' ? 0.01 : 1);
  const labelEvery = isDaily ? 1 : (buckets.length > 30 ? 8 : (buckets.length > 18 ? 4 : 2));

  chartEl.innerHTML = buckets.map((b, idx) => {
    const v = valOf(b);
    const totalPct = v > 0 ? Math.max(2, (v / maxV) * 100) : 0;
    let stackHtml = '';
    if (v > 0 && metric === 'total') {
      const cH = (b.cacheReadTokens / v) * totalPct;
      const iH = (b.inputTokens / v) * totalPct;
      const oH = (b.outputTokens / v) * totalPct;
      stackHtml = `
        <div class="hb-seg cache" style="height:${cH.toFixed(2)}%"></div>
        <div class="hb-seg input" style="height:${iH.toFixed(2)}%"></div>
        <div class="hb-seg output" style="height:${oH.toFixed(2)}%"></div>
      `;
    } else if (v > 0 && metric === 'nonCache') {
      const iH = (b.inputTokens / v) * totalPct;
      const oH = (b.outputTokens / v) * totalPct;
      stackHtml = `
        <div class="hb-seg input" style="height:${iH.toFixed(2)}%;border-radius:2px 2px 0 0"></div>
        <div class="hb-seg output" style="height:${oH.toFixed(2)}%"></div>
      `;
    } else if (v > 0) {
      stackHtml = `<div class="hb-seg single" style="height:${totalPct.toFixed(2)}%"></div>`;
    }
    const lblText = isDaily ? b.label : b.label.slice(0, 2);
    const lbl = (idx % labelEvery === 0 || idx === buckets.length - 1) ? lblText : '';
    return `
      <div class="hb-col" data-hidx="${idx}">
        <div class="hb-stack">${stackHtml}</div>
        <span class="hb-lbl">${escapeHtml(lbl)}</span>
      </div>
    `;
  }).join('');

  // Hover tooltip
  const wrap = document.getElementById('hourly-chart-wrap');
  if (wrap && ttEl) {
    chartEl.querySelectorAll('.hb-col').forEach((col) => {
      col.addEventListener('mouseenter', (ev) => {
        const b = buckets[Number(col.dataset.hidx)];
        if (!b) return;
        ttEl.innerHTML = `
          <div class="tt-title">${escapeHtml(b.date)} ${escapeHtml(b.label)}</div>
          <div class="tt-row"><span class="tt-lbl">总量</span><b>${fmtCompact(b.totalTokens)}</b></div>
          <div class="tt-row"><span class="tt-lbl"><span class="seg-dot" style="background:var(--blue)"></span>缓存读</span><b>${fmtCompact(b.cacheReadTokens)} (${b.cacheHitRate}%)</b></div>
          <div class="tt-row"><span class="tt-lbl"><span class="seg-dot" style="background:var(--warn)"></span>新输入</span><b>${fmtCompact(b.inputTokens)}</b></div>
          <div class="tt-row"><span class="tt-lbl"><span class="seg-dot" style="background:var(--purple)"></span>输出</span><b>${fmtCompact(b.outputTokens)}</b></div>
          <div class="tt-row"><span class="tt-lbl">轮次 / 费用</span><b>${b.turns} 轮 · ${fmtUsd(b.costUsd)}</b></div>
        `;
        ttEl.hidden = false;
        const wRect = wrap.getBoundingClientRect();
        const cRect = col.getBoundingClientRect();
        const relX = cRect.left - wRect.left;
        const onRight = relX < wRect.width * 0.55;
        ttEl.style.left = onRight ? `${Math.min(wRect.width - 170, relX + 12)}px` : 'auto';
        ttEl.style.right = onRight ? 'auto' : `${Math.max(8, wRect.width - relX + 6)}px`;
      });
    });
    chartEl.addEventListener('mouseleave', () => { ttEl.hidden = true; });
  }

  // Top models in window (MagPie-style share + cost)
  if (modelsEl) {
    modelsEl.innerHTML = (hourly.byModel || []).slice(0, 5).map((m) => {
      const col = FAMILY_COLORS[m.family] || FAMILY_COLORS.other;
      return `<span class="hm-chip" title="预估费用 ${fmtUsd(m.costUsd)} · ${m.turns} 轮 · 占 ${m.sharePercent}%"><span class="seg-dot" style="background:${col};border-radius:50%"></span>${escapeHtml(m.label)} <b>${fmtCompact(m.totalTokens)}</b> · ${m.sharePercent}% · ${fmtUsd(m.costUsd)}</span>`;
    }).join('');
  }

  // Compact table of active hours (newest first)
  if (tbody) {
    const activeRows = [...buckets].reverse().filter((b) => b.totalTokens > 0 || b.turns > 0).slice(0, 12);
    tbody.innerHTML = activeRows.map((b) => `
      <tr>
        <td>${escapeHtml(b.date)} ${escapeHtml(b.label)}</td>
        <td>${fmtCompact(b.inputTokens)}</td>
        <td>${fmtCompact(b.cacheReadTokens)}</td>
        <td>${fmtCompact(b.outputTokens)}</td>
        <td>${b.turns}</td>
        <td>${fmtUsd(b.costUsd)}</td>
      </tr>
    `).join('') || '<tr><td colspan="6" style="text-align:center;color:var(--muted-fg)">当前时间窗无调用记录</td></tr>';
  }
}

/* ==================== EXPORT (MARKDOWN / CSV) ==================== */

function exportAnalyticsMarkdown() {
  const st = state.statsData;
  if (!st) { showToast('暂无可导出数据'); return; }
  const s = st.summary || {};
  const lines = [
    `# Antigravity 用量汇总 (${st.range?.startDate} ~ ${st.range?.endDate})`,
    '',
    `- **总消耗**: ${fmtCompact(s.totalTokens)} (${(s.totalTokens || 0).toLocaleString()} tokens)`,
    `- **缓存命中率**: ${s.cacheHitRate}%（缓存读 ${fmtCompact(s.cacheReadTokens)} / 新输入 ${fmtCompact(s.inputTokens)} / 输出 ${fmtCompact(s.outputTokens)}）`,
    `- **预估费用**: ${fmtUsd(s.costUsd)}（缓存节省 ${fmtUsd(s.cacheSavedUsd)}）`,
    `- **会话 / 轮次**: ${s.conversations} 会话 · ${s.turns} 轮（主 ${s.rootTurns} / 子 ${s.subagentTurns}）`,
    '',
    '## 模型分布',
    '| 模型 | Token | 占比 | 缓存命中 | 预估费用 |',
    '| :--- | ---: | ---: | ---: | ---: |',
    ...(st.byModel || []).map((m) => `| ${m.label} | ${fmtCompact(m.totalTokens)} | ${m.sharePercent}% | ${m.cacheHitRate}% | ${fmtUsd(m.costUsd)} |`),
  ];
  const md = lines.join('\n');
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(md).then(() => showToast('已复制 Markdown 报告')).catch(() => showToast('复制失败'));
  } else {
    showToast('当前环境不支持剪贴板');
  }
}

function exportAnalyticsCsv() {
  const st = state.statsData;
  if (!st) { showToast('暂无可导出数据'); return; }
  const header = 'Model,Turns,InputTokens,CacheReadTokens,OutputTokens,TotalTokens,CacheHitRate%,EstCostUSD,CacheSavedUSD';
  const rows = (st.byModel || []).map((m) =>
    `"${String(m.label).replace(/"/g, '""')}",${m.turns},${m.inputTokens},${m.cacheReadTokens},${m.outputTokens},${m.totalTokens},${m.cacheHitRate},${m.costUsd},${m.cacheSavedUsd}`
  );
  const blob = new Blob(['\uFEFF' + [header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `agy-telemetry-${st.range?.startDate || 'report'}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast('已导出 CSV 报表');
}

/* ==================== DATA LOADING ==================== */

async function fetchLive({ forceQuota = false } = {}) {
  try {
    const qs = new URLSearchParams();
    if (state.selectedConversationId) qs.set('conversationId', state.selectedConversationId);
    if (forceQuota) qs.set('forceQuota', '1');
    const res = await apiFetch(`/api/live?${qs.toString()}`);
    if (!res.ok) return;
    const data = await res.json();
    state.liveData = data;
    if (!state.selectedConversationId && data.conversationId) {
      state.selectedConversationId = data.conversationId;
    }
    if (data.quota) state.quotaData = data.quota;
    if (data.collector) {
      state.quotaCollector = data.collector;
      if (data.collector.config) state.quotaConfig = data.collector.config;
      state.quotaNextRefreshAt = data.collector.nextPollAt || 0;
    }
    updateQuotaIntervalUI();
    renderOverview(data);
    if (state.activeTab === 'calls') renderCallsTab(data);
    if (state.activeTab === 'quota' && data.quota) renderQuotaTab(data.quota);
  } catch (err) {
    console.error('[telemetry] fetchLive failed:', err);
  }
}

async function fetchStats() {
  const loadingEl = document.getElementById('stats-loading');
  const bodyEl = document.getElementById('stats-body');
  loadingEl.hidden = false;
  bodyEl.style.opacity = '0.5';
  try {
    const qs = new URLSearchParams({ preset: state.preset });
    if (state.preset === 'custom') {
      qs.set('start', state.startDate);
      qs.set('end', state.endDate);
    }
    const res = await apiFetch(`/api/stats?${qs.toString()}`);
    if (!res.ok) return;
    const data = await res.json();
    state.statsData = data.stats;
    renderAnalytics(data.stats);
  } finally {
    loadingEl.hidden = true;
    bodyEl.style.opacity = '1';
  }
}

async function fetchModelDetail() {
  if (!state.selectedModel) return;
  const qs = new URLSearchParams({
    model: state.selectedModel,
    preset: state.preset,
    tab: state.detailTab,
    page: String(state.detailPage),
    pageSize: '8',
  });
  if (state.preset === 'custom') {
    qs.set('start', state.startDate);
    qs.set('end', state.endDate);
  }
  const res = await apiFetch(`/api/stats/model?${qs.toString()}`);
  if (!res.ok) return;
  const data = await res.json();
  state.modelDetail = data.detail;
  renderModelDetail(data.detail);
}

async function fetchQuota({ force = true, active = true } = {}) {
  try {
    const qs = new URLSearchParams({ force: force ? '1' : '0', active: active ? '1' : '0' });
    const res = await apiFetch(`/api/quota?${qs.toString()}`);
    if (!res.ok) return;
    const data = await res.json();
    state.quotaData = data.quota;
    if (data.collector) {
      state.quotaCollector = data.collector;
      if (data.collector.config) state.quotaConfig = data.collector.config;
      state.quotaNextRefreshAt = data.collector.nextPollAt || 0;
    } else if (state.quotaConfig.enabled && state.quotaConfig.activeIntervalSec > 0) {
      state.quotaNextRefreshAt = Date.now() + state.quotaConfig.activeIntervalSec * 1000;
    }
    updateQuotaIntervalUI();
    renderQuotaTab(data.quota);
    renderHomeQuota(data.quota);
  } catch (err) {
    console.error('[telemetry] fetchQuota failed:', err);
  }
}

function showQuotaHistoryError(msg) {
  state.quotaHistoryError = msg;
  for (const id of ['quota-trend-chart', 'home-quota-trend-chart']) {
    const el = document.getElementById(id);
    if (el) {
      el.innerHTML = `<div class="muted-xs" style="text-align:center;padding:34px 10px;color:var(--warn);">${escapeHtml(msg)}</div>`;
    }
  }
}

async function fetchQuotaHistory({ active = false } = {}) {
  try {
    const apiRange = (state.quotaRange === 'weekCycle' || state.homeQuotaAxis === 'weekCycle')
      ? '7d'
      : state.quotaRange;
    const qs = new URLSearchParams({ range: apiRange, active: active ? '1' : '0' });
    const res = await apiFetch(`/api/quota/history?${qs.toString()}`);
    if (!res.ok) {
      const hint = res.status === 404
        ? '当前运行的是旧版 sidecar 后端（/api/quota/history 返回 404），重启 sidecar / Antigravity 后即可显示额度走势。'
        : `读取额度历史失败（HTTP ${res.status}）`;
      showQuotaHistoryError(hint);
      updateQuotaIntervalUI();
      return;
    }
    state.quotaHistoryError = '';
    const data = await res.json();
    state.quotaHistory = data.history;
    if (data.collector) {
      state.quotaCollector = data.collector;
      if (data.collector.config) state.quotaConfig = data.collector.config;
      state.quotaNextRefreshAt = data.collector.nextPollAt || 0;
    }
    updateQuotaIntervalUI();
    if (state.quotaData) renderQuotaTab(state.quotaData);
    renderQuotaTrendChart(data.history);
  } catch (err) {
    console.error('[telemetry] fetchQuotaHistory failed:', err);
    showQuotaHistoryError('无法连接本地后端读取额度历史');
  }
}

async function fetchHourlyStats() {
  try {
    const qs = new URLSearchParams({ mode: state.hourlyMode });
    const res = await apiFetch(`/api/stats/hourly?${qs.toString()}`);
    if (!res.ok) return;
    const data = await res.json();
    state.hourlyStats = data.hourly;
    renderHourlyUsage(data.hourly);
  } catch (err) {
    console.error('[telemetry] fetchHourlyStats failed:', err);
  }
}

async function refreshQuotaDashboard({ force = true, active = true } = {}) {
  await Promise.all([
    fetchQuota({ force, active }),
    fetchQuotaHistory({ active }),
    fetchHourlyStats(),
  ]);
}

async function updateQuotaCollectorConfig(patch = {}, { pollNow = false } = {}) {
  state.quotaConfig = { ...state.quotaConfig, ...patch };
  updateQuotaIntervalUI();
  try {
    const res = await apiFetch('/api/quota/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...patch, pollNow: pollNow ? '1' : '0' }),
    });
    if (res.ok) {
      const data = await res.json();
      if (data.collector) {
        state.quotaCollector = data.collector;
        if (data.collector.config) state.quotaConfig = data.collector.config;
        state.quotaNextRefreshAt = data.collector.nextPollAt || 0;
      }
      updateQuotaIntervalUI();
      showToast('已保存采样设置');
    } else {
      showToast('请先重启 Antigravity 以启用新设置接口');
    }
  } catch {
    showToast('保存失败（请重启 Antigravity 加载新后端）');
  }
  if (pollNow) void refreshQuotaDashboard({ force: true, active: true });
}

function exportHourlyUsageCsv() {
  const st = state.hourlyStats;
  if (!st || !Array.isArray(st.buckets)) {
    showToast('暂无可导出的用量数据');
    return;
  }
  const header = 'Period,InputTokens,CacheReadTokens,OutputTokens,NonCacheTokens,TotalTokens,Turns,CacheHitRate%,EstCostUSD,CacheSavedUSD';
  const rows = st.buckets.map((b) =>
    `"${b.key}",${b.inputTokens},${b.cacheReadTokens},${b.outputTokens},${b.nonCacheTokens},${b.totalTokens},${b.turns},${b.cacheHitRate},${b.costUsd},${b.cacheSavedUsd}`
  );
  const blob = new Blob(['\uFEFF' + [header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `agy-usage-${st.mode || '24h'}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast('已导出用量 CSV');
}

async function downloadQuotaExport(format) {
  try {
    const res = await apiFetch(`/api/quota/history/export?format=${format}&range=all`);
    if (!res.ok) { showToast('导出失败（需重启加载新后端）'); return; }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `agy-quota-history-all.${format}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`已导出 ${format.toUpperCase()}`);
  } catch {
    showToast('导出失败');
  }
}

async function clearQuotaHistoryAction() {
  if (!window.confirm('确定清空本地已记录的所有额度走势采样点吗？此操作不可撤销。')) return;
  try {
    const res = await apiFetch('/api/quota/history/clear', { method: 'POST' });
    if (!res.ok) { showToast('清空失败'); return; }
    const data = await res.json();
    if (data.collector) state.quotaCollector = data.collector;
    showToast('已清空历史采样数据');
    await refreshQuotaDashboard({ force: false, active: true });
  } catch {
    showToast('清空失败');
  }
}

/* ==================== NAVIGATION & EVENTS ==================== */

function switchTab(tab) {
  state.activeTab = tab;
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    const active = btn.dataset.tab === tab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  document.querySelectorAll('.tab-panel').forEach((p) => {
    p.classList.toggle('active', p.id === `tab-${tab}`);
  });
  if (tab === 'calls' && state.liveData) renderCallsTab(state.liveData);
  if (tab === 'analytics') void fetchStats();
  if (tab === 'quota') {
    updateQuotaIntervalUI();
    if (state.quotaData) renderQuotaTab(state.quotaData);
    if (state.quotaHistory) renderQuotaTrendChart(state.quotaHistory);
    if (state.hourlyStats) renderHourlyUsage(state.hourlyStats);
    void refreshQuotaDashboard({ force: false });
  }
}

function initEvents() {
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  document.getElementById('btn-goto-calls').addEventListener('click', () => switchTab('calls'));
  document.getElementById('home-quota-card').addEventListener('click', (e) => {
    if (e.target.closest('#home-quota-axis-tabs')) return;
    switchTab('quota');
  });
  document.querySelectorAll('#home-quota-axis-tabs .seg-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.homeQuotaAxis = btn.dataset.haxis || 'auto';
      document.querySelectorAll('#home-quota-axis-tabs .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
      if (state.homeQuotaAxis === 'weekCycle') {
        void fetchQuotaHistory({ active: false });
      } else if (state.quotaHistory) {
        renderQuotaTrendChart(state.quotaHistory);
      }
    });
  });

  const pollBtn = document.getElementById('btn-auto-poll');
  pollBtn.classList.add('active');
  pollBtn.addEventListener('click', () => {
    state.autoPoll = !state.autoPoll;
    pollBtn.classList.toggle('active', state.autoPoll);
    document.getElementById('auto-poll-label').textContent = state.autoPoll ? 'AUTO' : 'PAUSED';
    document.getElementById('live-dot').classList.toggle('paused', !state.autoPoll);
  });

  document.getElementById('btn-refresh').addEventListener('click', () => {
    if (state.activeTab === 'analytics') void fetchStats();
    else if (state.activeTab === 'quota') void refreshQuotaDashboard({ force: true });
    else void fetchLive({ forceQuota: true });
  });

  document.getElementById('convo-select').addEventListener('change', (e) => {
    state.selectedConversationId = e.target.value;
    void fetchLive();
  });

  document.getElementById('btn-follow-host').addEventListener('click', () => {
    if (state.hostConversationId) {
      state.selectedConversationId = state.hostConversationId;
      void fetchLive();
    }
  });

  // Calls tab: spark metric & filters & sorting
  document.querySelectorAll('#spark-metric-tabs .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.sparkMetric = btn.dataset.metric;
      document.querySelectorAll('#spark-metric-tabs .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
      if (state.liveData) renderSparkChart(state.liveData.telemetry?.turns || []);
    });
  });

  document.querySelectorAll('#calls-filter-pills .pill-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.callsFilter = btn.dataset.filter;
      document.querySelectorAll('#calls-filter-pills .pill-btn').forEach((b) => b.classList.toggle('active', b === btn));
      if (state.liveData) renderCallsTab(state.liveData);
    });
  });

  document.querySelectorAll('#tab-calls th[data-sort]').forEach((th) => {
    th.addEventListener('click', () => {
      const k = th.dataset.sort;
      if (state.callsSortKey === k) state.callsSortDir = state.callsSortDir === 'desc' ? 'asc' : 'desc';
      else { state.callsSortKey = k; state.callsSortDir = 'desc'; }
      if (state.liveData) renderCallsTab(state.liveData);
    });
  });

  // Analytics presets & exports
  document.getElementById('date-start').value = state.startDate;
  document.getElementById('date-end').value = state.endDate;
  document.querySelectorAll('#preset-pills .pill-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.preset = btn.dataset.preset;
      document.querySelectorAll('#preset-pills .pill-btn').forEach((b) => b.classList.toggle('active', b === btn));
      document.getElementById('custom-range-box').hidden = state.preset !== 'custom';
      if (state.preset !== 'custom') void fetchStats();
    });
  });
  document.getElementById('btn-apply-range').addEventListener('click', () => {
    state.startDate = document.getElementById('date-start').value;
    state.endDate = document.getElementById('date-end').value;
    void fetchStats();
  });
  document.getElementById('btn-export-md').addEventListener('click', exportAnalyticsMarkdown);
  document.getElementById('btn-export-csv').addEventListener('click', exportAnalyticsCsv);

  // Model drilldown & conversation click
  document.getElementById('model-list').addEventListener('click', (e) => {
    const row = e.target.closest('.bar-row[data-model]');
    if (!row) return;
    state.selectedModel = row.dataset.model;
    state.detailPage = 1;
    void fetchModelDetail();
  });
  document.getElementById('btn-close-detail').addEventListener('click', () => {
    state.selectedModel = null;
    document.getElementById('model-detail-card').hidden = true;
  });
  document.querySelectorAll('#detail-tabs .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.detailTab = btn.dataset.dtab;
      state.detailPage = 1;
      document.querySelectorAll('#detail-tabs .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
      void fetchModelDetail();
    });
  });
  document.getElementById('btn-detail-prev').addEventListener('click', () => {
    if (state.detailPage > 1) { state.detailPage -= 1; void fetchModelDetail(); }
  });
  document.getElementById('btn-detail-next').addEventListener('click', () => {
    state.detailPage += 1; void fetchModelDetail();
  });

  const handleConvoClick = (e) => {
    const item = e.target.closest('.rank-item[data-cid]');
    if (!item) return;
    state.selectedConversationId = item.dataset.cid;
    switchTab('overview');
    void fetchLive();
  };
  document.getElementById('convo-rank-list').addEventListener('click', handleConvoClick);
  document.getElementById('detail-list').addEventListener('click', handleConvoClick);

  document.getElementById('btn-refresh-quota').addEventListener('click', () => void refreshQuotaDashboard({ force: true, active: true }));

  // Expandable sampling settings panel
  const settingsBtn = document.getElementById('btn-toggle-qsettings');
  const settingsPanel = document.getElementById('quota-settings-panel');
  if (settingsBtn && settingsPanel) {
    settingsBtn.addEventListener('click', () => {
      state.quotaSettingsOpen = !state.quotaSettingsOpen;
      settingsPanel.hidden = !state.quotaSettingsOpen;
      if (state.quotaSettingsOpen) updateQuotaIntervalUI();
    });
  }

  document.getElementById('qs-enabled')?.addEventListener('change', (e) => {
    void updateQuotaCollectorConfig({ enabled: e.target.checked }, { pollNow: e.target.checked && !state.quotaConfig.passiveOnly });
  });
  document.getElementById('qs-passive-only')?.addEventListener('change', (e) => {
    void updateQuotaCollectorConfig({ passiveOnly: e.target.checked });
  });
  document.getElementById('qs-on-change')?.addEventListener('change', (e) => {
    void updateQuotaCollectorConfig({ recordOnChangeOnly: e.target.checked });
  });

  const bindSettingTabs = (selector, key, pollOnChange = false) => {
    document.querySelectorAll(`${selector} .seg-btn`).forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = Number(btn.dataset.val);
        void updateQuotaCollectorConfig({ [key]: val }, { pollNow: pollOnChange });
      });
    });
  };
  bindSettingTabs('#qs-active-tabs', 'activeIntervalSec', true);
  bindSettingTabs('#qs-idle-tabs', 'idleIntervalSec', false);
  bindSettingTabs('#qs-threshold-tabs', 'idleThresholdMin', false);
  bindSettingTabs('#qs-retention-tabs', 'retentionDays', false);

  document.getElementById('btn-export-qcsv')?.addEventListener('click', () => void downloadQuotaExport('csv'));
  document.getElementById('btn-export-qjsonl')?.addEventListener('click', () => void downloadQuotaExport('jsonl'));
  document.getElementById('btn-clear-qhist')?.addEventListener('click', () => void clearQuotaHistoryAction());
  document.getElementById('btn-export-hcsv')?.addEventListener('click', exportHourlyUsageCsv);

  // Quota trend group (Gemini / All), window & range controls
  document.querySelectorAll('#quota-group-tabs .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.quotaGroupFilter = btn.dataset.qgrp || 'gemini';
      document.querySelectorAll('#quota-group-tabs .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
      if (state.quotaHistory) renderQuotaTrendChart(state.quotaHistory);
    });
  });
  document.querySelectorAll('#quota-window-tabs .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.quotaWindow = btn.dataset.qwin;
      document.querySelectorAll('#quota-window-tabs .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
      if (state.quotaHistory) renderQuotaTrendChart(state.quotaHistory);
    });
  });
  document.querySelectorAll('#quota-range-tabs .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.quotaRange = btn.dataset.qrange;
      document.querySelectorAll('#quota-range-tabs .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
      void fetchQuotaHistory({ active: true });
    });
  });

  // MagPie-style usage controls (mode & metric)
  document.querySelectorAll('#hourly-metric-tabs .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.hourlyMetric = btn.dataset.hmetric;
      document.querySelectorAll('#hourly-metric-tabs .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
      if (state.hourlyStats) renderHourlyUsage(state.hourlyStats);
    });
  });
  document.querySelectorAll('#hourly-mode-tabs .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.hourlyMode = btn.dataset.hmode || '24h';
      document.querySelectorAll('#hourly-mode-tabs .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
      void fetchHourlyStats();
    });
  });

  updateQuotaIntervalUI();

  // Listen for host conversation changes
  if (window.sidecar && typeof window.sidecar.on === 'function') {
    window.sidecar.on('conversation-change', (cid) => {
      const prevHost = state.hostConversationId;
      state.hostConversationId = cid || '';
      if (!state.selectedConversationId || state.selectedConversationId === prevHost) {
        state.selectedConversationId = state.hostConversationId;
        void fetchLive();
      }
    });
  }
}

initEvents();
void fetchLive({ forceQuota: false });
void fetchQuotaHistory({ active: false });
updateQuotaCountdownUI();

// Live session telemetry poll (2.5s)
setInterval(() => {
  if (state.autoPoll && (state.activeTab === 'overview' || state.activeTab === 'calls')) {
    void fetchLive({ forceQuota: false });
  }
}, 2500);

// Keep overview quota trend synced passively from local JSONL (no forced RPC)
setInterval(() => {
  if (state.autoPoll && state.activeTab === 'overview') {
    void fetchQuotaHistory({ active: false });
  }
}, 60000);

// Countdown ticker & passive UI sync when Quota tab is open (backend owns actual sampling schedule)
setInterval(() => {
  updateQuotaCountdownUI();
  if (state.activeTab !== 'quota') return;
  const col = state.quotaCollector;
  if (!col || !col.config?.enabled || col.mode === 'paused') return;
  if (col.config.passiveOnly) return; // Passive mode: never auto-poll RPC from frontend timer
  if (col.nextPollAt && Date.now() >= col.nextPollAt + 1500) {
    col.nextPollAt = Date.now() + Math.max(5000, (col.currentIntervalSec || 60) * 1000);
    void refreshQuotaDashboard({ force: false, active: false });
  }
}, 1000);
