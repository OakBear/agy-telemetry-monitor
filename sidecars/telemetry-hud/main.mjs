import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadConversationCatalog } from './lib/catalog.mjs';
import { readConversationTelemetry } from './lib/telemetry.mjs';
import { readModelDetailStats, readUsageStats, readHourlyStats } from './lib/stats.mjs';
import { readQuotaSummary } from './lib/quota.mjs';
import {
  clearQuotaHistory,
  exportQuotaHistory,
  getQuotaHistoryCount,
  getStorageInfo,
  loadQuotaConfig,
  readQuotaHistory,
  saveQuotaConfig,
} from './lib/quota-history.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');

// Load Antigravity's bundled sidecar_sdk (with fallback for standalone CLI testing).
let SidecarApp;
let Response;
try {
  ({ SidecarApp, Response } = await import('sidecar_sdk'));
} catch {
  const sdkPath = path.join(
    os.homedir(),
    '.gemini',
    'config',
    'node_modules',
    'sidecar_sdk',
    'index.mjs'
  );
  ({ SidecarApp, Response } = await import(pathToFileURL(sdkPath).href));
}

function readPublic(filename) {
  return readFileSync(path.join(PUBLIC_DIR, filename), 'utf8');
}

const app = new SidecarApp();

/* ==================== ADAPTIVE BACKGROUND QUOTA COLLECTOR ==================== */
const collectorState = {
  config: loadQuotaConfig(),
  mode: 'active', // 'active' | 'idle' | 'paused'
  activitySource: 'startup', // 'ui' | 'conversation' | 'startup' | 'none'
  lastUiActivityAt: Date.now(),
  lastConvoActivityAt: 0,
  lastConvoCheckAt: 0,
  lastPollAt: 0,
  nextPollAt: 0,
  lastError: '',
  polling: false,
  timer: null,
};

function touchUiActivity() {
  const wasIdle = collectorState.mode === 'idle';
  collectorState.lastUiActivityAt = Date.now();
  collectorState.activitySource = 'ui';
  if (wasIdle && collectorState.config.enabled) {
    // Switching from idle back to active: reschedule immediately.
    scheduleNextCollectorTick({ immediateIfStale: true });
  }
}

async function refreshConvoActivity() {
  const now = Date.now();
  if (now - collectorState.lastConvoCheckAt < 30000) return;
  collectorState.lastConvoCheckAt = now;
  try {
    const { conversations } = await loadConversationCatalog();
    const latest = conversations[0]?.updatedAt || 0;
    if (latest > collectorState.lastConvoActivityAt) {
      collectorState.lastConvoActivityAt = latest;
    }
  } catch {
    /* ignore */
  }
}

function evaluateSamplingMode() {
  const cfg = collectorState.config;
  if (!cfg.enabled) {
    collectorState.mode = 'paused';
    return { mode: 'paused', intervalSec: 0, lastActivityAt: 0 };
  }
  const now = Date.now();
  const uiAt = collectorState.lastUiActivityAt || 0;
  const convoAt = collectorState.lastConvoActivityAt || 0;
  const lastActivityAt = Math.max(uiAt, convoAt);
  const idleMs = cfg.idleThresholdMin * 60 * 1000;
  const isActive = lastActivityAt > 0 && now - lastActivityAt <= idleMs;

  if (isActive) {
    collectorState.mode = 'active';
    collectorState.activitySource = uiAt >= convoAt ? 'ui' : 'conversation';
    return { mode: 'active', intervalSec: cfg.activeIntervalSec, lastActivityAt };
  }
  collectorState.mode = 'idle';
  collectorState.activitySource = 'none';
  return { mode: 'idle', intervalSec: cfg.idleIntervalSec, lastActivityAt };
}

function getEffectiveQuotaTiming() {
  const { mode, intervalSec } = evaluateSamplingMode();
  const cfg = collectorState.config;
  const maxAgeMs =
    mode === 'paused' || intervalSec <= 0
      ? 60 * 60 * 1000
      : Math.max(15000, intervalSec * 1000);
  const minRecordIntervalMs =
    mode === 'paused' || intervalSec <= 0 ? 60 * 60 * 1000 : Math.max(15000, intervalSec * 1000 - 2000);
  return {
    mode,
    intervalSec,
    record: Boolean(cfg.enabled && mode !== 'paused' && intervalSec > 0),
    maxAgeMs,
    minRecordIntervalMs,
  };
}

function getCollectorStatus() {
  const { mode, intervalSec, lastActivityAt } = evaluateSamplingMode();
  return {
    config: collectorState.config,
    passiveOnly: Boolean(collectorState.config.passiveOnly),
    mode,
    currentIntervalSec: intervalSec,
    intervalSec, // backwards-compatible field
    lastActivityAt,
    activitySource: collectorState.activitySource,
    lastPollAt: collectorState.lastPollAt,
    nextPollAt: collectorState.config.passiveOnly ? 0 : collectorState.nextPollAt,
    lastError: collectorState.lastError,
    historyCount: getQuotaHistoryCount(),
    storage: getStorageInfo(),
  };
}

function scheduleNextCollectorTick({ immediateIfStale = false } = {}) {
  if (collectorState.timer) {
    clearTimeout(collectorState.timer);
    collectorState.timer = null;
  }
  const cfg = collectorState.config;
  // Passive mode: NEVER schedule active background RPC polling.
  if (cfg.passiveOnly) {
    collectorState.nextPollAt = 0;
    return;
  }
  const { mode, intervalSec } = evaluateSamplingMode();
  if (mode === 'paused' || intervalSec <= 0) {
    collectorState.nextPollAt = 0;
    if (cfg.enabled && mode === 'idle') {
      collectorState.timer = setTimeout(() => {
        void (async () => {
          await refreshConvoActivity();
          scheduleNextCollectorTick({ immediateIfStale: true });
        })();
      }, 60 * 1000);
      if (collectorState.timer.unref) collectorState.timer.unref();
    }
    return;
  }

  const now = Date.now();
  const elapsed = now - (collectorState.lastPollAt || 0);
  const delayMs = immediateIfStale && elapsed >= intervalSec * 1000 ? 250 : intervalSec * 1000;
  collectorState.nextPollAt = now + delayMs;
  collectorState.timer = setTimeout(() => {
    void runCollectorTick();
  }, delayMs);
  if (collectorState.timer.unref) collectorState.timer.unref();
}

async function runCollectorTick({ forceSample = false } = {}) {
  if (collectorState.polling) return;
  collectorState.polling = true;
  try {
    await refreshConvoActivity();
    const timing = getEffectiveQuotaTiming();
    if (forceSample || (!collectorState.config.passiveOnly && timing.mode !== 'paused' && timing.intervalSec > 0)) {
      const q = await readQuotaSummary({
        force: true,
        record: true,
        minRecordIntervalMs: timing.minRecordIntervalMs,
        forceRecord: forceSample,
      });
      collectorState.lastPollAt = Date.now();
      collectorState.lastError = q ? '' : '未获取到额度数据';
    }
  } catch (err) {
    collectorState.lastError = err?.message || '轮询失败';
  } finally {
    collectorState.polling = false;
    scheduleNextCollectorTick({ immediateIfStale: false });
  }
}

function updateCollectorConfig(patch = {}) {
  collectorState.config = saveQuotaConfig(patch);
  scheduleNextCollectorTick({ immediateIfStale: false });
  return getCollectorStatus();
}

// Only start background active polling if user explicitly disables passiveOnly.
if (!collectorState.config.passiveOnly && collectorState.config.enabled) {
  void runCollectorTick({ forceSample: false });
}

app.page('/', () =>
  new Response(readPublic('index.html'), {
    contentType: 'text/html; charset=utf-8',
    headers: { 'Cache-Control': 'no-cache' },
  })
);

app.page('/styles.css', () =>
  new Response(readPublic('styles.css'), {
    contentType: 'text/css; charset=utf-8',
    headers: { 'Cache-Control': 'no-cache' },
  })
);

app.page('/app.js', () =>
  new Response(readPublic('app.js'), {
    contentType: 'application/javascript; charset=utf-8',
    headers: { 'Cache-Control': 'no-cache' },
  })
);

app.api(
  '/api/live',
  async (params) => {
    const requestedCid = String(params?.conversationId || '').trim();
    const forceQuota = String(params?.forceQuota || '') === '1';
    if (String(params?.active || '') !== '0') touchUiActivity();

    const timing = getEffectiveQuotaTiming();
    const [{ conversations }, quota] = await Promise.all([
      loadConversationCatalog(),
      readQuotaSummary({
        force: forceQuota,
        maxAgeMs: timing.maxAgeMs,
        record: timing.record,
        minRecordIntervalMs: timing.minRecordIntervalMs,
        forceRecord: forceQuota,
      }),
    ]);
    if (quota && quota.updatedAt) collectorState.lastPollAt = quota.updatedAt;

    const defaultCid =
      requestedCid ||
      app.config.conversationId ||
      conversations[0]?.conversationId ||
      '';

    const telemetry = defaultCid ? await readConversationTelemetry(defaultCid) : null;
    const activeConvo =
      conversations.find((c) => c.conversationId === defaultCid) || null;

    return {
      conversationId: defaultCid,
      conversationTitle: activeConvo?.title || (defaultCid ? `会话 ${defaultCid.slice(0, 8)}` : ''),
      conversationStatus: activeConvo?.status || 'IDLE',
      projectName: activeConvo?.projectName || '',
      telemetry,
      quota,
      collector: getCollectorStatus(),
      conversations: conversations.slice(0, 25).map((c) => ({
        conversationId: c.conversationId,
        title: c.title,
        projectName: c.projectName,
        status: c.status,
        updatedAt: c.updatedAt,
      })),
      serverTime: Date.now(),
    };
  },
  'GET'
);

app.api(
  '/api/stats',
  async (params) => {
    const preset = String(params?.preset || '7d');
    const start = String(params?.start || '');
    const end = String(params?.end || '');
    const [{ conversations, titleLookup }, quota] = await Promise.all([
      loadConversationCatalog(),
      readQuotaSummary(),
    ]);
    const projectLookup = new Map();
    for (const c of conversations) {
      if (c.conversationId && c.projectName) {
        projectLookup.set(c.conversationId, c.projectName);
      }
    }
    const stats = await readUsageStats({ preset, start, end, titleLookup, projectLookup });
    return { stats, quota };
  },
  'GET'
);

app.api(
  '/api/stats/model',
  async (params) => {
    const model = String(params?.model || 'unknown');
    const preset = String(params?.preset || '7d');
    const start = String(params?.start || '');
    const end = String(params?.end || '');
    const tab = String(params?.tab || 'turns');
    const page = Number(params?.page || 1);
    const pageSize = Number(params?.pageSize || 10);
    const [{ titleLookup }, quota] = await Promise.all([
      loadConversationCatalog(),
      readQuotaSummary(),
    ]);
    const detail = await readModelDetailStats({
      model,
      preset,
      start,
      end,
      tab,
      page,
      pageSize,
      titleLookup,
    });
    return { detail, quota };
  },
  'GET'
);

app.api(
  '/api/quota',
  async (params) => {
    if (String(params?.active || '') === '1') touchUiActivity();
    const force = String(params?.force || '0') === '1';
    const timing = getEffectiveQuotaTiming();
    const quota = await readQuotaSummary({
      force,
      maxAgeMs: timing.maxAgeMs,
      record: timing.record,
      minRecordIntervalMs: timing.minRecordIntervalMs,
      forceRecord: force,
    });
    if (quota && quota.updatedAt) collectorState.lastPollAt = quota.updatedAt;
    return { quota, collector: getCollectorStatus(), serverTime: Date.now() };
  },
  'GET'
);

app.api(
  '/api/quota/activity',
  async () => {
    touchUiActivity();
    return { collector: getCollectorStatus(), serverTime: Date.now() };
  },
  'POST'
);

app.api(
  '/api/quota/history',
  async (params) => {
    if (String(params?.active || '') === '1') touchUiActivity();
    const range = String(params?.range || '24h');
    const history = readQuotaHistory({ range });
    return { history, collector: getCollectorStatus(), serverTime: Date.now() };
  },
  'GET'
);

app.api(
  '/api/quota/history/export',
  async (params) => {
    const format = String(params?.format || 'csv').toLowerCase() === 'jsonl' ? 'jsonl' : 'csv';
    const range = String(params?.range || 'all');
    const out = exportQuotaHistory({ format, range });
    return new Response(out.body, {
      contentType: out.contentType,
      headers: {
        'Content-Disposition': `attachment; filename="${out.filename}"`,
        'Cache-Control': 'no-cache',
      },
    });
  },
  'GET'
);

app.api(
  '/api/quota/history/clear',
  async () => {
    const result = clearQuotaHistory();
    return { ...result, collector: getCollectorStatus(), serverTime: Date.now() };
  },
  'POST'
);

app.api(
  '/api/quota/config',
  async () => ({ collector: getCollectorStatus(), serverTime: Date.now() }),
  'GET'
);

app.api(
  '/api/quota/config',
  async (data) => {
    const patch = {};
    if (data?.enabled !== undefined) patch.enabled = Boolean(data.enabled);
    if (data?.passiveOnly !== undefined) patch.passiveOnly = Boolean(data.passiveOnly);
    if (data?.activeIntervalSec !== undefined) patch.activeIntervalSec = Number(data.activeIntervalSec);
    if (data?.idleIntervalSec !== undefined) patch.idleIntervalSec = Number(data.idleIntervalSec);
    if (data?.idleThresholdMin !== undefined) patch.idleThresholdMin = Number(data.idleThresholdMin);
    if (data?.retentionDays !== undefined) patch.retentionDays = Number(data.retentionDays);
    if (data?.recordOnChangeOnly !== undefined) patch.recordOnChangeOnly = Boolean(data.recordOnChangeOnly);
    if (data?.intervalSec !== undefined && patch.activeIntervalSec === undefined) {
      patch.activeIntervalSec = Number(data.intervalSec);
    }
    updateCollectorConfig(patch);
    if (String(data?.pollNow || '') === '1') {
      await runCollectorTick({ forceSample: true });
    }
    return { collector: getCollectorStatus(), serverTime: Date.now() };
  },
  'POST'
);

app.api(
  '/api/stats/hourly',
  async (params) => {
    const mode = String(params?.mode || '');
    const hours = Number(params?.hours || 24);
    const hourly = await readHourlyStats({ hours, mode });
    return { hourly, serverTime: Date.now() };
  },
  'GET'
);

await app.run();
