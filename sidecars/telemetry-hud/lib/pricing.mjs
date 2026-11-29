/**
 * Lightweight built-in USD pricing table (per 1M tokens) for cost & cache-savings estimation.
 * Zero external dependencies; estimates are approximate reference values.
 */

const PRICING_RULES = [
  // Gemini 4 / Pro / Ultra family
  { match: /neon|ultra|opus/i, input: 15.0, cacheRead: 1.5, output: 75.0 },
  { match: /sonnet/i, input: 3.0, cacheRead: 0.3, output: 15.0 },
  { match: /hydrogen|pro|carbon|argon|orchestrator/i, input: 1.25, cacheRead: 0.3125, output: 10.0 },
  { match: /flash|lite|mini/i, input: 0.15, cacheRead: 0.0375, output: 0.6 },
  { match: /gpt/i, input: 2.5, cacheRead: 0.625, output: 10.0 },
];

const DEFAULT_RATE = { input: 1.25, cacheRead: 0.3125, output: 10.0 };

export function getModelRate(modelName = '') {
  const s = String(modelName || '');
  for (const rule of PRICING_RULES) {
    if (rule.match.test(s)) return rule;
  }
  return DEFAULT_RATE;
}

export function estimateTokenCost({
  model = '',
  inputTokens = 0,
  cacheReadTokens = 0,
  outputTokens = 0,
} = {}) {
  const rate = getModelRate(model);
  const inM = Math.max(0, Number(inputTokens || 0)) / 1e6;
  const cacheM = Math.max(0, Number(cacheReadTokens || 0)) / 1e6;
  const outM = Math.max(0, Number(outputTokens || 0)) / 1e6;

  const actualUsd = inM * rate.input + cacheM * rate.cacheRead + outM * rate.output;
  const withoutCacheUsd = (inM + cacheM) * rate.input + outM * rate.output;
  const cacheSavedUsd = Math.max(0, withoutCacheUsd - actualUsd);

  return {
    costUsd: Number(actualUsd.toFixed(6)),
    cacheSavedUsd: Number(cacheSavedUsd.toFixed(6)),
  };
}
