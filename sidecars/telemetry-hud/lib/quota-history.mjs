import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Prefer sibling sidecar_data/ directory next to the plugin install root when writable,
// falling back to ~/.local/share/agy-telemetry-monitor for standard installs.
const SIBLING_DATA_ROOT = path.resolve(__dirname, '../../../../sidecar_data');
const DEFAULT_DATA_DIR = fs.existsSync(SIBLING_DATA_ROOT)
  ? path.join(SIBLING_DATA_ROOT, 'agy-telemetry-monitor')
  : path.join(os.homedir(), '.local', 'share', 'agy-telemetry-monitor');

const DATA_DIR = String(process.env.AGY_TELEMETRY_DATA_DIR || DEFAULT_DATA_DIR).trim();
const HISTORY_FILE = path.join(DATA_DIR, 'quota-history.jsonl');
const CONFIG_FILE = path.join(DATA_DIR, 'quota-config.json');

const RANGE_MS = {
  '1h': 60 * 60 * 1000,
  '6h': 6 * 60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '14d': 14 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
  all: Infinity,
};

const VALID_ACTIVE_INTERVALS = new Set([30, 60, 120, 300]);
const VALID_IDLE_INTERVALS = new Set([0, 300, 900, 1800, 3600]);
const VALID_IDLE_THRESHOLDS = new Set([3, 5, 10, 15, 30]);
const VALID_RETENTION_DAYS = new Set([7, 14, 30, 90]);

const DEFAULT_CONFIG = {
  enabled: true,
  passiveOnly: true, // 默认被动采样：不主动发起后台定时请求，仅在查看/刷新额度时顺带记录
  activeIntervalSec: 60, // 使用时最小采样间隔默认 1 分钟/次
  idleIntervalSec: 900, // 空闲时最小采样间隔默认 15 分钟/次
  idleThresholdMin: 10, // 10 分钟无活动自动降频
  retentionDays: 14, // 本地保留 14 天
  recordOnChangeOnly: false,
};

const FULL_RES_MS = 24 * 60 * 60 * 1000;
const DOWNSAMPLE_BUCKET_MS = 5 * 60 * 1000;
const COMPACT_THRESHOLD_LINES = 4000;
const CHANGE_HEARTBEAT_MS = 60 * 60 * 1000; // recordOnChangeOnly 模式下最多每 1 小时记 1 次心跳

let initialized = false;
let entries = [];
let cachedConfig = null;
let lastCompactAt = 0;

function ensureDataDir() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    return true;
  } catch {
    return false;
  }
}

function normalizeConfig(raw = {}) {
  const enabled = raw.enabled !== undefined ? Boolean(raw.enabled) : DEFAULT_CONFIG.enabled;
  const passiveOnly =
    raw.passiveOnly !== undefined ? Boolean(raw.passiveOnly) : DEFAULT_CONFIG.passiveOnly;
  let activeIntervalSec = Number(raw.activeIntervalSec);
  // Migrate legacy intervalSec if present
  if (!Number.isFinite(activeIntervalSec) && raw.intervalSec !== undefined) {
    const legacy = Number(raw.intervalSec);
    if (legacy === 0) {
      return { ...DEFAULT_CONFIG, enabled: false };
    }
    activeIntervalSec = legacy;
  }
  if (!VALID_ACTIVE_INTERVALS.has(activeIntervalSec)) {
    activeIntervalSec = DEFAULT_CONFIG.activeIntervalSec;
  }

  let idleIntervalSec = Number(raw.idleIntervalSec);
  if (!VALID_IDLE_INTERVALS.has(idleIntervalSec)) {
    idleIntervalSec = DEFAULT_CONFIG.idleIntervalSec;
  }

  let idleThresholdMin = Number(raw.idleThresholdMin);
  if (!VALID_IDLE_THRESHOLDS.has(idleThresholdMin)) {
    idleThresholdMin = DEFAULT_CONFIG.idleThresholdMin;
  }

  let retentionDays = Number(raw.retentionDays);
  if (!VALID_RETENTION_DAYS.has(retentionDays)) {
    retentionDays = DEFAULT_CONFIG.retentionDays;
  }

  const recordOnChangeOnly =
    raw.recordOnChangeOnly !== undefined
      ? Boolean(raw.recordOnChangeOnly)
      : DEFAULT_CONFIG.recordOnChangeOnly;

  return {
    enabled,
    passiveOnly,
    activeIntervalSec,
    idleIntervalSec,
    idleThresholdMin,
    retentionDays,
    recordOnChangeOnly,
  };
}

export function loadQuotaConfig() {
  if (cachedConfig) return cachedConfig;
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
      cachedConfig = normalizeConfig(raw);
      return cachedConfig;
    }
  } catch {
    /* ignore */
  }
  cachedConfig = { ...DEFAULT_CONFIG };
  return cachedConfig;
}

export function saveQuotaConfig(patch = {}) {
  const current = loadQuotaConfig();
  const merged = normalizeConfig({ ...current, ...patch });
  cachedConfig = merged;
  const payload = { ...merged, updatedAt: Date.now() };
  try {
    if (ensureDataDir()) {
      const tmp = `${CONFIG_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
      fs.renameSync(tmp, CONFIG_FILE);
    }
  } catch {
    /* ignore */
  }
  return merged;
}

function compactQuotaToEntry(quota) {
  if (!quota || !Array.isArray(quota.groups) || quota.groups.length === 0) return null;
  const ts = Number(quota.updatedAt || Date.now());
  if (!Number.isFinite(ts) || ts <= 0) return null;
  return {
    ts,
    groups: quota.groups.map((g) => ({
      id: String(g.id || ''),
      shortName: String(g.shortName || g.displayName || 'Pool'),
      fiveHour: g.fiveHour ? Number(g.fiveHour.remainingPercent) : null,
      weekly: g.weekly ? Number(g.weekly.remainingPercent) : null,
      fiveHourReset: g.fiveHour?.resetTime ? String(g.fiveHour.resetTime) : '',
      weeklyReset: g.weekly?.resetTime ? String(g.weekly.resetTime) : '',
    })),
  };
}

function hasMeaningfulChange(prev, next) {
  if (!prev || !Array.isArray(prev.groups)) return true;
  if (prev.groups.length !== next.groups.length) return true;
  for (let i = 0; i < next.groups.length; i++) {
    const a = prev.groups[i];
    const b = next.groups[i];
    if (!a || a.id !== b.id) return true;
    if (a.fiveHour !== b.fiveHour && Math.abs((a.fiveHour ?? -1) - (b.fiveHour ?? -1)) >= 0.05) {
      return true;
    }
    if (a.weekly !== b.weekly && Math.abs((a.weekly ?? -1) - (b.weekly ?? -1)) >= 0.05) {
      return true;
    }
    if (a.fiveHourReset !== b.fiveHourReset || a.weeklyReset !== b.weeklyReset) {
      return true;
    }
  }
  return false;
}

function initStore() {
  if (initialized) return;
  initialized = true;
  entries = [];
  const cfg = loadQuotaConfig();
  const retentionMs = cfg.retentionDays * 24 * 60 * 60 * 1000;
  try {
    if (!fs.existsSync(HISTORY_FILE)) return;
    const raw = fs.readFileSync(HISTORY_FILE, 'utf8');
    const cutoff = Date.now() - retentionMs;
    const lines = raw.split(/\r?\n/);
    for (const line of lines) {
      const s = line.trim();
      if (!s || s[0] !== '{') continue;
      try {
        const obj = JSON.parse(s);
        if (obj && Number.isFinite(obj.ts) && obj.ts >= cutoff && Array.isArray(obj.groups)) {
          entries.push(obj);
        }
      } catch {
        /* skip malformed line */
      }
    }
    entries.sort((a, b) => a.ts - b.ts);
  } catch {
    entries = [];
  }
}

function compactHistoryIfNeeded(nowMs = Date.now()) {
  if (entries.length < COMPACT_THRESHOLD_LINES) return;
  if (nowMs - lastCompactAt < 60 * 60 * 1000) return;
  lastCompactAt = nowMs;

  const cfg = loadQuotaConfig();
  const retentionCutoff = nowMs - cfg.retentionDays * 24 * 60 * 60 * 1000;
  const fullResCutoff = nowMs - FULL_RES_MS;
  const next = [];
  const oldBuckets = new Map();

  for (const e of entries) {
    if (e.ts < retentionCutoff) continue;
    if (e.ts >= fullResCutoff) {
      next.push(e);
    } else {
      const bKey = Math.floor(e.ts / DOWNSAMPLE_BUCKET_MS);
      const prev = oldBuckets.get(bKey);
      if (!prev || e.ts >= prev.ts) {
        oldBuckets.set(bKey, e);
      }
    }
  }

  const compacted = [...Array.from(oldBuckets.values()), ...next].sort((a, b) => a.ts - b.ts);
  entries = compacted;
  try {
    if (ensureDataDir()) {
      const tmp = `${HISTORY_FILE}.tmp`;
      const payload =
        compacted.map((e) => JSON.stringify(e)).join('\n') + (compacted.length ? '\n' : '');
      fs.writeFileSync(tmp, payload, 'utf8');
      fs.renameSync(tmp, HISTORY_FILE);
    }
  } catch {
    /* ignore compaction failure */
  }
}

export function recordQuotaSnapshot(quota, { minIntervalMs = 25000, force = false } = {}) {
  initStore();
  const cfg = loadQuotaConfig();
  const next = compactQuotaToEntry(quota);
  if (!next) return false;

  const prev = entries.length > 0 ? entries[entries.length - 1] : null;
  if (prev) {
    if (next.ts <= prev.ts) return false;
    const elapsed = next.ts - prev.ts;
    const changed = hasMeaningfulChange(prev, next);
    if (!force) {
      if (cfg.recordOnChangeOnly) {
        if (!changed && elapsed < CHANGE_HEARTBEAT_MS) return false;
      } else if (elapsed < minIntervalMs && !changed) {
        return false;
      }
    }
  }

  entries.push(next);
  try {
    if (ensureDataDir()) {
      fs.appendFileSync(HISTORY_FILE, `${JSON.stringify(next)}\n`, 'utf8');
    }
  } catch {
    /* keep in memory even if disk write fails */
  }

  compactHistoryIfNeeded(next.ts);
  return true;
}

export function clearQuotaHistory() {
  initStore();
  entries = [];
  try {
    if (fs.existsSync(HISTORY_FILE)) {
      fs.writeFileSync(HISTORY_FILE, '', 'utf8');
    }
  } catch {
    /* ignore */
  }
  return { cleared: true, totalCount: 0 };
}

export function getStorageInfo() {
  initStore();
  let fileBytes = 0;
  try {
    if (fs.existsSync(HISTORY_FILE)) {
      fileBytes = fs.statSync(HISTORY_FILE).size || 0;
    }
  } catch {
    fileBytes = 0;
  }
  return {
    dataDir: DATA_DIR,
    historyFile: HISTORY_FILE,
    configFile: CONFIG_FILE,
    fileBytes,
    totalCount: entries.length,
    oldestTs: entries.length > 0 ? entries[0].ts : 0,
    newestTs: entries.length > 0 ? entries[entries.length - 1].ts : 0,
  };
}

export function exportQuotaHistory({ format = 'csv', range = 'all' } = {}) {
  initStore();
  const safeRange = Object.prototype.hasOwnProperty.call(RANGE_MS, range) ? range : 'all';
  const span = RANGE_MS[safeRange];
  const cutoff = Number.isFinite(span) ? Date.now() - span : 0;
  const rows = entries.filter((e) => e.ts >= cutoff);

  if (format === 'jsonl') {
    return {
      contentType: 'application/x-ndjson; charset=utf-8',
      filename: `agy-quota-history-${safeRange}.jsonl`,
      body: rows.map((e) => JSON.stringify(e)).join('\n') + (rows.length ? '\n' : ''),
    };
  }

  const lines = ['Timestamp,ISO,GroupID,GroupName,FiveHourRemaining%,WeeklyRemaining%,FiveHourReset,WeeklyReset'];
  for (const e of rows) {
    const iso = new Date(e.ts).toISOString();
    for (const g of e.groups || []) {
      lines.push(
        `${e.ts},${iso},"${String(g.id).replace(/"/g, '""')}","${String(g.shortName).replace(/"/g, '""')}",${g.fiveHour ?? ''},${g.weekly ?? ''},${g.fiveHourReset || ''},${g.weeklyReset || ''}`
      );
    }
  }
  return {
    contentType: 'text/csv; charset=utf-8',
    filename: `agy-quota-history-${safeRange}.csv`,
    body: '\uFEFF' + lines.join('\n') + '\n',
  };
}

function isResetJump(prev, curr) {
  if (!prev || !curr) return false;
  for (const cg of curr.groups) {
    const pg = prev.groups.find((g) => g.id === cg.id);
    if (!pg) continue;
    if (cg.fiveHour !== null && pg.fiveHour !== null && cg.fiveHour - pg.fiveHour >= 5) return true;
    if (cg.weekly !== null && pg.weekly !== null && cg.weekly - pg.weekly >= 5) return true;
  }
  return false;
}

function downsampleEntries(list, maxPoints = 240) {
  if (list.length <= maxPoints) return list;
  const bucketSize = (list.length - 2) / (maxPoints - 2);
  const out = [list[0]];
  for (let i = 0; i < maxPoints - 2; i++) {
    const start = 1 + Math.floor(i * bucketSize);
    const end = Math.min(list.length - 1, 1 + Math.floor((i + 1) * bucketSize));
    if (start >= end) continue;
    let pick = list[end - 1];
    for (let j = start; j < end; j++) {
      if (isResetJump(list[j - 1], list[j])) {
        pick = list[j];
        break;
      }
    }
    out.push(pick);
  }
  out.push(list[list.length - 1]);
  return out;
}

function buildSeriesMeta(filtered) {
  const map = new Map();
  for (const e of filtered) {
    for (const g of e.groups) {
      let meta = map.get(g.id);
      if (!meta) {
        meta = {
          id: g.id,
          shortName: g.shortName || g.id,
          hasFiveHour: false,
          hasWeekly: false,
          firstFiveHour: null,
          latestFiveHour: null,
          minFiveHour: Infinity,
          maxFiveHour: -Infinity,
          firstWeekly: null,
          latestWeekly: null,
          minWeekly: Infinity,
          maxWeekly: -Infinity,
          resetsFiveHour: 0,
          resetsWeekly: 0,
          latestFiveHourReset: '',
          latestWeeklyReset: '',
          _prevFive: null,
          _prevWeekly: null,
        };
        map.set(g.id, meta);
      }
      if (Number.isFinite(g.fiveHour)) {
        meta.hasFiveHour = true;
        if (meta.firstFiveHour === null) meta.firstFiveHour = g.fiveHour;
        if (meta._prevFive !== null && g.fiveHour - meta._prevFive >= 5) meta.resetsFiveHour += 1;
        meta.latestFiveHour = g.fiveHour;
        meta.minFiveHour = Math.min(meta.minFiveHour, g.fiveHour);
        meta.maxFiveHour = Math.max(meta.maxFiveHour, g.fiveHour);
        meta._prevFive = g.fiveHour;
        if (g.fiveHourReset) meta.latestFiveHourReset = g.fiveHourReset;
      }
      if (Number.isFinite(g.weekly)) {
        meta.hasWeekly = true;
        if (meta.firstWeekly === null) meta.firstWeekly = g.weekly;
        if (meta._prevWeekly !== null && g.weekly - meta._prevWeekly >= 5) meta.resetsWeekly += 1;
        meta.latestWeekly = g.weekly;
        meta.minWeekly = Math.min(meta.minWeekly, g.weekly);
        meta.maxWeekly = Math.max(meta.maxWeekly, g.weekly);
        meta._prevWeekly = g.weekly;
        if (g.weeklyReset) meta.latestWeeklyReset = g.weeklyReset;
      }
    }
  }

  return Array.from(map.values()).map((m) => ({
    id: m.id,
    shortName: m.shortName,
    hasFiveHour: m.hasFiveHour,
    hasWeekly: m.hasWeekly,
    latestFiveHour: m.latestFiveHour,
    latestFiveHourReset: m.latestFiveHourReset,
    deltaFiveHour:
      m.firstFiveHour !== null && m.latestFiveHour !== null
        ? Number((m.latestFiveHour - m.firstFiveHour).toFixed(1))
        : null,
    minFiveHour: Number.isFinite(m.minFiveHour) ? m.minFiveHour : null,
    maxFiveHour: Number.isFinite(m.maxFiveHour) ? m.maxFiveHour : null,
    resetsFiveHour: m.resetsFiveHour,
    latestWeekly: m.latestWeekly,
    latestWeeklyReset: m.latestWeeklyReset,
    deltaWeekly:
      m.firstWeekly !== null && m.latestWeekly !== null
        ? Number((m.latestWeekly - m.firstWeekly).toFixed(1))
        : null,
    minWeekly: Number.isFinite(m.minWeekly) ? m.minWeekly : null,
    maxWeekly: Number.isFinite(m.maxWeekly) ? m.maxWeekly : null,
    resetsWeekly: m.resetsWeekly,
  }));
}

export function getQuotaHistoryCount() {
  initStore();
  return entries.length;
}

export function readQuotaHistory({ range = '24h', maxPoints = 240 } = {}) {
  initStore();
  const safeRange = Object.prototype.hasOwnProperty.call(RANGE_MS, range) ? range : '24h';
  const span = RANGE_MS[safeRange];
  const nowMs = Date.now();
  const cutoff = Number.isFinite(span) ? nowMs - span : 0;

  const filtered = entries.filter((e) => e.ts >= cutoff);
  const points = downsampleEntries(filtered, maxPoints);
  const seriesMeta = buildSeriesMeta(filtered);

  return {
    range: safeRange,
    points,
    rawCount: filtered.length,
    totalCount: entries.length,
    seriesMeta,
    storage: getStorageInfo(),
    updatedAt: nowMs,
  };
}
