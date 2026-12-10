// Pure aggregation logic for the LBBG daytime wind site.
// Mirrors wind/core.py; tests/wind_js.test.mjs checks both agree on the regression values.

export const SECTOR_NAMES = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
export const DIR_VARIABLE = 16;
export const DIR_CALM = 17;
/** Speed bins (kt) for the wind rose: [0,5), [5,10), [10,15), [15,20), [20,∞). */
export const SPEED_BINS = [5, 10, 15, 20];

/** Direction code char -> 0..15 sector, 16 variable, 17 calm, null no data. */
function decodeDir(c) {
  if (c === "v") return DIR_VARIABLE;
  if (c === "-") return DIR_CALM;
  if (c === ".") return null;
  return parseInt(c, 16);
}

/** Parse hourly.json into {hours, days:[{date, year, month, v:[...], dir:[...]}], ...}. */
export function prepare(data) {
  const H = data.hours.length;
  const days = data.days.map((row) => {
    const date = row[0];
    const dirs = typeof row[H + 1] === "string" ? row[H + 1] : ".".repeat(H);
    return {
      date,
      year: +date.slice(0, 4),
      month: +date.slice(5, 7),
      v: row.slice(1, H + 1), // hourly means aligned with data.hours, null = no data
      dir: [...dirs].map(decodeDir), // direction per hour, see decodeDir
    };
  });
  return { ...data, days };
}

/**
 * Direction counts over (day, hourIndex) pairs.
 * Returns {sectors: 16 × (SPEED_BINS.length + 1) counts, variable, calm, total}.
 */
export function directionStats(pairs) {
  const sectors = Array.from({ length: 16 }, () => new Array(SPEED_BINS.length + 1).fill(0));
  let variable = 0, calm = 0, total = 0;
  for (const [day, i] of pairs) {
    const c = day.dir[i];
    if (c === null || c === undefined) continue;
    total += 1;
    if (c === DIR_VARIABLE) variable += 1;
    else if (c === DIR_CALM) calm += 1;
    else {
      const v = day.v[i] ?? 0;
      let b = SPEED_BINS.findIndex((edge) => v < edge);
      if (b < 0) b = SPEED_BINS.length;
      sectors[c][b] += 1;
    }
  }
  return { sectors, variable, calm, total };
}

/** The most common compass sector: {sector, name, share of all hours with direction info} or null. */
export function prevailing(stats) {
  let best = -1, bestN = 0;
  stats.sectors.forEach((bins, k) => {
    const n = bins.reduce((a, b) => a + b, 0);
    if (n > bestN) { best = k; bestN = n; }
  });
  return best < 0 ? null : { sector: best, name: SECTOR_NAMES[best], share: bestN / stats.total };
}

/** (day, hourIndex) pairs for the given days, all hours or only hours in [start, end). */
export function* hourPairs(d, days, start = -Infinity, end = Infinity) {
  for (const day of days) {
    for (let i = 0; i < d.hours.length; i++) {
      if (d.hours[i] >= start && d.hours[i] < end) yield [day, i];
    }
  }
}

/** Days in scope: "all" = baseline years (config.all_years_from on); otherwise one year. */
export function scopeDays(d, scope) {
  if (scope === "all") return d.days.filter((x) => x.year >= d.config.all_years_from);
  return d.days.filter((x) => x.year === +scope);
}

/** Month × hour mean of hourly values: profile[month-1][hourIdx] = {mean, n} or null. */
export function hourProfile(d, days) {
  const H = d.hours.length;
  const sum = Array.from({ length: 12 }, () => new Array(H).fill(0));
  const cnt = Array.from({ length: 12 }, () => new Array(H).fill(0));
  for (const x of days) {
    for (let i = 0; i < H; i++) {
      const val = x.v[i];
      if (val !== null) {
        sum[x.month - 1][i] += val;
        cnt[x.month - 1][i] += 1;
      }
    }
  }
  return sum.map((row, m) => row.map((s, i) => (cnt[m][i] ? { mean: s / cnt[m][i], n: cnt[m][i] } : null)));
}

/** Strongest consecutive window of `len` hours per month; every hour must have data. */
export function strongestWindows(d, profile, len) {
  return profile.map((row) => {
    let best = null;
    for (let i = 0; i + len <= row.length; i++) {
      const cells = row.slice(i, i + len);
      if (cells.some((c) => c === null)) continue;
      const mean = cells.reduce((a, c) => a + c.mean, 0) / len;
      if (!best || mean > best.mean) best = { start: d.hours[i], end: d.hours[i] + len, mean };
    }
    return best;
  });
}

/** Daily window average over hour buckets [start, end), or null if any hour is missing. */
export function windowAvg(d, day, start, end) {
  let s = 0;
  for (let h = start; h < end; h++) {
    const i = d.hours.indexOf(h);
    if (i < 0 || day.v[i] === null) return null;
    s += day.v[i];
  }
  return s / (end - start);
}

/** Per year-month: covered (fully covered days) and qualifying (avg >= threshold). */
export function yearMonthCounts(d, days, start, end, threshold) {
  const ym = new Map();
  for (const x of days) {
    const a = windowAvg(d, x, start, end);
    if (a === null) continue;
    const k = x.year * 100 + x.month;
    const r = ym.get(k) || { year: x.year, month: x.month, covered: 0, qualifying: 0, qualDays: [] };
    r.covered += 1;
    if (a >= threshold) {
      r.qualifying += 1;
      r.qualDays.push(x);
    }
    ym.set(k, r);
  }
  return [...ym.values()];
}

/**
 * Monthly result for the days-above panel.
 * Single year: raw counts. All years: mean per year over year-months with
 * >= min_covered_days_per_year_month covered days.
 * Returns {months:[{month, qualifying, covered, years, qualDays}], totals}.
 * qualDays: the qualifying day objects behind each month (eligible year-months only).
 */
export function daysAbove(d, scope, start, end, threshold) {
  const ym = yearMonthCounts(d, scopeDays(d, scope), start, end, threshold);
  const months = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, qualifying: null, covered: null, years: 0, qualDays: [] }));
  if (scope !== "all") {
    for (const r of ym) Object.assign(months[r.month - 1], { qualifying: r.qualifying, covered: r.covered, years: 1, qualDays: r.qualDays });
    const q = ym.reduce((a, r) => a + r.qualifying, 0);
    const c = ym.reduce((a, r) => a + r.covered, 0);
    return { months, totals: { qualifying: q, covered: c, yearMonths: ym.length, dropped: 0 } };
  }
  const minDays = d.config.min_covered_days_per_year_month;
  const eligible = ym.filter((r) => r.covered >= minDays);
  for (const m of months) {
    const rs = eligible.filter((r) => r.month === m.month);
    if (!rs.length) continue;
    m.years = rs.length;
    m.qualifying = rs.reduce((a, r) => a + r.qualifying, 0) / rs.length;
    m.covered = rs.reduce((a, r) => a + r.covered, 0) / rs.length;
    m.qualDays = rs.flatMap((r) => r.qualDays);
  }
  return {
    months,
    totals: {
      qualifying: eligible.reduce((a, r) => a + r.qualifying, 0),
      covered: eligible.reduce((a, r) => a + r.covered, 0),
      yearMonths: eligible.length,
      dropped: ym.length - eligible.length,
      perYear: months.reduce((a, m) => a + (m.qualifying ?? 0), 0),
    },
  };
}

export const pad = (h) => `${String(h).padStart(2, "0")}:00`;
