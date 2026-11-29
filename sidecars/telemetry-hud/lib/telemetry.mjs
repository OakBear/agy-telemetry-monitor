import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getDbSignature, querySqliteReadOnly } from './sqlite-bridge.mjs';
import { BRAIN_DIRS, findTranscriptPath } from './catalog.mjs';
import { estimateTokenCost } from './pricing.mjs';

const HOME = os.homedir();
const CONV_DB_DIRS = [
  path.join(HOME, '.gemini', 'antigravity', 'conversations'),
  path.join(HOME, '.gemini', 'antigravity-cli', 'conversations'),
  path.join(HOME, '.gemini', 'antigravity-ide', 'conversations'),
];

export const DEFAULT_CONTEXT_LIMIT = 512000;

function readVarint(buf, offset) {
  let shift = 0n;
  let val = 0n;
  let i = offset;
  while (i < buf.length) {
    const b = buf[i++];
    val |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) {
      return { value: Number(val), next: i };
    }
    shift += 7n;
    if (shift > 70n) break;
  }
  return { value: Number(val), next: i };
}

function parseProtoFields(buf) {
  const fields = {};
  let i = 0;
  while (i < buf.length) {
    const tagRes = readVarint(buf, i);
    i = tagRes.next;
    const fieldNum = tagRes.value >>> 3;
    const wireType = tagRes.value & 0x07;
    if (fieldNum <= 0) break;

    if (wireType === 0) {
      const vRes = readVarint(buf, i);
      i = vRes.next;
      (fields[fieldNum] ||= []).push(vRes.value);
    } else if (wireType === 2) {
      const lenRes = readVarint(buf, i);
      i = lenRes.next;
      if (lenRes.value < 0 || i + lenRes.value > buf.length) break;
      (fields[fieldNum] ||= []).push(buf.subarray(i, i + lenRes.value));
      i += lenRes.value;
    } else if (wireType === 5) {
      i += 4;
    } else if (wireType === 1) {
      i += 8;
    } else {
      break;
    }
  }
  return fields;
}

function parseProtoTimestampOrDuration(buf) {
  if (!Buffer.isBuffer(buf)) return 0;
  const f = parseProtoFields(buf);
  const sec = typeof f[1]?.[0] === 'number' ? f[1][0] : 0;
  const nanos = typeof f[2]?.[0] === 'number' ? f[2][0] : 0;
  return sec + nanos / 1e9;
}

const PROTO_TOKEN_TYPES = {
  1: 'TOKEN_TYPE_SYSTEM_PROMPT',
  2: 'TOKEN_TYPE_TOOLS',
  3: 'TOKEN_TYPE_RULES',
  4: 'TOKEN_TYPE_MCP_TOOLS',
  5: 'TOKEN_TYPE_SKILLS',
  6: 'TOKEN_TYPE_SUBAGENTS',
  7: 'TOKEN_TYPE_CHAT_MESSAGES',
  8: 'TOKEN_TYPE_WORKFLOWS',
  9: 'TOKEN_TYPE_PLUGINS',
  10: 'TOKEN_TYPE_FLOWS',
};

function decodeStringField(buf) {
  return Buffer.isBuffer(buf) ? buf.toString('utf8') : '';
}

function decodeChildTokenGroup(buf, depth = 0) {
  if (!Buffer.isBuffer(buf)) return null;
  const f = parseProtoFields(buf);
  const name = decodeStringField(f[1]?.[0]);
  const type = PROTO_TOKEN_TYPES[f[2]?.[0]] || '';
  const numTokens =
    typeof f[3]?.[0] === 'number'
      ? f[3][0]
      : typeof f[4]?.[0] === 'number'
        ? f[4][0]
        : 0;
  const children = [];
  if (depth < 2 && Array.isArray(f[5])) {
    for (const childBuf of f[5]) {
      const c = decodeChildTokenGroup(childBuf, depth + 1);
      if (c) children.push(c);
    }
  }
  return { name, type, numTokens: Math.max(0, numTokens), children };
}

function decodeTopTokenGroup(buf) {
  if (!Buffer.isBuffer(buf)) return null;
  const f = parseProtoFields(buf);
  const name = decodeStringField(f[1]?.[0]);
  const type = PROTO_TOKEN_TYPES[f[2]?.[0]] || '';
  const numTokens = typeof f[4]?.[0] === 'number' ? f[4][0] : 0;
  const children = [];
  if (Array.isArray(f[5])) {
    for (const childBuf of f[5]) {
      const c = decodeChildTokenGroup(childBuf, 0);
      if (c) children.push(c);
    }
  }
  return { name, type, numTokens: Math.max(0, numTokens), children };
}

function classifyBreakdownGroups(groups, declaredTotal = 0) {
  const ch = {
    systemPrompt: 0,
    userRules: 0,
    skills: 0,
    systemTools: 0,
    mcpTools: 0,
    checkpoint: 0,
    userInput: 0,
    assistant: 0,
    subagent: 0,
    toolResults: 0,
  };

  const classifyByName = (name, type) => {
    const n = String(name || '').toLowerCase();
    if (type === 'TOKEN_TYPE_MCP_TOOLS' || n.includes('mcp')) return 'mcpTools';
    if (type === 'TOKEN_TYPE_SKILLS' || n.includes('skill')) return 'skills';
    if (type === 'TOKEN_TYPE_RULES' || n.includes('rule') || n.includes('agents.md') || n.includes('gemini.md')) return 'userRules';
    if (type === 'TOKEN_TYPE_SUBAGENTS' || n.includes('subagent') || n.includes('swarm')) return 'subagent';
    if (n.includes('checkpoint') || n.includes('compact') || n.includes('summary')) return 'checkpoint';
    if (n.includes('tool_response') || n.includes('tool response') || n.includes('tool_result') || n.includes('tool result') || n.includes('function_response')) return 'toolResults';
    if (type === 'TOKEN_TYPE_TOOLS' || n.includes('tool') || n.includes('function_decl')) return 'systemTools';
    if (n.includes('assistant') || n.includes('model') || n.includes('planner') || n.includes('response') || n.includes('thought')) return 'assistant';
    if (n.includes('user')) return 'userInput';
    return 'systemPrompt';
  };

  for (const g of groups) {
    const gTokens = Math.max(0, Number(g.numTokens || 0));
    const gType = g.type || '';
    const gName = String(g.name || '').toLowerCase();

    if (g.children && g.children.length > 0) {
      let childSum = 0;
      for (const c of g.children) {
        const tok = Math.max(0, Number(c.numTokens || 0));
        childSum += tok;
        if (gType === 'TOKEN_TYPE_TOOLS') {
          const bucket = classifyByName(c.name, c.type) === 'mcpTools' ? 'mcpTools' : 'systemTools';
          ch[bucket] += tok;
        } else if (gType === 'TOKEN_TYPE_CHAT_MESSAGES' || gName.includes('message')) {
          const cn = String(c.name || '').toLowerCase();
          if (cn.includes('checkpoint') || cn.includes('compact')) ch.checkpoint += tok;
          else if (cn.includes('subagent') || cn.includes('swarm')) ch.subagent += tok;
          else if (cn.includes('tool') || cn.includes('function')) ch.toolResults += tok;
          else if (cn.includes('assistant') || cn.includes('model') || cn.includes('planner')) ch.assistant += tok;
          else ch.userInput += tok;
        } else {
          ch[classifyByName(c.name, c.type || gType)] += tok;
        }
      }
      if (gTokens > childSum) {
        const rem = gTokens - childSum;
        if (gType === 'TOKEN_TYPE_CHAT_MESSAGES' || gName.includes('message')) {
          ch.userInput += rem;
        } else {
          ch[classifyByName(g.name, gType)] += rem;
        }
      }
    } else if (gType === 'TOKEN_TYPE_CHAT_MESSAGES' || gName.includes('message')) {
      ch.userInput += gTokens;
    } else {
      ch[classifyByName(g.name, gType)] += gTokens;
    }
  }

  const sum = Object.values(ch).reduce((a, b) => a + b, 0);
  if (sum <= 0) return null;
  return {
    totalTokens: Math.max(sum, Number(declaredTotal || 0)),
    channels: ch,
  };
}

/**
 * Decode `gen_metadata.data` protobuf for exact context window usage, limit, and optional 10-category tokenBreakdown.
 */
export function decodeGenMetadataBlob(genBuf, { includeBreakdown = false } = {}) {
  if (!Buffer.isBuffer(genBuf) || genBuf.length === 0) return null;
  const root = parseProtoFields(genBuf);
  const m1Buf = root[1]?.[0];
  if (!Buffer.isBuffer(m1Buf)) return null;
  const m1 = parseProtoFields(m1Buf);

  let contextUsed = 0;
  let contextLimit = 0;
  let contextBreakdown = null;

  const m9Buf = m1[9]?.[0];
  if (Buffer.isBuffer(m9Buf)) {
    const m9 = parseProtoFields(m9Buf);
    const m10Buf = m9[10]?.[0];
    if (Buffer.isBuffer(m10Buf)) {
      const m10 = parseProtoFields(m10Buf);
      if (typeof m10[1]?.[0] === 'number') contextUsed = m10[1][0];
      if (typeof m10[4]?.[0] === 'number') contextLimit = m10[4][0];
      if (includeBreakdown && Buffer.isBuffer(m10[3]?.[0])) {
        const tb = parseProtoFields(m10[3][0]);
        const declaredTotal = typeof tb[2]?.[0] === 'number' ? tb[2][0] : 0;
        const groups = [];
        if (Array.isArray(tb[1])) {
          for (const gBuf of tb[1]) {
            const g = decodeTopTokenGroup(gBuf);
            if (g) groups.push(g);
          }
        }
        if (groups.length > 0) {
          contextBreakdown = classifyBreakdownGroups(groups, declaredTotal);
        }
      }
    }
  }

  const ttftDur = parseProtoTimestampOrDuration(m1[11]?.[0]);
  const streamDur = parseProtoTimestampOrDuration(m1[12]?.[0]);

  let outTokens = 0;
  const m4Buf = m1[4]?.[0];
  if (Buffer.isBuffer(m4Buf)) {
    const m4 = parseProtoFields(m4Buf);
    if (typeof m4[3]?.[0] === 'number') outTokens = m4[3][0];
  }

  if (!contextUsed && !contextLimit && !outTokens && !contextBreakdown) return null;
  return { contextUsed, contextLimit, ttftDur, streamDur, outTokens, contextBreakdown };
}

/**
 * Decode `steps.metadata` protobuf + matched `gen_metadata` into native telemetry.
 */
export function decodeStepMetadataBlob(metaBuf, genInfo = null, fallbackLimit = 0) {
  if (!Buffer.isBuffer(metaBuf) || metaBuf.length === 0) return null;
  const f = parseProtoFields(metaBuf);
  const usageBuf = f[9]?.[0];
  if (!Buffer.isBuffer(usageBuf)) return null;

  const u = parseProtoFields(usageBuf);
  const inputTokens = typeof u[2]?.[0] === 'number' ? u[2][0] : 0;
  const outputTokens = typeof u[3]?.[0] === 'number' ? u[3][0] : 0;
  const cacheReadTokens = typeof u[5]?.[0] === 'number' ? u[5][0] : 0;
  const thinkingTokens = typeof u[9]?.[0] === 'number' ? u[9][0] : 0;
  const visibleOutTokens =
    typeof u[10]?.[0] === 'number'
      ? u[10][0]
      : Math.max(0, outputTokens - thinkingTokens);

  const tStart = parseProtoTimestampOrDuration(f[1]?.[0]);
  const tFirst = parseProtoTimestampOrDuration(f[6]?.[0]);
  const tEnd = parseProtoTimestampOrDuration(f[7]?.[0]);

  const totalSec =
    tEnd > tStart ? tEnd - tStart : (genInfo?.ttftDur || 0) + (genInfo?.streamDur || 0);
  const ttftSec = tFirst > tStart ? tFirst - tStart : genInfo?.ttftDur || 0;
  const streamSec =
    tEnd > tFirst && tFirst > 0 ? tEnd - tFirst : genInfo?.streamDur || 0;

  const overallTokPerSec =
    totalSec > 0.05 && outputTokens > 0
      ? Number((outputTokens / totalSec).toFixed(1))
      : 0;

  const streamBasisTokens = visibleOutTokens > 0 ? visibleOutTokens : outputTokens;
  const streamTokPerSec =
    streamSec > 0.05 && streamBasisTokens > 0
      ? Number((streamBasisTokens / streamSec).toFixed(1))
      : overallTokPerSec;

  const rawContextSum = inputTokens + cacheReadTokens;
  const contextUsed = genInfo?.contextUsed > 0 ? genInfo.contextUsed : rawContextSum;
  const contextLimit =
    genInfo?.contextLimit > 0
      ? genInfo.contextLimit
      : fallbackLimit > 0
        ? fallbackLimit
        : contextUsed > DEFAULT_CONTEXT_LIMIT
          ? 1024000
          : DEFAULT_CONTEXT_LIMIT;

  const contextPercent =
    contextUsed > 0 && contextLimit > 0
      ? Math.min(100, Number(((contextUsed / contextLimit) * 100).toFixed(1)))
      : 0;

  const promptTokens = inputTokens + cacheReadTokens;
  const cacheHitRate =
    promptTokens > 0
      ? Number(((cacheReadTokens / promptTokens) * 100).toFixed(1))
      : 0;

  const timestampMs = tEnd > 1e9 ? Math.round(tEnd * 1000) : tStart > 1e9 ? Math.round(tStart * 1000) : 0;

  return {
    contextUsed,
    contextLimit,
    contextPercent,
    overallTokPerSec,
    streamTokPerSec,
    ttftSec: ttftSec > 0 ? Number(ttftSec.toFixed(2)) : 0,
    totalSec: totalSec > 0 ? Number(totalSec.toFixed(2)) : 0,
    inputTokens,
    cacheReadTokens,
    outputTokens,
    thinkingTokens,
    visibleOutTokens,
    cacheHitRate,
    compacted: false,
    timestampMs,
    updatedAt: Date.now(),
  };
}

function buildCompactedTelemetry(compactedSummaryTokens = 0, contextLimit = DEFAULT_CONTEXT_LIMIT, preCompactInputTokens = 0) {
  const limit =
    contextLimit > 0
      ? contextLimit
      : preCompactInputTokens > DEFAULT_CONTEXT_LIMIT
        ? 1024000
        : DEFAULT_CONTEXT_LIMIT;
  const used = Math.max(0, Number(compactedSummaryTokens || 0));
  const pct =
    used > 0 && limit > 0
      ? Math.min(100, Number(((used / limit) * 100).toFixed(1)))
      : 0;
  return {
    contextUsed: used,
    contextLimit: limit,
    contextPercent: pct,
    overallTokPerSec: 0,
    streamTokPerSec: 0,
    ttftSec: 0,
    totalSec: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    outputTokens: used,
    thinkingTokens: 0,
    visibleOutTokens: used,
    cacheHitRate: 0,
    compacted: true,
    timestampMs: Date.now(),
    updatedAt: Date.now(),
  };
}

export function findConversationDbPath(conversationId) {
  if (!conversationId) return '';
  for (const dir of CONV_DB_DIRS) {
    const p = path.join(dir, `${conversationId}.db`);
    if (fs.existsSync(p)) return p;
  }
  return '';
}

const MODEL_CHANGE_RE = /The user changed setting `Model Selection` from .*? to ([^.\n<]+)/i;

/**
 * Inspect a conversation's transcript.jsonl for:
 * - active model label (from `obj.model` or `<USER_SETTINGS_CHANGE>`)
 * - recent turn fallback metrics if DB is unavailable
 * - active swarm members if `.system_generated/swarm/members.json` exists
 */
function inspectTranscriptSupplement(conversationId) {
  const transcriptPath = findTranscriptPath(conversationId);
  let activeModel = '';
  let fallbackTurns = [];
  let lastCheckpoint = null;

  if (transcriptPath && fs.existsSync(transcriptPath)) {
    try {
      const text = fs.readFileSync(transcriptPath, 'utf8');
      const lines = text.split(/\r?\n/);
      let turnNum = 0;
      for (const raw of lines) {
        const line = raw.trim();
        if (!line || line[0] !== '{') continue;
        let obj;
        try {
          obj = JSON.parse(line);
        } catch {
          continue;
        }
        const tp = String(obj.type || '').toUpperCase();
        if (
          (tp.includes('USER_INPUT') || tp.includes('SYSTEM_MESSAGE')) &&
          typeof obj.content === 'string' &&
          obj.content.includes('<USER_SETTINGS_CHANGE>')
        ) {
          const m = obj.content.match(MODEL_CHANGE_RE);
          if (m && m[1]) activeModel = m[1].trim();
        }
        if (obj.model && String(obj.model).trim()) {
          activeModel = String(obj.model).trim();
        }
        if (tp.includes('CHECKPOINT')) {
          lastCheckpoint = obj;
          continue;
        }
        if (tp.includes('PLANNER_RESPONSE')) {
          const inTok = Math.max(0, Number(obj.input_tokens || 0));
          const cacheTok = Math.max(0, Number(obj.cache_read_tokens || 0));
          const outTok = Math.max(0, Number(obj.output_tokens || 0));
          if (inTok > 0 || cacheTok > 0 || outTok > 0) {
            turnNum += 1;
            const promptTok = inTok + cacheTok;
            const contextLimit = promptTok > DEFAULT_CONTEXT_LIMIT ? 1024000 : DEFAULT_CONTEXT_LIMIT;
            fallbackTurns.push({
              turn: turnNum,
              stepIdx: Number(obj.step_index || turnNum),
              contextUsed: promptTok,
              contextLimit,
              contextPercent: Math.min(100, Number(((promptTok / contextLimit) * 100).toFixed(1))),
              overallTokPerSec: 0,
              streamTokPerSec: 0,
              ttftSec: 0,
              totalSec: 0,
              inputTokens: inTok,
              cacheReadTokens: cacheTok,
              outputTokens: outTok,
              thinkingTokens: 0,
              visibleOutTokens: outTok,
              cacheHitRate: promptTok > 0 ? Number(((cacheTok / promptTok) * 100).toFixed(1)) : 0,
              compacted: false,
              timestampMs: Date.parse(obj.created_at || '') || 0,
              model: activeModel || 'Unknown',
            });
            lastCheckpoint = null;
          }
        }
      }
    } catch {
      /* ignore */
    }
  }

  // Check for active Swarm members
  const swarmMembers = [];
  for (const brainRoot of BRAIN_DIRS) {
    const membersPath = path.join(brainRoot, conversationId, '.system_generated', 'swarm', 'members.json');
    if (!fs.existsSync(membersPath)) continue;
    try {
      const data = JSON.parse(fs.readFileSync(membersPath, 'utf8'));
      const members = data?.members || {};
      for (const [name, m] of Object.entries(members)) {
        if (!m || m.killed) continue;
        swarmMembers.push({
          name,
          role: m.role || m.type || 'Swarm Worker',
          phase: String(m.phase || 'IDLE').toUpperCase(),
          wakeMode: m.wake_mode || '',
          conversationId: m.conversation_id || '',
        });
      }
      break;
    } catch {
      /* ignore */
    }
  }

  return { activeModel, fallbackTurns, lastCheckpoint, swarmMembers, transcriptPath };
}

const telemetryCache = new Map();

/**
 * Read complete real-time telemetry + per-turn history for a conversation.
 * Combines native SQLite protobuf decoding with transcript model attribution.
 */
export async function readConversationTelemetry(conversationId) {
  if (!conversationId) {
    return null;
  }

  const dbPath = findConversationDbPath(conversationId);
  const transcriptPath = findTranscriptPath(conversationId);
  const dbSig = dbPath ? getDbSignature(dbPath) : '';
  let trSig = '';
  try {
    if (transcriptPath && fs.existsSync(transcriptPath)) {
      const st = fs.statSync(transcriptPath);
      trSig = `${st.mtimeMs}:${st.size}`;
    }
  } catch {
    /* ignore */
  }
  const combinedSig = `${dbSig}|${trSig}`;

  const cached = telemetryCache.get(conversationId);
  if (combinedSig && cached && cached.sig === combinedSig) {
    return cached.data;
  }

  const supplement = inspectTranscriptSupplement(conversationId);
  let turns = [];
  let latest = null;
  let source = 'transcript';

  let contextBreakdown = null;

  if (dbPath) {
    const [stepRows, genRows, latestGenRows] = await Promise.all([
      querySqliteReadOnly(
        dbPath,
        'SELECT idx, step_type, metadata FROM steps WHERE (metadata IS NOT NULL AND length(metadata) > 40) OR step_type = 23 ORDER BY idx ASC',
        { blobColumns: ['metadata'] }
      ),
      querySqliteReadOnly(
        dbPath,
        'SELECT idx, data FROM gen_metadata WHERE data IS NOT NULL AND length(data) < 60000 ORDER BY idx ASC',
        { blobColumns: ['data'] }
      ),
      querySqliteReadOnly(
        dbPath,
        'SELECT idx, data FROM gen_metadata WHERE data IS NOT NULL ORDER BY idx DESC LIMIT 5',
        { blobColumns: ['data'] }
      ),
    ]);

    for (const lg of latestGenRows) {
      const buf = Buffer.isBuffer(lg.data) ? lg.data : null;
      if (!buf) continue;
      const parsed = decodeGenMetadataBlob(buf, { includeBreakdown: true });
      if (parsed?.contextBreakdown) {
        contextBreakdown = parsed.contextBreakdown;
        break;
      }
    }

    const parsedGens = [];
    for (const g of genRows) {
      const buf = Buffer.isBuffer(g.data) ? g.data : null;
      if (!buf) continue;
      const parsed = decodeGenMetadataBlob(buf);
      if (parsed && parsed.contextLimit > 0) {
        parsedGens.push({ idx: g.idx, ...parsed });
      }
    }

    const knownContextLimit =
      parsedGens.length > 0 ? parsedGens[parsedGens.length - 1].contextLimit : 0;

    // Match each step with exact gen_metadata by outTokens when possible; avoid reusing stale contextUsed.
    let turnNum = 0;
    const usedGenIndices = new Set();

    for (const r of stepRows) {
      const buf = Buffer.isBuffer(r.metadata) ? r.metadata : null;
      const rawParsed = buf ? decodeStepMetadataBlob(buf, null, knownContextLimit) : null;

      if (Number(r.step_type) === 23) {
        const compacted = buildCompactedTelemetry(
          rawParsed?.outputTokens || 0,
          knownContextLimit || DEFAULT_CONTEXT_LIMIT,
          rawParsed?.inputTokens || 0
        );
        turnNum += 1;
        turns.push({ turn: turnNum, stepIdx: Number(r.idx), ...compacted });
        continue;
      }

      if (!buf || !rawParsed) continue;
      if (rawParsed.contextUsed <= 0 && rawParsed.outputTokens <= 0) continue;

      let matchedGen = null;
      if (rawParsed.outputTokens > 0) {
        for (let gi = 0; gi < parsedGens.length; gi++) {
          if (usedGenIndices.has(gi)) continue;
          if (parsedGens[gi].outTokens === rawParsed.outputTokens) {
            matchedGen = parsedGens[gi];
            usedGenIndices.add(gi);
            break;
          }
        }
      }

      // Guard against pairing a post-compaction step with a mismatched pre-compaction gen_metadata row
      if (
        matchedGen &&
        rawParsed.contextUsed > 0 &&
        matchedGen.contextUsed > 0 &&
        (rawParsed.contextUsed < matchedGen.contextUsed * 0.45 ||
          matchedGen.contextUsed < rawParsed.contextUsed * 0.45)
      ) {
        matchedGen = { ...matchedGen, contextUsed: 0 };
      }

      const decoded = decodeStepMetadataBlob(buf, matchedGen, knownContextLimit);
      if (decoded) {
        turnNum += 1;
        turns.push({ turn: turnNum, stepIdx: Number(r.idx), ...decoded });
      }
    }

    if (turns.length > 0) {
      source = 'sqlite';
      latest = turns[turns.length - 1];
    } else if (parsedGens.length > 0) {
      source = 'sqlite-gen';
      const lastGen = parsedGens[parsedGens.length - 1];
      const limit = lastGen.contextLimit || DEFAULT_CONTEXT_LIMIT;
      const used = lastGen.contextUsed || 0;
      latest = {
        contextUsed: used,
        contextLimit: limit,
        contextPercent: used > 0 ? Math.min(100, Number(((used / limit) * 100).toFixed(1))) : 0,
        overallTokPerSec: 0,
        streamTokPerSec: 0,
        ttftSec: lastGen.ttftDur ? Number(lastGen.ttftDur.toFixed(2)) : 0,
        totalSec: Number(((lastGen.ttftDur || 0) + (lastGen.streamDur || 0)).toFixed(2)),
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: lastGen.outTokens || 0,
        thinkingTokens: 0,
        visibleOutTokens: lastGen.outTokens || 0,
        cacheHitRate: 0,
        compacted: false,
        timestampMs: Date.now(),
        updatedAt: Date.now(),
      };
    }
  }

  // Fallback to transcript if DB had no turns
  if (!latest && supplement.fallbackTurns.length > 0) {
    turns = supplement.fallbackTurns;
    latest = turns[turns.length - 1];
    if (supplement.lastCheckpoint) {
      latest = buildCompactedTelemetry(
        supplement.lastCheckpoint.output_tokens || 0,
        latest.contextLimit || DEFAULT_CONTEXT_LIMIT,
        supplement.lastCheckpoint.input_tokens || 0
      );
    }
  }

  // Aggregate conversation cumulative metrics + estimated USD cost/savings
  const activeModel = supplement.activeModel || 'Unknown';
  let sumInput = 0;
  let sumCache = 0;
  let sumOutput = 0;
  let sumThinking = 0;
  let sumCostUsd = 0;
  let sumCacheSavedUsd = 0;
  let speedCount = 0;
  let speedSum = 0;
  let ttftCount = 0;
  let ttftSum = 0;
  let peakContextPercent = 0;
  let compactions = 0;

  for (const t of turns) {
    if (t.compacted) {
      compactions += 1;
      t.costUsd = 0;
      t.cacheSavedUsd = 0;
      continue;
    }
    const { costUsd, cacheSavedUsd } = estimateTokenCost({
      model: t.model || activeModel,
      inputTokens: t.inputTokens || 0,
      cacheReadTokens: t.cacheReadTokens || 0,
      outputTokens: t.outputTokens || 0,
    });
    t.costUsd = costUsd;
    t.cacheSavedUsd = cacheSavedUsd;
    sumCostUsd += costUsd;
    sumCacheSavedUsd += cacheSavedUsd;

    sumInput += t.inputTokens || 0;
    sumCache += t.cacheReadTokens || 0;
    sumOutput += t.outputTokens || 0;
    sumThinking += t.thinkingTokens || 0;
    if (t.overallTokPerSec > 0) {
      speedSum += t.overallTokPerSec;
      speedCount += 1;
    }
    if (t.ttftSec > 0) {
      ttftSum += t.ttftSec;
      ttftCount += 1;
    }
    if (t.contextPercent > peakContextPercent) {
      peakContextPercent = t.contextPercent;
    }
  }

  const sumPrompt = sumInput + sumCache;
  const cumulative = {
    turns: turns.filter((t) => !t.compacted).length,
    compactions,
    inputTokens: sumInput,
    cacheReadTokens: sumCache,
    outputTokens: sumOutput,
    thinkingTokens: sumThinking,
    totalTokens: sumInput + sumCache + sumOutput,
    cacheHitRate: sumPrompt > 0 ? Number(((sumCache / sumPrompt) * 100).toFixed(1)) : 0,
    avgOverallTokPerSec: speedCount > 0 ? Number((speedSum / speedCount).toFixed(1)) : 0,
    avgTtftSec: ttftCount > 0 ? Number((ttftSum / ttftCount).toFixed(2)) : 0,
    peakContextPercent: Number(peakContextPercent.toFixed(1)),
    costUsd: Number(sumCostUsd.toFixed(4)),
    cacheSavedUsd: Number(sumCacheSavedUsd.toFixed(4)),
  };

  const result = {
    conversationId,
    source,
    activeModel,
    latest,
    contextBreakdown,
    cumulative,
    turns: turns.slice(-80),
    swarmMembers: supplement.swarmMembers,
    updatedAt: Date.now(),
  };

  if (combinedSig) {
    telemetryCache.set(conversationId, { sig: combinedSig, data: result });
    if (telemetryCache.size > 32) {
      const firstKey = telemetryCache.keys().next().value;
      if (firstKey) telemetryCache.delete(firstKey);
    }
  }

  return result;
}
