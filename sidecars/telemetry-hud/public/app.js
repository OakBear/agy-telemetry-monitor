// Antigravity Telemetry Monitor Frontend (Zero-dependency ES Module)

const CTX_LIMIT_STORAGE_KEY = 'agy_telemetry_ctx_limit_k';
const DEFAULT_CUSTOM_LIMIT_K = 512;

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
};

function apiFetch(url) {
  if (window.sidecar && typeof window.sidecar.fetch === 'function') {
    return window.sidecar.fetch(url, { method: 'GET' });
  }
  return fetch(url);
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
  if (state.customContextLimitK > 0) return state.customContextLimitK * 1000;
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

function renderHomeQuota(quota) {
  const listEl = document.getElementById('home-quota-list');
  const hintEl = document.getElementById('home-quota-hint');
  const pools = quota?.pools || [];

  if (!pools.length) {
    listEl.innerHTML = `<div class="muted-xs">${escapeHtml(quota?.error || '暂无额度池数据')}</div>`;
    hintEl.textContent = '详情 →';
    return;
  }

  listEl.innerHTML = pools.slice(0, 3).map((p) => {
    const w5 = p.fiveHour || p.shortWindow || null;
    const wk = p.weekly || p.longWindow || null;
    const pct5 = w5 ? Math.round(Number(w5.remainingPercent ?? w5.percentRemaining ?? 0)) : null;
    const pctW = wk ? Math.round(Number(wk.remainingPercent ?? wk.percentRemaining ?? 0)) : null;
    const barPct = pct5 !== null ? pct5 : (pctW !== null ? pctW : 0);
    const resetStr = fmtResetCountdown(w5?.resetTime || wk?.resetTime);
    return `
      <div class="hq-row">
        <div class="hq-top">
          <span class="hq-name">${escapeHtml(p.label || p.name || 'Quota Pool')}</span>
          <span class="hq-vals">
            ${pct5 !== null ? `<span>5h <b>${pct5}%</b></span>` : ''}
            ${pctW !== null ? `<span>周 <b>${pctW}%</b></span>` : ''}
            ${resetStr ? `<span>${escapeHtml(resetStr)}</span>` : ''}
          </span>
        </div>
        <div class="bar-track">
          <div class="bar-fill" style="width:${Math.max(0, Math.min(100, barPct))}%;background:${colorForQuotaPct(barPct)}"></div>
        </div>
      </div>
    `;
  }).join('');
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
  const cum = tel.cumulative || {};
  const effLimit = resolveEffectiveLimit(latest.contextLimit);
  const pct = effLimit > 0 ? Math.min(100, (latest.contextUsed / effLimit) * 100) : 0;
  const peakUsed = Math.max(latest.contextUsed, ...((tel.turns || []).map((t) => t.contextUsed || 0)));
  const remaining = Math.max(0, effLimit - latest.contextUsed);

  // 1. Context Window
  document.getElementById('ctx-used-k').textContent = fmtAlwaysK(latest.contextUsed);
  document.getElementById('ctx-limit-k').textContent = fmtAlwaysK(effLimit, { wholeIfExact: true });
  const pctBadge = document.getElementById('ctx-pct-badge');
  pctBadge.textContent = `${pct.toFixed(1)}%`;
  pctBadge.style.color = colorForContextPct(pct);

  const barFill = document.getElementById('ctx-bar-fill');
  barFill.style.width = `${pct.toFixed(1)}%`;
  barFill.style.background = colorForContextPct(pct);

  document.getElementById('ctx-peak').textContent = fmtAlwaysK(peakUsed);
  document.getElementById('ctx-remaining').textContent = `余 ${fmtAlwaysK(remaining)}`;
  document.getElementById('ctx-compacted-tag').hidden = !latest.compacted;
  document.getElementById('btn-edit-ctx-limit').textContent =
    state.customContextLimitK > 0
      ? `${state.customContextLimitK}K ✎`
      : `原生 ${fmtAlwaysK(effLimit, { wholeIfExact: true })} ✎`;

  // 2. Context Breakdown
  renderContextBreakdown(tel.contextBreakdown);

  // 3. Cache
  document.getElementById('cache-turn-pct').textContent = `${Number(latest.cacheHitRate || 0).toFixed(1)}%`;
  document.getElementById('cache-cum-pct').textContent = `${Number(cum.cacheHitRate || 0).toFixed(1)}%`;
  document.getElementById('cache-turn-read').textContent = fmtCompact(latest.cacheReadTokens || 0);
  document.getElementById('cache-turn-new').textContent = fmtCompact(latest.inputTokens || 0);
  document.getElementById('cache-ratio-meta').textContent = `累计读 ${fmtCompact(cum.cacheReadTokens || 0)}`;

  // 4. Inline Quota
  renderHomeQuota(data.quota);

  // 5. Recent Steps (last 6 steps with HH:MM:SS)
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

/* ==================== RENDER: QUOTA TAB ==================== */

function renderQuotaTab(quota) {
  const listEl = document.getElementById('quota-pools-list');
  const metaEl = document.getElementById('quota-meta-line');
  const pools = quota?.pools || [];

  if (quota?.fetchedAt) {
    metaEl.textContent = `最近同步：${fmtTime(quota.fetchedAt)}${quota.cached ? '（缓存）' : ''}`;
  }

  if (!pools.length) {
    listEl.innerHTML = `<div class="empty-card">${escapeHtml(quota?.error || '暂未获取到额度池信息')}</div>`;
    return;
  }

  listEl.innerHTML = pools.map((p) => {
    const windows = [];
    if (p.fiveHour || p.shortWindow) {
      const w = p.fiveHour || p.shortWindow;
      windows.push({ label: '5 小时滑动窗口', pct: Math.round(Number(w.remainingPercent ?? w.percentRemaining ?? 0)), reset: w.resetTime });
    }
    if (p.weekly || p.longWindow) {
      const w = p.weekly || p.longWindow;
      windows.push({ label: '周额度池', pct: Math.round(Number(w.remainingPercent ?? w.percentRemaining ?? 0)), reset: w.resetTime });
    }
    return `
      <div class="quota-pool">
        <div class="quota-pool-head">
          <span>${escapeHtml(p.label || p.name || 'Quota Pool')}</span>
          <span class="muted-xs">${escapeHtml(p.tier || '')}</span>
        </div>
        ${windows.map((w) => `
          <div class="quota-win">
            <div class="quota-win-row">
              <span>${w.label}</span>
              <span><b>${w.pct}%</b>${w.reset ? ` · ${fmtResetCountdown(w.reset)}后重置` : ''}</span>
            </div>
            <div class="bar-track">
              <div class="bar-fill" style="width:${Math.max(0, Math.min(100, w.pct))}%;background:${colorForQuotaPct(w.pct)}"></div>
            </div>
          </div>
        `).join('')}
      </div>
    `;
  }).join('');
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

async function fetchQuota({ force = true } = {}) {
  const res = await apiFetch(`/api/quota?force=${force ? '1' : '0'}`);
  if (!res.ok) return;
  const data = await res.json();
  state.quotaData = data.quota;
  renderQuotaTab(data.quota);
  renderHomeQuota(data.quota);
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
    if (state.quotaData) renderQuotaTab(state.quotaData);
    else void fetchQuota({ force: false });
  }
}

function initEvents() {
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  document.getElementById('btn-goto-calls').addEventListener('click', () => switchTab('calls'));
  document.getElementById('home-quota-card').addEventListener('click', () => switchTab('quota'));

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
    else if (state.activeTab === 'quota') void fetchQuota({ force: true });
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

  // Context Limit Editor
  const editor = document.getElementById('ctx-limit-editor');
  const inputK = document.getElementById('input-ctx-limit-k');
  document.getElementById('btn-edit-ctx-limit').addEventListener('click', () => {
    editor.hidden = !editor.hidden;
    if (!editor.hidden) {
      inputK.value = state.customContextLimitK > 0 ? String(state.customContextLimitK) : '';
      inputK.focus();
    }
  });
  document.getElementById('btn-save-ctx-limit').addEventListener('click', () => {
    const v = Number(inputK.value);
    if (Number.isFinite(v) && v >= 10) {
      state.customContextLimitK = Math.round(v);
      saveCustomContextLimitK(state.customContextLimitK);
      editor.hidden = true;
      if (state.liveData) renderOverview(state.liveData);
    }
  });
  document.getElementById('btn-reset-ctx-limit').addEventListener('click', () => {
    state.customContextLimitK = 0;
    saveCustomContextLimitK(0);
    editor.hidden = true;
    if (state.liveData) renderOverview(state.liveData);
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

  document.getElementById('btn-refresh-quota').addEventListener('click', () => void fetchQuota({ force: true }));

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
setInterval(() => {
  if (state.autoPoll && (state.activeTab === 'overview' || state.activeTab === 'calls')) {
    void fetchLive({ forceQuota: false });
  }
}, 2500);
