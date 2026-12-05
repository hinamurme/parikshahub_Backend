// Shift-wise normalisation (pure functions).
//
// Formula (mean / standard-deviation equating):
//
//   normalised = globalMean + (raw - shiftMean) * (globalSD / shiftSD)
//
// i.e. a candidate keeps their position relative to their own shift (z-score)
// and that position is mapped onto the distribution of all shifts together.
// If a shift has no spread (shiftSD = 0) only the mean shift is applied.
// Population standard deviation is used. Shift statistics keep 5 decimals;
// the normalised mark itself is rounded to 2 decimal places (assessment rule).
//
// NOTE: if the assessment specifies a different formula, replace ONLY
// `normaliseScore` below (and METHOD); everything else stays the same.
const METHOD = "MEAN_SD_EQUATING_2DP_V2";

const round = (value, places = 5) => Math.round(value * 10 ** places) / 10 ** places;

function stats(values) {
  const count = values.length;
  const mean = values.reduce((a, b) => a + b, 0) / count;
  const variance = values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / count;
  return { count, mean: round(mean), sd: round(Math.sqrt(variance)), min: Math.min(...values), max: Math.max(...values) };
}

function normaliseScore(raw, shift, global) {
  if (shift.sd === 0) return round(global.mean + (raw - shift.mean), 2);
  return round(global.mean + (raw - shift.mean) * (global.sd / shift.sd), 2);
}

// entries: [{ rollNumber, shiftId, rawScore }]
function normalise(entries) {
  const byShift = new Map();
  for (const entry of entries) {
    if (!byShift.has(entry.shiftId)) byShift.set(entry.shiftId, []);
    byShift.get(entry.shiftId).push(entry.rawScore);
  }
  const shiftStats = Object.fromEntries([...byShift].map(([shiftId, values]) => [shiftId, stats(values)]));
  const globalStats = stats(entries.map((e) => e.rawScore));
  const scored = entries.map((e) => ({ ...e, normalisedScore: normaliseScore(e.rawScore, shiftStats[e.shiftId], globalStats) }));
  return { method: METHOD, shiftStats, globalStats, scored };
}

module.exports = { normalise, normaliseScore, stats };
