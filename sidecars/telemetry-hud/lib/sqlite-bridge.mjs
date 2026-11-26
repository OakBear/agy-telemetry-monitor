import { execFile } from 'node:child_process';
import fs from 'node:fs';

let cachedNodeSqlite = undefined;

async function getNodeSqlite() {
  if (cachedNodeSqlite !== undefined) return cachedNodeSqlite;
  try {
    const mod = await import('node:sqlite');
    cachedNodeSqlite = mod?.DatabaseSync ? mod : null;
  } catch {
    cachedNodeSqlite = null;
  }
  return cachedNodeSqlite;
}

/**
 * Compute a lightweight signature of a SQLite file and its WAL sidecar
 * so callers can skip redundant reads when nothing changed.
 */
export function getDbSignature(dbPath) {
  try {
    if (!dbPath || !fs.existsSync(dbPath)) return '';
    const st = fs.statSync(dbPath);
    let walMtime = 0;
    let walSize = 0;
    const walPath = `${dbPath}-wal`;
    if (fs.existsSync(walPath)) {
      const ws = fs.statSync(walPath);
      walMtime = ws.mtimeMs;
      walSize = ws.size;
    }
    return `${st.mtimeMs}:${st.size}:${walMtime}:${walSize}`;
  } catch {
    return '';
  }
}

/**
 * Execute a read-only SQLite query returning an array of plain row objects.
 * Prefers Node.js built-in `node:sqlite` (zero subprocess overhead) and falls
 * back to `python3`/`python` sqlite3 if running on an older Node version.
 *
 * @param {string} dbPath
 * @param {string} sql
 * @param {{ blobColumns?: string[], timeoutMs?: number }} [opts]
 * @returns {Promise<Array<Record<string, any>>>}
 */
export async function querySqliteReadOnly(dbPath, sql, opts = {}) {
  if (!dbPath || !fs.existsSync(dbPath)) return [];
  const blobSet = new Set(opts.blobColumns || []);

  const nodeSqlite = await getNodeSqlite();
  if (nodeSqlite) {
    let db = null;
    try {
      db = new nodeSqlite.DatabaseSync(dbPath, { readOnly: true, timeout: 1500 });
      const rawRows = db.prepare(sql).all();
      return rawRows.map((row) => {
        const out = {};
        for (const [k, v] of Object.entries(row)) {
          if (v instanceof Uint8Array) {
            out[k] = Buffer.from(v.buffer, v.byteOffset, v.byteLength);
          } else {
            out[k] = v;
          }
        }
        return out;
      });
    } catch {
      // Fall through to Python fallback on lock or unsupported format
    } finally {
      if (db) {
        try {
          db.close();
        } catch {
          /* ignore */
        }
      }
    }
  }

  return queryWithPython(dbPath, sql, blobSet, opts.timeoutMs || 4000);
}

function queryWithPython(dbPath, sql, blobSet, timeoutMs) {
  return new Promise((resolve) => {
    const pyScript = [
      'import sqlite3, sys, json, base64',
      'db_path, sql = sys.argv[1], sys.argv[2]',
      'uri = "file:" + db_path.replace("\\\\", "/") + "?mode=ro"',
      'conn = sqlite3.connect(uri, uri=True, timeout=1.5)',
      'cur = conn.execute(sql)',
      'cols = [d[0] for d in cur.description] if cur.description else []',
      'rows = []',
      'for r in cur.fetchall():',
      '    item = {}',
      '    for i, c in enumerate(cols):',
      '        v = r[i]',
      '        if isinstance(v, (bytes, bytearray, memoryview)):',
      '            item[c] = {"__b64__": base64.b64encode(bytes(v)).decode("ascii")}',
      '        else:',
      '            item[c] = v',
      '    rows.append(item)',
      'sys.stdout.buffer.write(json.dumps(rows, ensure_ascii=False).encode("utf-8"))',
    ].join('\n');

    const candidates = process.platform === 'win32' ? ['python', 'py', 'python3'] : ['python3', 'python'];
    const tryNext = (idx) => {
      if (idx >= candidates.length) {
        resolve([]);
        return;
      }
      execFile(
        candidates[idx],
        ['-c', pyScript, dbPath, sql],
        { windowsHide: true, timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 },
        (err, stdout) => {
          if (err || !stdout) {
            tryNext(idx + 1);
            return;
          }
          try {
            const parsed = JSON.parse(stdout);
            const normalized = parsed.map((row) => {
              const out = {};
              for (const [k, v] of Object.entries(row)) {
                if (v && typeof v === 'object' && typeof v.__b64__ === 'string') {
                  out[k] = Buffer.from(v.__b64__, 'base64');
                } else if (blobSet.has(k) && typeof v === 'string') {
                  out[k] = Buffer.from(v, 'base64');
                } else {
                  out[k] = v;
                }
              }
              return out;
            });
            resolve(normalized);
          } catch {
            resolve([]);
          }
        }
      );
    };
    tryNext(0);
  });
}
