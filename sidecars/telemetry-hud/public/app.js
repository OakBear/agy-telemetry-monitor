// Telemetry Monitor Frontend (Zero-dependency ES Module for Antigravity Aux Pane)

const RING_CIRCUMFERENCE = 2 * Math.PI * 40; // r=40
const CTX_LIMIT_STORAGE_KEY = 'agy_telemetry_ctx_limit_k';
const DEFAULT_CUSTOM_LIMIT_K = 512; // Default 512K soft context window ceiling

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
    if (Number.isFinite(n) && n >= 0) return n; // 0 = use native model limit
  } catch {
    /* ignore */
  }
  return DEFAULT_CUSTOM_LIMIT_K;
}

function saveCustomContextLimitK(valK) {
  try {
    window.localStorage.setItem(CTX_LIMIT_STORAGE_KEY, String(valK));
  } catch {
    /* ignore */
  }
}

const state = {
  activeTab: 'live',
  autoPoll: true,
  hostConversationId: (window.sidecar && window.sidecar.conversationId) || '',
  selectedConversationId: (window.sidecar && window.sidecar.conversationId) || '',
  customContextLimitK: loadCustomContextLimitK(), // 512 by default; 0 means native limit
  sparkMetric: 'contextUsed',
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
  if (wholeIfExact && Math.abs(k - Math.round(k)) < 0.05) {
    return `${Math.round(k)}K`;
  }
  if (k >= 100) return `${k.toFixed(1).replace(/\.0$/, '')}K`;
  return `${k.toFixed(1)}K`;
}

function resolveEffectiveLimit(nativeLimit) {
  if (state.customContextLimitK > 0) {
    return state.customContextLimitK * 1000;
  }
  return Number(nativeLimit || 512000);
}

function fmtTime(tsMs) {
  if (!tsMs) return '--:--:--';
  const d = new Date(tsMs);
  if (Number.isNaN(d.getTime())) return '--:--:--';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function fmtDateTime(tsMs) {
  if (!tsMs) return '--';
  const d = new Date(tsMs);
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const da = String(d.getDate()).padStart(2, '0');
  return `${mo}-${da} ${fmtTime(tsMs)}`;
}

function getTodayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function getDaysAgoIso(days) {
  const d = new Date(Date.now() - days * 86400000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function fmtResetCountdown(resetTime) {
  if (!resetTime) return '';
  const targetMs = Date.parse(resetTime);
  if (!Number.isFinite(targetMs)) return '';
  const diffMs = targetMs - Date.now();
  if (diffMs <= 0) return '即将刷新';
  const totalMins = Math.ceil(diffMs / 60000);
  const days = Math.floor(totalMins / (60 * 24));
  const hours = Math.floor((totalMins % (60 * 24)) / 60);
  const mins = totalMins % 60;
  if (days > 0) return `${days}d ${hours}h 后重置`;
  if (hours > 0) return `${hours}h ${mins}m 后重置`;
  return `${mins}m 后重置`;
}

function ctxColorByRatio(ratioPct) {
  if (ratioPct >= 85) return 'var(--danger)';
  if (ratioPct >= 62) return 'var(--warn)';
  return 'var(--ok)';
}

function cacheClass(rate) {
  if (rate >= 70) return 'c-ok';
  if (rate >= 40) return 'c-warn';
  return 'c-danger';
}

function quotaUsedColor(usedPct) {
  if (usedPct >= 80) return 'var(--danger)';
  if (usedPct >= 50) return 'var(--warn)';
  return 'var(--ok)';
}

function setFooter(msg) {
  const st = document.getElementById('footer-status');
  const tm = document.getElementById('footer-time');
  if (st) st.textContent = msg;
  if (tm) tm.textContent = fmtTime(Date.now());
}

// ==================== DATA LOADERS ====================

async function loadLive({ forceQuota = false } = {}) {
  const qs = new URLSearchParams();
  if (state.selectedConversationId) qs.set('conversationId', state.selectedConversationId);
  if (forceQuota) qs.set('forceQuota', '1');
  try {
    const res = await apiFetch(`/api/live?${qs.toString()}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    state.liveData = data;
    if (!state.selectedConversationId && data.conversationId) {
      state.selectedConversationId = data.conversationId;
    }
    if (data.quota) {
      state.quotaData = data.quota;
    }
    renderLive();
    if (state.activeTab === 'quota') renderQuotaTab();
    setFooter(data.telemetry ? `已同步 · ${data.telemetry.source}` : '就绪');
  } catch (err) {
    setFooter(`同步失败: ${err.message}`);
  }
}

async function loadAnalytics() {
  if (state.selectedModel) {
    await loadModelDetail();
    return;
  }
  const qs = new URLSearchParams({ preset: state.preset });
  if (state.preset === 'custom') {
    if (state.startDate) qs.set('start', state.startDate);
    if (state.endDate) qs.set('end', state.endDate);
  }
  try {
    setFooter('加载统计中…');
    const res = await apiFetch(`/api/stats?${qs.toString()}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    state.statsData = data.stats;
    if (data.quota) state.quotaData = data.quota;
    renderAnalyticsOverview();
    setFooter('统计已更新');
  } catch (err) {
    setFooter(`统计失败: ${err.message}`);
  }
}

async function loadModelDetail() {
  if (!state.selectedModel) return;
  const qs = new URLSearchParams({
    model: state.selectedModel,
    preset: state.preset,
    tab: state.detailTab,
    page: String(state.detailPage),
    pageSize: '12',
  });
  if (state.preset === 'custom') {
    if (state.startDate) qs.set('start', state.startDate);
    if (state.endDate) qs.set('end', state.endDate);
  }
  try {
    setFooter('加载模型明细…');
    const res = await apiFetch(`/api/stats/model?${qs.toString()}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    state.modelDetail = data.detail;
    if (data.quota) state.quotaData = data.quota;
    renderModelDetail();
    setFooter('模型明细已更新');
  } catch (err) {
    setFooter(`模型明细失败: ${err.message}`);
  }
}

async function loadQuota({ force = true } = {}) {
  try {
    setFooter('刷新额度池…');
    const res = await apiFetch(`/api/quota?force=${force ? '1' : '0'}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    state.quotaData = data.quota;
    renderQuotaTab();
    renderLiveQuotaMini();
    setFooter('额度池已更新');
  } catch (err) {
    setFooter(`额度获取失败: ${err.message}`);
  }
}

// ==================== RENDERERS: LIVE TAB ====================

function renderLive() {
  const data = state.liveData;
  if (!data) return;

  // Conversation dropdown
  const select = document.getElementById('convo-select');
  const convos = data.conversations || [];
  const currentCid = state.selectedConversationId || data.conversationId || '';
  const optionsHtml = convos
    .map((c) => {
      const prefix = c.status === 'RUNNING' ? '● ' : '';
      const hostTag = c.conversationId === state.hostConversationId ? ' [当前]' : '';
      return `<option value="${escapeHtml(c.conversationId)}" ${c.conversationId === currentCid ? 'selected' : ''}>${escapeHtml(prefix + c.title + hostTag)}</option>`;
    })
    .join('');
  if (select && select.innerHTML !== optionsHtml) {
    select.innerHTML = optionsHtml || `<option value="">暂无会话</option>`;
  }

  const followBtn = document.getElementById('btn-follow-host');
  if (followBtn) {
    followBtn.hidden = !(
      state.hostConversationId &&
      currentCid &&
      state.hostConversationId !== currentCid
    );
  }

  const dot = document.getElementById('live-dot');
  if (dot) {
    dot.classList.toggle('paused', !state.autoPoll);
    dot.classList.toggle('running', state.autoPoll && data.conversationStatus === 'RUNNING');
  }

  const tel = data.telemetry;
  const modelPill = document.getElementById('active-model-pill');
  if (modelPill) {
    modelPill.textContent =
      tel?.activeModel && tel.activeModel !== 'Unknown' ? tel.activeModel : 'Antigravity';
  }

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
  const turns = tel.turns || [];

  // Context Ring (K-based, default 512K ceiling, customizable)
  const nativeLimit = Number(latest.contextLimit || 512000);
  const effLimit = resolveEffectiveLimit(nativeLimit);
  const usedTok = Number(latest.contextUsed || 0);
  const ratioPct = effLimit > 0 ? Math.min(100, (usedTok / effLimit) * 100) : 0;
  const ringClr = ctxColorByRatio(ratioPct);

  const ring = document.getElementById('ctx-ring-fill');
  if (ring) {
    ring.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - ratioPct / 100));
    ring.style.stroke = ringClr;
  }

  const usedEl = document.getElementById('ctx-used-k');
  usedEl.textContent = fmtAlwaysK(usedTok);
  usedEl.style.color = ringClr;
  usedEl.title = `${usedTok.toLocaleString()} tokens`;

  const limitEl = document.getElementById('ctx-limit-k');
  limitEl.textContent = `/ ${fmtAlwaysK(effLimit, { wholeIfExact: true })}`;
  limitEl.title =
    state.customContextLimitK > 0
      ? `自定义上限 ${fmtAlwaysK(effLimit, { wholeIfExact: true })}（模型原生 ${fmtAlwaysK(nativeLimit, { wholeIfExact: true })}）`
      : `模型原生上限 ${fmtAlwaysK(nativeLimit, { wholeIfExact: true })}`;

  const limitBtn = document.getElementById('btn-edit-ctx-limit');
  if (limitBtn) {
    limitBtn.textContent =
      state.customContextLimitK > 0
        ? `${state.customContextLimitK}K ✎`
        : `原生 ${fmtAlwaysK(nativeLimit, { wholeIfExact: true })} ✎`;
  }

  document.getElementById('ctx-compacted-tag').hidden = !latest.compacted;

  let peakUsed = usedTok;
  for (const t of turns) {
    if (!t.compacted && Number(t.contextUsed || 0) > peakUsed) {
      peakUsed = Number(t.contextUsed || 0);
    }
  }
  document.getElementById('ctx-peak').textContent = fmtAlwaysK(peakUsed);

  const remEl = document.getElementById('ctx-remaining');
  const diffTok = effLimit - usedTok;
  if (diffTok >= 0) {
    remEl.textContent = `余 ${fmtAlwaysK(diffTok)}`;
    remEl.className = '';
  } else {
    remEl.textContent = `超 +${fmtAlwaysK(Math.abs(diffTok))}`;
    remEl.className = 'c-danger';
  }

  // Speed & Latency
  document.getElementById('live-source-tag').textContent =
    tel.source === 'sqlite' ? 'Native DB' : 'Transcript';
  document.getElementById('speed-overall').textContent =
    latest.overallTokPerSec > 0 ? latest.overallTokPerSec.toFixed(1) : '--';
  document.getElementById('speed-stream-badge').textContent =
    latest.streamTokPerSec > 0 ? `流式 ${latest.streamTokPerSec.toFixed(1)}` : '流式 --';
  document.getElementById('metric-ttft').textContent =
    latest.ttftSec > 0 ? `${latest.ttftSec.toFixed(2)}s` : '--';

  const turnCacheEl = document.getElementById('metric-turn-cache');
  const turnPrompt = Number(latest.inputTokens || 0) + Number(latest.cacheReadTokens || 0);
  turnCacheEl.textContent = fmtCompact(latest.cacheReadTokens || 0);
  turnCacheEl.className = `pair-val ${cacheClass(latest.cacheHitRate || 0)}`;
  turnCacheEl.title = `命中 ${Number(latest.cacheReadTokens || 0).toLocaleString()} / 提示 ${turnPrompt.toLocaleString()} (${Number(latest.cacheHitRate || 0).toFixed(1)}%)`;

  document.getElementById('metric-turn-out').textContent = fmtCompact(latest.outputTokens || 0);
  document.getElementById('metric-think-vis').textContent =
    `${fmtCompact(latest.thinkingTokens || 0)} / ${fmtCompact(latest.visibleOutTokens || 0)}`;

  // Cumulative Strip (all K/M)
  document.getElementById('cum-turns-label').textContent =
    `${cum.turns || 0} 轮${cum.compactions ? ` · 压缩 ${cum.compactions} 次` : ''}`;
  const cumCacheEl = document.getElementById('cum-cache-tok');
  cumCacheEl.textContent = fmtCompact(cum.cacheReadTokens || 0);
  cumCacheEl.className = `cum-val ${cacheClass(cum.cacheHitRate || 0)}`;
  cumCacheEl.title = `累计缓存命中率 ${Number(cum.cacheHitRate || 0).toFixed(1)}%`;

  document.getElementById('cum-avg-speed').textContent =
    `${cum.avgOverallTokPerSec ? `${cum.avgOverallTokPerSec}` : '--'} / ${cum.avgTtftSec ? `${cum.avgTtftSec}s` : '--'}`;
  document.getElementById('cum-in-tok').textContent = fmtCompact(cum.inputTokens || 0);
  document.getElementById('cum-out-tok').textContent = fmtCompact(cum.outputTokens || 0);

  // Sparkline
  renderSparkline(turns, effLimit);

  // Swarm / Subagents
  const swarmCard = document.getElementById('swarm-card');
  const swarmMembers = tel.swarmMembers || [];
  if (swarmMembers.length > 0) {
    swarmCard.hidden = false;
    document.getElementById('swarm-count').textContent = `${swarmMembers.length} 成员`;
    document.getElementById('swarm-list').innerHTML = swarmMembers
      .map(
        (m) => `
        <div class="swarm-row">
          <span><b>${escapeHtml(m.name)}</b> · <span class="muted-xs">${escapeHtml(m.role)}</span></span>
          <span class="tag" style="background:color-mix(in srgb, ${m.phase === 'RUNNING' ? 'var(--ok)' : 'var(--warn)'} 18%, transparent); color:${m.phase === 'RUNNING' ? 'var(--ok)' : 'var(--warn)'}">${escapeHtml(m.phase)}</span>
        </div>`
      )
      .join('');
  } else {
    swarmCard.hidden = true;
  }

  // Quota Mini Strip
  renderLiveQuotaMini();

  // Recent Turns Compact Table (dense, with HH:MM:SS timestamp, K values, up to 30 rows)
  const recent = [...turns].reverse().slice(0, 30);
  document.getElementById('turns-table-count').textContent = `最近 ${recent.length} / ${turns.length} 轮`;
  const tbody = document.getElementById('turns-tbody');
  tbody.innerHTML = recent
    .map((t) => {
      const tsStr = fmtTime(t.timestampMs);
      if (t.compacted) {
        return `<tr>
          <td>#${t.turn}</td>
          <td class="ts-col">${tsStr}</td>
          <td colspan="5" class="c-ok">/compact → ${fmtAlwaysK(t.contextUsed)}</td>
        </tr>`;
      }
      const turnRatio = effLimit > 0 ? (Number(t.contextUsed || 0) / effLimit) * 100 : 0;
      const promptSum = Number(t.inputTokens || 0) + Number(t.cacheReadTokens || 0);
      return `<tr>
        <td>#${t.turn}</td>
        <td class="ts-col">${tsStr}</td>
        <td class="num" style="color:${ctxColorByRatio(turnRatio)}" title="${Number(t.contextUsed || 0).toLocaleString()} / ${effLimit.toLocaleString()}">${fmtAlwaysK(t.contextUsed)}</td>
        <td class="num" title="综合 ${t.overallTokPerSec} tok/s · 流式 ${t.streamTokPerSec || 0} tok/s">${t.overallTokPerSec > 0 ? t.overallTokPerSec.toFixed(1) : '--'}</td>
        <td class="num" title="首字延迟 TTFT ${t.ttftSec}s · 总耗时 ${t.totalSec || 0}s">${t.ttftSec > 0 ? `${t.ttftSec.toFixed(1)}s` : '--'}</td>
        <td class="num ${cacheClass(t.cacheHitRate)}" title="缓存 ${Number(t.cacheReadTokens || 0).toLocaleString()} / ${promptSum.toLocaleString()} (${t.cacheHitRate.toFixed(1)}%)">${fmtCompact(t.cacheReadTokens)}</td>
        <td class="num" title="输出 ${Number(t.outputTokens || 0).toLocaleString()} (思考 ${Number(t.thinkingTokens || 0).toLocaleString()} / 可见 ${Number(t.visibleOutTokens || 0).toLocaleString()})">${fmtCompact(t.outputTokens)}</td>
      </tr>`;
    })
    .join('');
}

function renderSparkline(turns, effLimit) {
  const chart = document.getElementById('spark-chart');
  const readout = document.getElementById('spark-readout');
  if (!chart) return;

  const list = turns.slice(-30);
  if (list.length === 0) {
    chart.innerHTML = '<div class="muted-xs">暂无逐轮记录</div>';
    return;
  }

  const metric = state.sparkMetric;
  const maxVal =
    metric === 'contextUsed'
      ? Math.max(effLimit, ...list.map((t) => Number(t.contextUsed || 0)))
      : Math.max(1, ...list.map((t) => Number(t[metric] || 0)));

  chart.innerHTML = list
    .map((t, idx) => {
      const val = Number(t[metric] || 0);
      const hPct = Math.max(5, Math.min(100, (val / maxVal) * 100));
      let barColor = 'var(--accent)';
      if (metric === 'contextUsed') {
        const r = effLimit > 0 ? (val / effLimit) * 100 : 0;
        barColor = ctxColorByRatio(r);
      } else if (metric === 'cacheReadTokens') {
        barColor = t.cacheHitRate >= 70 ? 'var(--ok)' : t.cacheHitRate >= 40 ? 'var(--warn)' : 'var(--danger)';
      } else if (metric === 'overallTokPerSec') {
        barColor = 'var(--blue)';
      } else if (metric === 'ttftSec') {
        barColor = val >= 10 ? 'var(--warn)' : 'var(--purple)';
      }

      return `<div class="spark-col" data-idx="${idx}">
        <div class="spark-bar ${t.compacted ? 'compact-bar' : ''}" style="height:${hPct}%;background:${barColor}"></div>
      </div>`;
    })
    .join('');

  chart.querySelectorAll('.spark-col').forEach((col) => {
    col.addEventListener('mouseenter', () => {
      const t = list[Number(col.dataset.idx)];
      if (!t || !readout) return;
      const tsStr = fmtTime(t.timestampMs);
      if (t.compacted) {
        readout.textContent = `#${t.turn} ${tsStr} · /compact → ${fmtAlwaysK(t.contextUsed)}`;
        return;
      }
      readout.textContent = `#${t.turn} ${tsStr} · 上下文 ${fmtAlwaysK(t.contextUsed)}/${fmtAlwaysK(effLimit, { wholeIfExact: true })} · ${t.overallTokPerSec} t/s · TTFT ${t.ttftSec}s · 缓存 ${fmtCompact(t.cacheReadTokens)}`;
    });
  });
}

function renderLiveQuotaMini() {
  const card = document.getElementById('live-quota-card');
  const rows = document.getElementById('live-quota-rows');
  const groups = state.quotaData?.groups || [];
  if (!card || !rows) return;
  if (groups.length === 0) {
    card.hidden = true;
    return;
  }
  card.hidden = false;
  rows.innerHTML = groups
    .map((g) => {
      const p5 = g.fiveHour ? g.fiveHour.remainingPercent : null;
      const pw = g.weekly ? g.weekly.remainingPercent : null;
      return `<div class="quota-mini-row">
        <span><b>${escapeHtml(g.shortName)}</b></span>
        <span class="quota-mini-pills">
          ${p5 !== null ? `<span style="color:${quotaUsedColor(100 - p5)}">5h 余 ${p5.toFixed(1)}%</span>` : ''}
          ${pw !== null ? `<span style="color:${quotaUsedColor(100 - pw)}">周 余 ${pw.toFixed(1)}%</span>` : ''}
        </span>
      </div>`;
    })
    .join('');
}

// ==================== RENDERERS: ANALYTICS TAB ====================

function renderAnalyticsOverview() {
  const overviewEl = document.getElementById('analytics-overview');
  const detailEl = document.getElementById('analytics-model-detail');
  overviewEl.hidden = false;
  detailEl.hidden = true;

  const stats = state.statsData;
  if (!stats) return;

  const span = document.getElementById('stats-date-span');
  if (span) span.textContent = `${stats.range.startDate} ~ ${stats.range.endDate}`;

  const s = stats.summary;

  document.getElementById('stats-kpis').innerHTML = `
    <div class="kpi-card">
      <div class="kpi-lbl">总 Token 消耗</div>
      <div class="kpi-val" title="${s.totalTokens.toLocaleString()}">${fmtCompact(s.totalTokens)}</div>
      <div class="kpi-sub">均轮 ${fmtCompact(s.avgTokensPerTurn)}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-lbl">缓存读取总量</div>
      <div class="kpi-val ${cacheClass(s.cacheHitRate)}" title="缓存命中率 ${s.cacheHitRate.toFixed(1)}%">${fmtCompact(s.cacheReadTokens)}</div>
      <div class="kpi-sub">命中率 ${s.cacheHitRate.toFixed(1)}%</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-lbl">新输入 / 输出</div>
      <div class="kpi-val">${fmtCompact(s.inputTokens)} / ${fmtCompact(s.outputTokens)}</div>
      <div class="kpi-sub">提示合计 ${fmtCompact(s.totalPromptTokens)}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-lbl">调用轮次</div>
      <div class="kpi-val">${s.turns.toLocaleString()}</div>
      <div class="kpi-sub">${s.conversations} 会话 · ${s.toolCalls.toLocaleString()} 工具</div>
    </div>
  `;

  // Root vs subagent ratio (K/M labels, no %)
  const ratioCard = document.getElementById('ratio-card');
  if (s.totalTokens > 0) {
    ratioCard.hidden = false;
    const rootWidth = Math.round((s.rootTokens / s.totalTokens) * 100);
    document.getElementById('ratio-text').textContent =
      `主 ${fmtCompact(s.rootTokens)} · 子代理 ${fmtCompact(s.subagentTokens)}`;
    document.getElementById('ratio-root').style.width = `${rootWidth}%`;
    document.getElementById('ratio-sub').style.width = `${100 - rootWidth}%`;
  } else {
    ratioCard.hidden = true;
  }

  // Stacked Trend Chart
  document.getElementById('trend-title').textContent =
    stats.trend.granularity === 'hour' ? '24 小时消耗趋势' : '每日 Token 消耗趋势';
  const buckets = stats.trend.buckets || [];
  const trendChart = document.getElementById('trend-chart');
  const trendReadout = document.getElementById('trend-readout');

  if (buckets.length === 0) {
    trendChart.innerHTML = '<div class="muted-xs">选定时间范围内暂无消耗记录</div>';
  } else {
    const maxTok = Math.max(1, ...buckets.map((b) => b.totalTokens));
    trendChart.innerHTML = buckets
      .map((b, idx) => {
        const hTotal = (b.totalTokens / maxTok) * 100;
        const cPct = b.totalTokens > 0 ? (b.cacheReadTokens / b.totalTokens) * 100 : 0;
        const iPct = b.totalTokens > 0 ? (b.inputTokens / b.totalTokens) * 100 : 0;
        const oPct = Math.max(0, 100 - cPct - iPct);
        const showTick =
          buckets.length <= 10 ||
          idx === 0 ||
          idx === buckets.length - 1 ||
          idx % Math.ceil(buckets.length / 6) === 0;
        return `<div class="trend-col" data-idx="${idx}">
          <div class="trend-slot">
            ${
              b.totalTokens > 0
                ? `<div class="trend-stack" style="height:${Math.max(4, hTotal)}%">
                    <div class="seg-out" style="height:${oPct}%"></div>
                    <div class="seg-in" style="height:${iPct}%"></div>
                    <div class="seg-cache" style="height:${cPct}%"></div>
                  </div>`
                : ''
            }
          </div>
          <div class="trend-lbl">${showTick ? escapeHtml(b.label.slice(0, 5)) : ''}</div>
        </div>`;
      })
      .join('');

    trendChart.querySelectorAll('.trend-col').forEach((col) => {
      col.addEventListener('mouseenter', () => {
        const b = buckets[Number(col.dataset.idx)];
        if (b && trendReadout) {
          trendReadout.textContent = `${b.label} · 总 ${fmtCompact(b.totalTokens)} · 缓存 ${fmtCompact(b.cacheReadTokens)} · 新输入 ${fmtCompact(b.inputTokens)} · 输出 ${fmtCompact(b.outputTokens)} (${b.turns} 轮)`;
        }
      });
    });
  }

  // Models table (K/M values, hover shows cache %)
  const modelsBody = document.getElementById('models-tbody');
  if (!stats.byModel.length) {
    modelsBody.innerHTML = '<tr><td colspan="4" class="muted-xs">暂无模型记录</td></tr>';
  } else {
    modelsBody.innerHTML = stats.byModel
      .map((m) => {
        const clr = FAMILY_COLORS[m.family] || FAMILY_COLORS.other;
        return `<tr class="clickable-row" data-model="${escapeHtml(m.model)}">
          <td>
            <div class="model-cell">
              <span class="model-dot" style="background:${clr}"></span>
              <span title="${escapeHtml(m.model)}">${escapeHtml(m.label)}</span>
            </div>
            <div class="model-share-bar"><div class="model-share-fill" style="width:${Math.max(2, m.sharePercent)}%;background:${clr}"></div></div>
          </td>
          <td class="num">${m.turns}</td>
          <td class="num"><b>${fmtCompact(m.totalTokens)}</b></td>
          <td class="num ${cacheClass(m.cacheHitRate)}" title="缓存命中率 ${m.cacheHitRate.toFixed(1)}%">${fmtCompact(m.cacheReadTokens)}</td>
        </tr>`;
      })
      .join('');

    modelsBody.querySelectorAll('tr[data-model]').forEach((row) => {
      row.addEventListener('click', () => {
        state.selectedModel = row.dataset.model;
        state.detailTab = 'turns';
        state.detailPage = 1;
        loadModelDetail();
      });
    });
  }

  // Top Tools
  const toolsList = document.getElementById('tools-list');
  if (!stats.topTools.length) {
    toolsList.innerHTML = '<div class="muted-xs">暂无工具调用记录</div>';
  } else {
    toolsList.innerHTML = stats.topTools
      .map(
        (t) => `<div class="tool-row">
          <span class="tool-name" title="${escapeHtml(t.name)}">${escapeHtml(t.name)}</span>
          <div class="bar-track"><div class="bar-fill" style="width:${Math.max(4, t.sharePercent)}%"></div></div>
          <span class="tool-cnt">${t.count}</span>
        </div>`
      )
      .join('');
  }

  // Top Conversations
  const convosList = document.getElementById('top-convos-list');
  if (!stats.topConversations.length) {
    convosList.innerHTML = '<div class="muted-xs">暂无会话记录</div>';
  } else {
    convosList.innerHTML = stats.topConversations
      .map(
        (c) => `<div class="convo-row">
          <div class="convo-row-top">
            <span class="convo-title" title="${escapeHtml(c.title)}">${c.isSubagent ? '[子代理] ' : ''}${escapeHtml(c.title)}</span>
            <span class="convo-tok">${fmtCompact(c.totalTokens)}</span>
          </div>
          <div class="convo-row-bot">
            <span>${escapeHtml(c.primaryModel)} · ${c.turns} 轮 · 缓存 <b class="${cacheClass(c.cacheHitRate)}" title="命中率 ${c.cacheHitRate}%">${fmtCompact(c.cacheReadTokens)}</b></span>
            <span class="convo-actions">
              <button type="button" class="link-btn btn-inspect-cid" data-cid="${escapeHtml(c.conversationId)}">遥测</button>
              ${
                window.sidecar?.ui?.toggleConversation
                  ? `<button type="button" class="link-btn btn-jump-cid" data-cid="${escapeHtml(c.conversationId)}">打开</button>`
                  : ''
              }
            </span>
          </div>
        </div>`
      )
      .join('');

    convosList.querySelectorAll('.btn-inspect-cid').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.selectedConversationId = btn.dataset.cid;
        switchTab('live');
        loadLive();
      });
    });
    convosList.querySelectorAll('.btn-jump-cid').forEach((btn) => {
      btn.addEventListener('click', () => {
        window.sidecar?.ui?.toggleConversation?.(btn.dataset.cid);
      });
    });
  }
}

function renderModelDetail() {
  const overviewEl = document.getElementById('analytics-overview');
  const detailEl = document.getElementById('analytics-model-detail');
  overviewEl.hidden = true;
  detailEl.hidden = false;

  const d = state.modelDetail;
  if (!d) return;

  document.getElementById('detail-model-title').textContent = d.label;
  document.getElementById('stats-date-span').textContent = `${d.range.startDate} ~ ${d.range.endDate}`;

  const s = d.summary;
  document.getElementById('detail-kpis').innerHTML = `
    <div class="kpi-card">
      <div class="kpi-lbl">模型总消耗</div>
      <div class="kpi-val">${fmtCompact(s.totalTokens)}</div>
      <div class="kpi-sub">均轮 ${fmtCompact(s.avgTokensPerTurn)}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-lbl">缓存读取</div>
      <div class="kpi-val ${cacheClass(s.cacheHitRate)}">${fmtCompact(s.cacheReadTokens)}</div>
      <div class="kpi-sub">命中率 ${s.cacheHitRate.toFixed(1)}%</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-lbl">新输入 / 输出</div>
      <div class="kpi-val">${fmtCompact(s.inputTokens)} / ${fmtCompact(s.outputTokens)}</div>
      <div class="kpi-sub">主 ${s.rootTurns} · 子 ${s.subagentTurns}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-lbl">关联会话</div>
      <div class="kpi-val">${s.conversations}</div>
      <div class="kpi-sub">${s.turns} 轮 · ${s.toolCalls} 工具</div>
    </div>
  `;

  const toolsCard = document.getElementById('detail-tools-card');
  if (d.topTools.length > 0) {
    toolsCard.hidden = false;
    document.getElementById('detail-tools-chips').innerHTML = d.topTools
      .map((t) => `<span class="chip">${escapeHtml(t.name)} <b>${t.count}</b></span>`)
      .join('');
  } else {
    toolsCard.hidden = true;
  }

  document.querySelectorAll('#detail-tab-btns .seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.dtab === d.tab);
    if (btn.dataset.dtab === 'turns') btn.textContent = `调用明细 (${d.pagination.turnsTotal})`;
    if (btn.dataset.dtab === 'conversations') btn.textContent = `按对话 (${d.pagination.conversationsTotal})`;
  });

  document.getElementById('detail-page-meta').textContent = `共 ${d.pagination.totalItems} 条`;
  document.getElementById('detail-page-info').textContent = `第 ${d.pagination.page} / ${d.pagination.totalPages} 页`;
  document.getElementById('btn-page-prev').disabled = d.pagination.page <= 1;
  document.getElementById('btn-page-next').disabled = d.pagination.page >= d.pagination.totalPages;

  const thead = document.getElementById('detail-thead');
  const tbody = document.getElementById('detail-tbody');

  if (d.tab === 'turns') {
    thead.innerHTML = '<tr><th>时间</th><th>对话</th><th class="num">总消耗</th><th class="num">缓存</th></tr>';
    tbody.innerHTML = d.items.length
      ? d.items
          .map(
            (it) => `<tr>
              <td class="ts-col">${fmtDateTime(it.tsMs)}</td>
              <td title="${escapeHtml(it.title)}">${escapeHtml(it.title.slice(0, 20))}</td>
              <td class="num"><b>${fmtCompact(it.totalTokens)}</b></td>
              <td class="num ${cacheClass(it.cacheHitRate)}" title="命中率 ${it.cacheHitRate.toFixed(1)}%">${fmtCompact(it.cacheReadTokens)}</td>
            </tr>`
          )
          .join('')
      : '<tr><td colspan="4" class="muted-xs">暂无记录</td></tr>';
  } else {
    thead.innerHTML = '<tr><th>对话</th><th class="num">轮次</th><th class="num">总消耗</th><th class="num">缓存</th></tr>';
    tbody.innerHTML = d.items.length
      ? d.items
          .map(
            (c) => `<tr class="clickable-row" data-cid="${escapeHtml(c.conversationId)}">
              <td title="${escapeHtml(c.title)}">${escapeHtml(c.title.slice(0, 22))}</td>
              <td class="num">${c.turns}</td>
              <td class="num"><b>${fmtCompact(c.totalTokens)}</b></td>
              <td class="num ${cacheClass(c.cacheHitRate)}" title="命中率 ${c.cacheHitRate.toFixed(1)}%">${fmtCompact(c.cacheReadTokens)}</td>
            </tr>`
          )
          .join('')
      : '<tr><td colspan="4" class="muted-xs">暂无记录</td></tr>';

    tbody.querySelectorAll('tr[data-cid]').forEach((row) => {
      row.addEventListener('click', () => {
        state.selectedConversationId = row.dataset.cid;
        switchTab('live');
        loadLive();
      });
    });
  }
}

// ==================== RENDERERS: QUOTA TAB ====================

function renderQuotaTab() {
  const listEl = document.getElementById('quota-list');
  const emptyEl = document.getElementById('quota-empty');
  const groups = state.quotaData?.groups || [];

  if (groups.length === 0) {
    listEl.innerHTML = '';
    emptyEl.hidden = false;
    return;
  }
  emptyEl.hidden = true;

  const renderBucket = (label, bucket) => {
    if (!bucket) return '';
    const rem = Math.max(0, Math.min(100, Number(bucket.remainingPercent ?? 100)));
    const used = Math.max(0, Math.min(100, Number(bucket.usedPercent ?? 100 - rem)));
    const clr = quotaUsedColor(used);
    const reset = fmtResetCountdown(bucket.resetTime);
    return `<div class="quota-bucket">
      <div class="quota-bucket-row">
        <span><b>${label}</b> <span class="muted-xs">${escapeHtml(reset)}</span></span>
        <span class="quota-bucket-val" style="color:${clr}">余 ${rem.toFixed(1)}% <span class="muted-xs">(已用 ${used.toFixed(1)}%)</span></span>
      </div>
      <div class="bar-track"><div class="bar-fill" style="width:${Math.max(2, rem)}%;background:${clr}"></div></div>
      ${bucket.description ? `<div class="muted-xs">${escapeHtml(bucket.description)}</div>` : ''}
    </div>`;
  };

  listEl.innerHTML = groups
    .map(
      (g) => `<div class="quota-card">
        <div class="quota-group-head">
          <div class="quota-group-title">${escapeHtml(g.displayName)}</div>
          ${g.modelsSummary ? `<div class="quota-group-models">${escapeHtml(g.modelsSummary)}</div>` : ''}
        </div>
        ${renderBucket('5 小时滑动窗口', g.fiveHour)}
        ${renderBucket('周额度池', g.weekly)}
      </div>`
    )
    .join('');
}

// ==================== INTERACTIONS & LIFECYCLE ====================

function switchTab(tabId) {
  state.activeTab = tabId;
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    const active = btn.dataset.tab === tabId;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `tab-${tabId}`);
  });
  if (tabId === 'live') {
    loadLive();
  } else if (tabId === 'analytics') {
    loadAnalytics();
  } else if (tabId === 'quota') {
    if (state.quotaData) renderQuotaTab();
    loadQuota({ force: false });
  }
}

function bindEvents() {
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  document.getElementById('btn-refresh').addEventListener('click', async () => {
    const btn = document.getElementById('btn-refresh');
    btn.classList.add('spinning');
    try {
      if (state.activeTab === 'live') await loadLive({ forceQuota: true });
      else if (state.activeTab === 'analytics') await loadAnalytics();
      else await loadQuota({ force: true });
    } finally {
      setTimeout(() => btn.classList.remove('spinning'), 300);
    }
  });

  const autoBtn = document.getElementById('btn-auto-poll');
  autoBtn.classList.add('active');
  autoBtn.addEventListener('click', () => {
    state.autoPoll = !state.autoPoll;
    autoBtn.classList.toggle('active', state.autoPoll);
    document.getElementById('auto-poll-label').textContent = state.autoPoll ? 'AUTO' : 'PAUSED';
    document.getElementById('live-dot').classList.toggle('paused', !state.autoPoll);
  });

  const editorEl = document.getElementById('ctx-limit-editor');
  const limitInput = document.getElementById('input-ctx-limit-k');
  const closeLimitEditor = () => {
    if (editorEl) editorEl.hidden = true;
  };
  const applyLimitInput = () => {
    const raw = (limitInput?.value || '').trim();
    const num = raw === '' ? 0 : Number(raw);
    if (!Number.isFinite(num) || num < 0) return;
    state.customContextLimitK = Math.round(num);
    saveCustomContextLimitK(state.customContextLimitK);
    closeLimitEditor();
    renderLive();
  };

  document.getElementById('btn-edit-ctx-limit').addEventListener('click', () => {
    if (!editorEl) return;
    const willOpen = editorEl.hidden;
    editorEl.hidden = !willOpen;
    if (willOpen && limitInput) {
      const nativeK = Math.round(Number(state.liveData?.telemetry?.latest?.contextLimit || 512000) / 1000);
      limitInput.value = String(state.customContextLimitK > 0 ? state.customContextLimitK : nativeK);
      limitInput.focus();
      limitInput.select();
    }
  });

  document.getElementById('btn-save-ctx-limit').addEventListener('click', applyLimitInput);
  document.getElementById('btn-reset-ctx-limit').addEventListener('click', () => {
    state.customContextLimitK = 0;
    saveCustomContextLimitK(0);
    closeLimitEditor();
    renderLive();
  });
  if (limitInput) {
    limitInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') applyLimitInput();
      else if (e.key === 'Escape') closeLimitEditor();
    });
  }

  document.getElementById('convo-select').addEventListener('change', (e) => {
    state.selectedConversationId = e.target.value;
    loadLive();
  });

  document.getElementById('btn-follow-host').addEventListener('click', () => {
    if (state.hostConversationId) {
      state.selectedConversationId = state.hostConversationId;
      loadLive();
    }
  });

  document.querySelectorAll('#spark-metric-tabs .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.sparkMetric = btn.dataset.metric;
      document.querySelectorAll('#spark-metric-tabs .seg-btn').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
      if (state.liveData?.telemetry?.turns) {
        const effLimit = resolveEffectiveLimit(state.liveData.telemetry.latest?.contextLimit);
        renderSparkline(state.liveData.telemetry.turns, effLimit);
      }
    });
  });

  document.getElementById('btn-goto-quota').addEventListener('click', () => switchTab('quota'));
  document.getElementById('btn-refresh-quota').addEventListener('click', () => loadQuota({ force: true }));

  // Analytics range presets
  document.getElementById('date-start').value = state.startDate;
  document.getElementById('date-end').value = state.endDate;

  document.querySelectorAll('#preset-tabs .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.preset = btn.dataset.preset;
      state.detailPage = 1;
      document.querySelectorAll('#preset-tabs .seg-btn').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
      document.getElementById('custom-dates-row').hidden = state.preset !== 'custom';
      if (state.preset !== 'custom') loadAnalytics();
    });
  });

  document.getElementById('btn-apply-dates').addEventListener('click', () => {
    state.startDate = document.getElementById('date-start').value;
    state.endDate = document.getElementById('date-end').value;
    state.detailPage = 1;
    loadAnalytics();
  });

  // Model drilldown
  document.getElementById('btn-back-overview').addEventListener('click', () => {
    state.selectedModel = null;
    loadAnalytics();
  });

  document.querySelectorAll('#detail-tab-btns .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.detailTab = btn.dataset.dtab;
      state.detailPage = 1;
      loadModelDetail();
    });
  });

  document.getElementById('btn-page-prev').addEventListener('click', () => {
    if (state.detailPage > 1) {
      state.detailPage -= 1;
      loadModelDetail();
    }
  });

  document.getElementById('btn-page-next').addEventListener('click', () => {
    const maxP = state.modelDetail?.pagination?.totalPages || 1;
    if (state.detailPage < maxP) {
      state.detailPage += 1;
      loadModelDetail();
    }
  });
}

// Start
bindEvents();
loadLive();

setInterval(() => {
  if (!state.autoPoll || document.visibilityState !== 'visible') return;
  if (state.activeTab === 'live') {
    loadLive();
  }
}, 2500);
