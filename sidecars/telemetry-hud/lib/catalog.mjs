import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getDbSignature, querySqliteReadOnly } from './sqlite-bridge.mjs';

const HOME = os.homedir();
const GEMINI_DIR = path.join(HOME, '.gemini');

export const BRAIN_DIRS = [
  path.join(GEMINI_DIR, 'antigravity', 'brain'),
  path.join(GEMINI_DIR, 'antigravity-cli', 'brain'),
  path.join(GEMINI_DIR, 'antigravity-ide', 'brain'),
];

export const ANNOTATIONS_DIRS = [
  path.join(GEMINI_DIR, 'antigravity', 'annotations'),
  path.join(GEMINI_DIR, 'antigravity-cli', 'annotations'),
  path.join(GEMINI_DIR, 'antigravity-ide', 'annotations'),
];

const SUMMARIES_DB = path.join(GEMINI_DIR, 'antigravity', 'conversation_summaries.db');
const PROJECTS_DIR = path.join(GEMINI_DIR, 'config', 'projects');

export function decodeFileUri(uri) {
  if (!uri || typeof uri !== 'string') return '';
  try {
    const stripped = uri.replace(/^file:\/\//i, '');
    return decodeURIComponent(stripped).replace(/\\/g, '/');
  } catch {
    return uri;
  }
}

export function cleanUserContent(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let text = raw
    .replace(/<CONTEXT_SUMMARY>[\s\S]*?<\/CONTEXT_SUMMARY>/gi, '')
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '')
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, '')
    .trim();
  const match = text.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  const body = (match ? match[1] : text).trim();
  if (/^Error:\s*The stream was interrupted/i.test(body)) return '';
  return body;
}

export function findTranscriptPath(conversationId) {
  if (!conversationId) return '';
  for (const dir of BRAIN_DIRS) {
    const p = path.join(dir, conversationId, '.system_generated', 'logs', 'transcript.jsonl');
    if (fs.existsSync(p)) return p;
  }
  return path.join(BRAIN_DIRS[0], conversationId, '.system_generated', 'logs', 'transcript.jsonl');
}

function parseAnnotationPbtxt(raw, fallbackMtimeMs = 0) {
  const entry = {};
  const titleMatch = raw.match(/title:\s*"((?:[^"\\]|\\.)*)"/);
  const secMatch = raw.match(/seconds:\s*(\d+)/);
  const nanosMatch = raw.match(/nanos:\s*(\d+)/);
  if (titleMatch && titleMatch[1]) {
    try {
      entry.title = JSON.parse(`"${titleMatch[1]}"`);
    } catch {
      entry.title = titleMatch[1];
    }
  }
  if (secMatch && secMatch[1]) {
    const secMs = Number(secMatch[1]) * 1000;
    const nanoMs = nanosMatch && nanosMatch[1] ? Math.floor(Number(nanosMatch[1]) / 1e6) : 0;
    entry.viewTimeMs = secMs + nanoMs;
  } else if (fallbackMtimeMs > 0) {
    entry.viewTimeMs = Math.floor(fallbackMtimeMs);
  }
  return entry;
}

export function readSingleAnnotation(cid) {
  if (!cid) return null;
  for (const dir of ANNOTATIONS_DIRS) {
    const fp = path.join(dir, `${cid}.pbtxt`);
    if (!fs.existsSync(fp)) continue;
    try {
      const st = fs.statSync(fp);
      return parseAnnotationPbtxt(fs.readFileSync(fp, 'utf8'), st.mtimeMs);
    } catch {
      /* ignore */
    }
  }
  return null;
}

function readAnnotationsMap() {
  const map = new Map();
  for (const dir of ANNOTATIONS_DIRS) {
    if (!fs.existsSync(dir)) continue;
    let files = [];
    try {
      files = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const file of files) {
      if (!file.endsWith('.pbtxt')) continue;
      const cid = file.slice(0, -6);
      try {
        const fp = path.join(dir, file);
        const st = fs.statSync(fp);
        const parsed = parseAnnotationPbtxt(fs.readFileSync(fp, 'utf8'), st.mtimeMs);
        const existing = map.get(cid) || {};
        map.set(cid, {
          title: parsed.title || existing.title,
          viewTimeMs: Math.max(parsed.viewTimeMs || 0, existing.viewTimeMs || 0),
        });
      } catch {
        /* ignore */
      }
    }
  }
  return map;
}

function readProjectsMap() {
  const map = new Map();
  if (!fs.existsSync(PROJECTS_DIR)) return map;
  let files = [];
  try {
    files = fs.readdirSync(PROJECTS_DIR);
  } catch {
    return map;
  }
  for (const file of files) {
    if (!file.endsWith('.json')) continue;
    try {
      const data = JSON.parse(fs.readFileSync(path.join(PROJECTS_DIR, file), 'utf8'));
      if (data?.id && data?.name) {
        map.set(data.id, data.name);
      }
    } catch {
      /* ignore */
    }
  }
  return map;
}

function extractFirstUserTitle(transcriptPath) {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) return '';
  let fd = null;
  try {
    fd = fs.openSync(transcriptPath, 'r');
    const buf = Buffer.alloc(16384);
    const bytes = fs.readSync(fd, buf, 0, buf.length, 0);
    const text = buf.subarray(0, bytes).toString('utf8');
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim().startsWith('{')) continue;
      try {
        const obj = JSON.parse(line);
        if (String(obj.type || '').toUpperCase().includes('USER_INPUT')) {
          const cleaned = cleanUserContent(obj.content).replace(/\s+/g, ' ').trim();
          if (cleaned) return cleaned.slice(0, 48);
        }
      } catch {
        /* ignore partial line */
      }
    }
  } catch {
    /* ignore */
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
  return '';
}

let cachedSummariesSig = '';
let cachedSummariesRows = [];

async function querySummariesRows() {
  const sig = getDbSignature(SUMMARIES_DB);
  if (!sig) return [];
  if (sig === cachedSummariesSig && cachedSummariesRows.length > 0) {
    return cachedSummariesRows;
  }
  const rows = await querySqliteReadOnly(
    SUMMARIES_DB,
    'SELECT conversation_id, title, project_id, workspace_uris, source, status, last_user_input_time, last_modified_time, parent_conversation_id, nesting_depth, agent_name FROM conversation_summaries ORDER BY last_modified_time DESC LIMIT 200'
  );
  if (rows.length > 0) {
    cachedSummariesSig = sig;
    cachedSummariesRows = rows;
  }
  return rows;
}

function parseSqlTimestampMs(raw) {
  if (!raw) return 0;
  const s = String(raw).trim();
  if (!s || s.startsWith('0001')) return 0;
  const iso = s.replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1');
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/**
 * List recent root conversations with titles, projects, status, and activity timestamps,
 * plus a title lookup map covering all known conversations.
 */
export async function loadConversationCatalog() {
  const [annotationsMap, projectNames, dbRows] = await Promise.all([
    Promise.resolve(readAnnotationsMap()),
    Promise.resolve(readProjectsMap()),
    querySummariesRows(),
  ]);

  const titleLookup = new Map();
  const conversations = [];
  const seen = new Set();

  for (const row of dbRows) {
    const cid = String(row.conversation_id || '');
    if (!cid || seen.has(cid)) continue;
    seen.add(cid);

    const isSubagent = Boolean(
      row.parent_conversation_id ||
      Number(row.nesting_depth || 0) > 0 ||
      (row.agent_name && String(row.agent_name).trim())
    );

    const ann = annotationsMap.get(cid);
    const tPath = findTranscriptPath(cid);
    let title = (ann?.title || row.title || '').trim();
    if (!title) {
      title = extractFirstUserTitle(tPath);
    }
    if (title) {
      titleLookup.set(cid, title);
    }

    if (isSubagent) continue;

    let workspacePath = '';
    try {
      const uris = JSON.parse(row.workspace_uris || '[]');
      if (Array.isArray(uris) && uris[0]) {
        workspacePath = decodeFileUri(uris[0]);
      }
    } catch {
      /* ignore */
    }

    const projectName =
      projectNames.get(row.project_id) ||
      (workspacePath ? path.basename(workspacePath) : 'Workspace');

    const isRunning = String(row.status || '').toUpperCase().includes('RUNNING');
    const modMs = parseSqlTimestampMs(row.last_modified_time);
    const inputMs = parseSqlTimestampMs(row.last_user_input_time);
    let trMtimeMs = 0;
    try {
      if (tPath && fs.existsSync(tPath)) {
        trMtimeMs = Math.floor(fs.statSync(tPath).mtimeMs);
      }
    } catch {
      /* ignore */
    }
    const viewTimeMs = ann?.viewTimeMs || 0;
    const updatedAt = Math.max(modMs, inputMs, viewTimeMs, trMtimeMs);

    conversations.push({
      conversationId: cid,
      title: title || `会话 ${cid.slice(0, 8)}`,
      projectName,
      workspacePath,
      transcriptPath: tPath,
      status: isRunning ? 'RUNNING' : 'IDLE',
      source: row.source === 'CORTEX_TRAJECTORY_SOURCE_CLI' ? 'CLI' : 'DESKTOP',
      updatedAt,
      viewTimeMs,
    });
  }

  // Also include brain directories that might not yet be in conversation_summaries.db
  for (const brainDir of BRAIN_DIRS) {
    if (!fs.existsSync(brainDir)) continue;
    let entries = [];
    try {
      entries = fs.readdirSync(brainDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const cid = ent.name;
      if (seen.has(cid)) continue;
      const tPath = path.join(brainDir, cid, '.system_generated', 'logs', 'transcript.jsonl');
      if (!fs.existsSync(tPath)) continue;
      seen.add(cid);
      const ann = annotationsMap.get(cid);
      const title = (ann?.title || extractFirstUserTitle(tPath) || `会话 ${cid.slice(0, 8)}`).trim();
      titleLookup.set(cid, title);
      let mtimeMs = 0;
      try {
        mtimeMs = Math.floor(fs.statSync(tPath).mtimeMs);
      } catch {
        /* ignore */
      }
      conversations.push({
        conversationId: cid,
        title,
        projectName: 'Antigravity',
        workspacePath: '',
        transcriptPath: tPath,
        status: 'IDLE',
        source: brainDir.includes('cli') ? 'CLI' : 'DESKTOP',
        updatedAt: Math.max(mtimeMs, ann?.viewTimeMs || 0),
        viewTimeMs: ann?.viewTimeMs || 0,
      });
    }
  }

  conversations.sort((a, b) => b.updatedAt - a.updatedAt);

  return {
    conversations: conversations.slice(0, 40),
    titleLookup,
  };
}
