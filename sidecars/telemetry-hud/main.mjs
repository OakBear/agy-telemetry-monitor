import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadConversationCatalog } from './lib/catalog.mjs';
import { readConversationTelemetry } from './lib/telemetry.mjs';
import { readModelDetailStats, readUsageStats } from './lib/stats.mjs';
import { readQuotaSummary } from './lib/quota.mjs';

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

    const [{ conversations }, quota] = await Promise.all([
      loadConversationCatalog(),
      readQuotaSummary({ force: forceQuota }),
    ]);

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
    const force = String(params?.force || '1') === '1';
    const quota = await readQuotaSummary({ force });
    return { quota, serverTime: Date.now() };
  },
  'GET'
);

await app.run();
