// What Buildyboy knows about Claude models: list prices, for cost estimates, and context windows, for the context meter.
// Both are fallbacks for sessions without the statusline bridge or a final cost. A model arrives as an API id
// (`claude-opus-5-6`, `claude-haiku-4-5-20251001`, `claude-opus-4-6[1m]`), as the statusline's display name (`Opus 5.6`)
// or as an alias (`opus`), which means the current version.
//
// MODEL LAUNCH: add a row on top of the family when a version changes its price. Checked 2026-12-22 against
// https://platform.claude.com/docs/en/about-claude/pricing and https://code.claude.com/docs/en/model-config

/** $ per million tokens: input, output, cache read, cache write (5 minutes). */
type Price = readonly [input: number, output: number, cacheRead: number, cacheWrite: number];

interface Family {
  /** newest first: the price from this version on; the last row also covers everything older */
  prices: readonly (readonly [from: number, price: Price])[];
  /** the first version Claude Code runs with a 1M window without a `[1m]` suffix */
  native1m: number;
}

/** 5.6 → 506, so that 5.10 sorts after 5.9. */
const v = (major: number, minor = 0) => major * 100 + minor;

const FABLE: Family = {
  prices: [[v(5, 2), [8, 40, 0.2, 10]], [v(5, 1), [10, 50, 0.25, 12.5]], [0, [10, 50, 1, 12.5]]],
  native1m: 0,
};

const FAMILIES: Record<string, Family> = {
  fable: FABLE,
  mythos: FABLE,
  opus: {
    prices: [[v(5, 5), [4, 20, 0.2, 5]], [v(4, 5), [5, 25, 0.5, 6.25]], [0, [15, 75, 1.5, 18.75]]],
    native1m: v(4, 7),
  },
  sonnet: {
    prices: [[v(5, 5), [2, 10, 0.1, 2.5]], [v(5), [2, 10, 0.2, 2.5]], [0, [3, 15, 0.3, 3.75]]],
    native1m: v(5),
  },
  haiku: {
    // 5.5 costs five times as much for a request whose prompt is over 100K tokens; session totals can't tell those apart
    prices: [[v(5, 5), [0.1, 0.5, 0.01, 0.125]], [0, [1, 5, 0.1, 1.25]]],
    native1m: v(5, 5),
  },
};

// one or two digits per part, so the date of `claude-opus-4-20250514` is not read as a minor version
const MODEL_RE = /(fable|mythos|opus|sonnet|haiku)(?:[- ](\d{1,2})(?!\d)(?:[-.](\d{1,2})(?!\d))?)?/i;

function parseModel(model: string | null): { family: Family; version: number } | null {
  const m = model ? MODEL_RE.exec(model) : null;
  if (!m) return null;
  return { family: FAMILIES[m[1].toLowerCase()], version: m[2] ? v(Number(m[2]), Number(m[3] ?? 0)) : Infinity };
}

/** `cacheWrite1h` is the part of `cacheWrite` kept for an hour, which costs twice the input price on every model. */
export function estimateCost(model: string | null, t: { input: number; output: number; cacheRead: number; cacheWrite: number; cacheWrite1h?: number }): number {
  const { family, version } = parseModel(model) ?? { family: FAMILIES.sonnet, version: Infinity };
  const p = family.prices.find(([from]) => version >= from)![1];
  const h = t.cacheWrite1h ?? 0;
  return (t.input * p[0] + t.output * p[1] + t.cacheRead * p[2] + (t.cacheWrite - h) * p[3] + h * 2 * p[0]) / 1e6;
}

const WINDOW_200K = 200_000;
const WINDOW_1M = 1_000_000;

/**
 * The context window Claude Code gives the model. `used` is the size of the last request: more than 200K fits only in a
 * 1M window, which matters for 4.6 models started with `[1m]` (transcripts name them without the suffix).
 */
export function contextWindow(model: string | null, used = 0): number {
  if (used > WINDOW_200K || /\[1m\]/i.test(model ?? '')) return WINDOW_1M;
  const m = parseModel(model);
  // Claude Code assumes 1M for a model it doesn't know
  return !m || m.version >= m.family.native1m ? WINDOW_1M : WINDOW_200K;
}
