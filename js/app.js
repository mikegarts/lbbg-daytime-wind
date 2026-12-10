import {
  prepare, scopeDays, hourProfile, strongestWindows, daysAbove, pad,
  directionStats, prevailing, hourPairs, SECTOR_NAMES, SPEED_BINS,
} from "./wind.js";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// Wind speed colour scale: cool blue -> warm orange -> hot red (knots).
const STOPS = [
  [3, [36, 72, 128]],
  [6, [48, 116, 186]],
  [8.5, [96, 168, 222]],
  [10, [176, 210, 214]],
  [11, [240, 206, 138]],
  [12.5, [244, 156, 74]],
  [14, [232, 100, 46]],
  [16, [200, 44, 40]],
  [18, [150, 20, 40]],
];
const RAMP_TICKS = [4, 8, 12, 16];

function colour(kt) {
  if (kt <= STOPS[0][0]) return rgb(STOPS[0][1]);
  for (let i = 1; i < STOPS.length; i++) {
    const [k1, c1] = STOPS[i];
    const [k0, c0] = STOPS[i - 1];
    if (kt <= k1) {
      const t = (kt - k0) / (k1 - k0);
      return rgb(c0.map((v, j) => v + (c1[j] - v) * t));
    }
  }
  return rgb(STOPS[STOPS.length - 1][1]);
}
const rgb = (c) => `rgb(${c.map(Math.round).join(",")})`;

const $ = (id) => document.getElementById(id);
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
const fmt1 = (v) => v.toFixed(1);
const fmtDays = (v, scope) => (scope === "all" ? v.toFixed(1) : String(v));
const listHours = (hs) => hs.map(pad).join(hs.length > 2 ? ", " : " and ").replace(/, ([^,]*)$/, " and $1");

/** Hours that only summer-time (EEST) days have, from config. */
function summerOnlyHours() {
  const { summer, winter } = D.config.daytime;
  const out = [];
  for (let h = summer.start_hour; h < summer.end_hour; h++) if (h < winter.start_hour || h >= winter.end_hour) out.push(h);
  return out;
}

// ---------------------------------------------------------------- state ---

let D; // prepared data
const state = { scope: "all", len: 3, start: 13, end: 16, thr: 10, rose: "all" };

function readHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  if (p.has("scope")) state.scope = p.get("scope");
  for (const k of ["len", "start", "end", "thr"]) if (p.has(k) && !isNaN(+p.get(k))) state[k] = +p.get(k);
  if (p.get("rose") === "q") state.rose = "q";
}
function writeHash() {
  const p = new URLSearchParams({ scope: state.scope, len: state.len, start: state.start, end: state.end, thr: state.thr, rose: state.rose === "q" ? "q" : "all" });
  history.replaceState(null, "", "#" + p.toString());
}
function sanitize() {
  const yrs = new Set(D.years.map((y) => String(y.year)));
  if (state.scope !== "all" && !yrs.has(state.scope)) state.scope = "all";
  const { min, max } = D.config.selector_hours;
  state.len = Math.min(Math.max(Math.round(state.len) || 3, 1), D.config.max_window_hours);
  state.start = Math.min(Math.max(state.start, min), max - 1);
  state.end = Math.min(Math.max(state.end, state.start + 1), max);
  if (!(state.thr >= 0)) state.thr = 10;
}

// -------------------------------------------------------------- tooltip ---

const tip = $("tip");
function showTip(target, ev, lines) {
  tip.replaceChildren();
  const [value, ...rest] = lines;
  tip.append(el("span", "v", value));
  for (const l of rest) {
    if (typeof l === "string") { tip.append(el("div", "", l)); continue; }
    const row = el("div", "dirline");
    if (l.sector !== undefined) row.append(dirArrow(l.sector));
    row.append(l.text);
    tip.append(row);
  }
  tip.hidden = false;
  const r = target.getBoundingClientRect();
  const x = ev && ev.clientX ? ev.clientX : r.left + r.width / 2;
  const y = ev && ev.clientY ? ev.clientY : r.top;
  const w = tip.offsetWidth, h = tip.offsetHeight;
  tip.style.left = Math.min(Math.max(8, x - w / 2), innerWidth - w - 8) + "px";
  tip.style.top = (y - h - 12 < 8 ? y + 18 : y - h - 12) + "px";
}
const hideTip = () => (tip.hidden = true);
function hover(node, linesFn) {
  node.addEventListener("pointermove", (e) => showTip(node, e, linesFn()));
  node.addEventListener("pointerleave", hideTip);
  node.addEventListener("focus", () => showTip(node, null, linesFn()));
  node.addEventListener("blur", hideTip);
}

// ------------------------------------------------------------ controls ---

function yearInfo(y) {
  return D.years.find((r) => r.year === +y);
}
function scopeLabel(scope = state.scope) {
  if (scope === "all") return `All years (${D.config.all_years_from}–${D.years.at(-1).year})`;
  return scope;
}

function buildControls() {
  const sel = $("scope");
  sel.append(new Option(scopeLabel("all"), "all"));
  const recent = el("optgroup");
  recent.label = `Single year · ${D.config.all_years_from} on`;
  const older = el("optgroup");
  older.label = "Earlier records (older instruments)";
  for (const y of [...D.years].reverse()) {
    const tag = y.current ? " · in progress" : y.partial ? " · partial" : "";
    (y.year >= D.config.all_years_from ? recent : older).append(new Option(`${y.year}${tag}`, String(y.year)));
  }
  sel.append(recent, older);

  const { min, max } = D.config.selector_hours;
  for (let h = min; h < max; h++) $("start").append(new Option(pad(h), h));
  for (let h = min + 1; h <= max; h++) $("end").append(new Option(pad(h), h));

  sel.value = state.scope;
  $("len").max = D.config.max_window_hours;
  $("len").value = state.len;
  $("start").value = state.start;
  $("end").value = state.end;
  $("thr").value = state.thr;

  sel.addEventListener("change", () => { state.scope = sel.value; render(); });
  $("len").addEventListener("input", () => { state.len = +$("len").value; render(); });
  $("start").addEventListener("change", () => {
    state.start = +$("start").value;
    if (state.end <= state.start) state.end = state.start + 1;
    $("end").value = state.end;
    render();
  });
  $("end").addEventListener("change", () => {
    state.end = +$("end").value;
    if (state.start >= state.end) state.start = state.end - 1;
    $("start").value = state.start;
    render();
  });
  $("rose-mode").addEventListener("change", () => { state.rose = $("rose-mode").value; render(); });
  $("thr").addEventListener("input", () => {
    const v = parseFloat($("thr").value);
    if (v >= 0) { state.thr = v; render(); }
  });
}

// --------------------------------------------------------------- render ---

function render() {
  writeHash();
  hideTip();
  const days = scopeDays(D, state.scope);
  renderScopeNote(days);
  renderHeat(days);
  const res = renderBars();
  renderRoses(days, res);
}

function renderScopeNote(days) {
  const note = $("scope-note");
  note.replaceChildren();
  if (state.scope === "all") {
    note.textContent = `${days.length.toLocaleString("en")} days with daytime data. Single years run back to ${D.years[0].year}.`;
    return;
  }
  const y = yearInfo(state.scope);
  note.append(`${y.daytime_days} days with daytime data, ${y.full_days} with every daytime hour. `);
  if (y.current) note.append(el("span", "flag", `Year in progress (to ${D.data_to}).`));
  else if (y.partial) note.append(el("span", "flag", "Partial year: under " + D.config.partial_year_full_days + " fully covered days."));
  if (y.year < D.config.all_years_from) note.append(" Older record: different instruments and reporting cycle.");
}

function renderHeat(days) {
  const heat = $("heat");
  const H = D.hours.length;
  heat.style.setProperty("--hours", H);
  heat.replaceChildren();
  const prof = hourProfile(D, days);
  const byMonth = Array.from({ length: 12 }, () => []);
  for (const x of days) byMonth[x.month - 1].push(x);
  const wins = strongestWindows(D, prof, state.len);
  $("len-out").textContent = `${state.len} h`;

  heat.append(el("div", "hcol", ""));
  for (const h of D.hours) {
    const c = el("div", "hcol");
    c.append(String(h).padStart(2, "0"), el("span", "h-full", ":00"));
    heat.append(c);
  }
  heat.append(el("div", "hcol", "Strongest"));

  prof.forEach((row, m) => {
    const gridRow = m + 2;
    const lab = el("div", "mrow", MONTHS[m]);
    lab.style.gridRow = gridRow;
    heat.append(lab);
    row.forEach((c, i) => {
      const cell = el("div", c ? "cell" : "cell empty");
      cell.style.gridRow = gridRow;
      cell.style.gridColumn = i + 2;
      cell.tabIndex = c ? 0 : -1;
      const h = D.hours[i];
      if (c) {
        cell.style.background = colour(c.mean);
        cell.setAttribute("aria-label", `${MONTHS_LONG[m]} ${pad(h)}: ${fmt1(c.mean)} knots`);
        hover(cell, () => [
          `${fmt1(c.mean)} kt`,
          `${MONTHS_LONG[m]} · ${pad(h)}–${pad(h + 1)}`,
          dirLine(directionStats(hourPairs(D, byMonth[m], h, h + 1)), "hours"),
          `${c.n.toLocaleString("en")} days of data`,
        ]);
      } else {
        cell.setAttribute("aria-label", `${MONTHS_LONG[m]} ${pad(h)}: no data`);
      }
      heat.append(cell);
    });
    const w = wins[m];
    const wl = el("div", w ? "wlabel" : "wlabel none");
    wl.style.gridRow = gridRow;
    wl.style.gridColumn = H + 2;
    if (w) {
      wl.append(el("span", "", `${pad(w.start)}–${pad(w.end)}`), el("span", "kt", `${fmt1(w.mean)}kt`));
      const box = el("div", "win");
      box.style.gridRow = gridRow;
      box.style.gridColumn = `${D.hours.indexOf(w.start) + 2} / span ${state.len}`;
      heat.append(box);
    } else {
      wl.textContent = row.some(Boolean) ? `no ${state.len} h run` : "no data";
    }
    heat.append(wl);
  });

  const notes = [];
  if (wins.some((w, m) => !w && prof[m].some(Boolean))) {
    const w = D.config.daytime.winter;
    notes.push(`Winter daytime is only ${w.end_hour - w.start_hour} hours (${pad(w.start_hour)}–${pad(w.end_hour)}), so a ${state.len} h window doesn't fit in those months.`);
  }
  notes.push(state.scope === "all"
    ? `Each cell averages that hour across all days of the month from ${D.config.all_years_from} on. Hatched cells have no data.`
    : `Hatched cells have no data. March and October mix summer-time and winter-time days, so ${listHours(summerOnlyHours())} there come from summer-time days only.`);
  $("heat-note").textContent = notes.join(" ");

  // table view
  const t = $("heat-table");
  t.replaceChildren();
  const hr = el("tr");
  hr.append(el("th", "", "Month"), ...D.hours.map((h) => el("th", "", pad(h))), el("th", "", `Strongest ${state.len} h`));
  t.append(el("thead"));
  t.tHead.append(hr);
  const tb = t.appendChild(el("tbody"));
  prof.forEach((row, m) => {
    const tr = el("tr");
    tr.append(el("td", "", MONTHS[m]), ...row.map((c) => el("td", "", c ? fmt1(c.mean) : "—")));
    const w = wins[m];
    tr.append(el("td", "", w ? `${pad(w.start)}–${pad(w.end)} · ${fmt1(w.mean)}kt` : "—"));
    tb.append(tr);
  });
}

function renderBars() {
  const { scope, start, end, thr } = state;
  const res = daysAbove(D, scope, start, end, thr);
  const bars = $("bars");
  bars.replaceChildren();
  const yMax = 31;
  for (const v of [0, 10, 20, 30]) {
    const g = el("div", "grid");
    g.style.top = `calc((100% - 26px) * ${1 - v / yMax})`;
    const tk = el("div", "tick", String(v));
    tk.style.top = g.style.top;
    bars.append(g, tk);
  }
  const win = `${pad(start)}–${pad(end)}`;
  res.months.forEach((m, i) => {
    const b = el("div", "bar");
    b.style.gridColumn = i + 2;
    b.tabIndex = 0;
    const inner = el("div");
    inner.style.cssText = "position:absolute;inset:0 0 26px 0;display:flex;justify-content:center;";
    if (m.covered !== null) {
      const track = el("div", "track");
      track.style.height = `${(m.covered / yMax) * 100}%`;
      const fill = el("div", "fill");
      fill.style.height = `${(m.qualifying / yMax) * 100}%`;
      if (m.qualifying === 0) fill.style.display = "none";
      const val = el("div", "val", fmtDays(m.qualifying, scope));
      val.style.bottom = `${(m.qualifying / yMax) * 100}%`;
      inner.append(track, fill, val);
    } else {
      inner.append(el("div", "nod", "—"));
    }
    b.append(inner, el("div", "mlab", MONTHS[i]));
    const lines = () => {
      if (m.covered === null) {
        return scope === "all"
          ? ["No data", `${MONTHS_LONG[i]}: no year had ${D.config.min_covered_days_per_year_month}+ fully covered days for ${win}`]
          : ["No data", `${MONTHS_LONG[i]} ${scope}: no day with every hour of ${win}`];
      }
      const dir = m.qualDays.length
        ? dirLine(directionStats(hourPairs(D, m.qualDays, start, end)), "window hours on qualifying days")
        : "No qualifying days";
      return scope === "all"
        ? [`${fmt1(m.qualifying)} days / year`, `${MONTHS_LONG[i]} · ${win} ≥ ${thr} kt`, dir, `Average of ${m.years} years · ${fmt1(m.covered)} covered days per year`]
        : [`${m.qualifying} of ${m.covered} days`, `${MONTHS_LONG[i]} ${scope} · ${win} ≥ ${thr} kt`, dir];
    };
    b.setAttribute("aria-label", lines().map((l) => (typeof l === "string" ? l : l.text)).join(", "));
    hover(b, lines);
    bars.append(b);
  });

  // summary line
  const s = $("summary");
  s.replaceChildren();
  const T = res.totals;
  if (scope === "all") {
    s.append(el("span", "big", fmt1(T.perYear)), ` days a year on average had a ${win} mean of ≥ ${thr} kt.`);
    const d = el("span", "detail");
    d.append(`Based on ${T.qualifying.toLocaleString("en")} qualifying of ${T.covered.toLocaleString("en")} fully covered days in ${T.yearMonths} year-months`);
    if (T.dropped) d.append(`. ${T.dropped} year-months with fewer than ${D.config.min_covered_days_per_year_month} covered days were left out`);
    d.append(".");
    s.append(d);
  } else {
    s.append(el("span", "big", String(T.qualifying)), ` of `, el("span", "num", String(T.covered)),
      ` fully covered days in ${scope} had a ${win} mean of ≥ ${thr} kt`);
    if (T.covered) s.append(` (${Math.round((100 * T.qualifying) / T.covered)}%)`);
    s.append(".");
  }

  const notes = [];
  const summerOnly = summerOnlyHours().filter((h) => h >= start && h < end);
  if (summerOnly.length) notes.push(`${win} uses ${listHours(summerOnly)}, which only summer-time days have, so winter months show no data.`);
  notes.push(scope === "all"
    ? `Bars show the average count per year. Only year-months with ≥ ${D.config.min_covered_days_per_year_month} fully covered days count. The darker track is the average number of fully covered days.`
    : "The darker track is the number of days with data in every hour of the window. Days with gaps are left out, never part-averaged.");
  $("bars-note").textContent = notes.join(" ");

  const t = $("bars-table");
  t.replaceChildren();
  const hr = el("tr");
  hr.append(...(scope === "all"
    ? ["Month", "Qualifying days / year", "Covered days / year", "Years used"]
    : ["Month", "Qualifying days", "Fully covered days"]).map((x) => el("th", "", x)));
  t.append(el("thead"));
  t.tHead.append(hr);
  const tb = t.appendChild(el("tbody"));
  res.months.forEach((m, i) => {
    const tr = el("tr");
    const cells = [MONTHS[i], m.covered === null ? "—" : fmtDays(m.qualifying, scope), m.covered === null ? "—" : fmtDays(m.covered, scope)];
    if (scope === "all") cells.push(m.years ? String(m.years) : "—");
    tr.append(...cells.map((x) => el("td", "", x)));
    tb.append(tr);
  });
  return res;
}

// ----------------------------------------------------------- direction ---

/** Small arrow pointing where the wind blows TO (it comes from `sector`). */
function dirArrow(sector) {
  const a = el("span", "arrow", "↑");
  a.style.transform = `rotate(${sector * 22.5 + 180}deg)`;
  a.setAttribute("aria-hidden", "true");
  return a;
}

/** Tooltip line for the prevailing direction of a set of hours. */
function dirLine(stats, what) {
  const p = prevailing(stats);
  if (!p) return stats.total ? `No prevailing direction (${pct(stats.calm + stats.variable, stats.total)} calm or variable)` : "No direction data";
  return { sector: p.sector, text: `Mostly from ${p.name} · ${pct(sectorTotal(stats, p.sector), stats.total)} of ${what}` };
}
const sectorTotal = (stats, k) => stats.sectors[k].reduce((a, b) => a + b, 0);
const pct = (n, total) => (total ? `${Math.round((100 * n) / total)}%` : "—");

const BIN_COLOURS = [4, 8, 12.5, 16.5, 19].map((k) => colour(k));
function binLabel(b) {
  if (b === 0) return `< ${SPEED_BINS[0]} kt`;
  if (b === SPEED_BINS.length) return `≥ ${SPEED_BINS.at(-1)} kt`;
  return `${SPEED_BINS[b - 1]}–${SPEED_BINS[b]} kt`;
}

const SVGNS = "http://www.w3.org/2000/svg";
function svg(tag, attrs = {}) {
  const e = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
}
const polar = (r, deg) => [r * Math.sin((deg * Math.PI) / 180), -r * Math.cos((deg * Math.PI) / 180)];
function wedge(r0, r1, a0, a1) {
  const [x0, y0] = polar(r1, a0), [x1, y1] = polar(r1, a1);
  const [x2, y2] = polar(r0, a1), [x3, y3] = polar(r0, a0);
  const f = (v) => v.toFixed(2);
  return `M${f(x3)},${f(y3)} L${f(x0)},${f(y0)} A${r1},${r1} 0 0 1 ${f(x1)},${f(y1)} L${f(x2)},${f(y2)}` +
    (r0 > 0 ? ` A${r0},${r0} 0 0 0 ${f(x3)},${f(y3)}` : "") + " Z";
}

function renderRoses(days, barsRes) {
  const { start, end, thr, scope } = state;
  const win = `${pad(start)}–${pad(end)}`;
  const qual = state.rose === "q";
  $("rose-mode").value = state.rose;

  const byMonth = Array.from({ length: 12 }, () => []);
  for (const x of days) byMonth[x.month - 1].push(x);
  const stats = byMonth.map((ds, m) =>
    qual ? directionStats(hourPairs(D, barsRes.months[m].qualDays, start, end)) : directionStats(hourPairs(D, ds)));

  // shared radial scale: the largest sector share, rounded up to a 5% step
  let maxShare = 0;
  for (const st of stats) for (let k = 0; k < 16; k++) if (st.total) maxShare = Math.max(maxShare, sectorTotal(st, k) / st.total);
  const top = Math.max(0.05, Math.ceil(maxShare * 20) / 20);
  const ringStep = top > 0.3 ? 0.1 : top > 0.15 ? 0.05 : 0.025;

  const wrap = $("roses");
  wrap.replaceChildren();
  const R = 64, R0 = 6;
  stats.forEach((st, m) => {
    const fig = el("figure", "rose");
    const s = svg("svg", { viewBox: "-80 -80 160 160", role: "img" });
    const p = prevailing(st);
    s.setAttribute("aria-label", `${MONTHS_LONG[m]}: ${p ? `mostly from ${p.name}, ${pct(sectorTotal(st, p.sector), st.total)}` : "no direction data"}`);
    for (let r = ringStep; r <= top + 1e-9; r += ringStep) {
      s.append(svg("circle", { r: (R0 + (R - R0) * (r / top)).toFixed(2), class: "ring" }));
    }
    for (const [lab, deg] of [["N", 0], ["E", 90], ["S", 180], ["W", 270]]) {
      const [x, y] = polar(R + 9, deg);
      const t = svg("text", { x: x.toFixed(1), y: (y + 3).toFixed(1), class: "card" });
      t.textContent = lab;
      s.append(t);
    }
    if (st.total) {
      for (let k = 0; k < 16; k++) {
        const a0 = k * 22.5 - 9.5, a1 = k * 22.5 + 9.5;
        let acc = 0;
        st.sectors[k].forEach((n, b) => {
          if (!n) return;
          const r0 = R0 + (R - R0) * (acc / st.total / top);
          acc += n;
          const r1 = R0 + (R - R0) * (acc / st.total / top);
          s.append(svg("path", { d: wedge(r0, r1, a0, a1), fill: BIN_COLOURS[b], class: "petal" }));
        });
        // transparent hit area covering the full sector
        const hit = svg("path", { d: wedge(0, R + 4, k * 22.5 - 11.25, k * 22.5 + 11.25), class: "hit" });
        const n = sectorTotal(st, k);
        hover(hit, () => [
          `${pct(n, st.total)} from ${SECTOR_NAMES[k]}`,
          `${MONTHS_LONG[m]} · ${qual ? `${win} on days ≥ ${thr} kt` : "all daytime hours"}`,
          ...st.sectors[k].map((c, b) => (c ? `${binLabel(b)}: ${pct(c, st.total)}` : null)).filter(Boolean).reverse(),
        ]);
        s.append(hit);
      }
    }
    const cap = el("figcaption");
    cap.append(el("b", "", MONTHS[m]));
    if (!st.total) cap.append(el("span", "rmeta", qual ? "no qualifying days" : "no data"));
    else {
      if (p) {
        const main = el("span", "rmain");
        main.append(dirArrow(p.sector), `${p.name} ${pct(sectorTotal(st, p.sector), st.total)}`);
        cap.append(main);
      }
      cap.append(el("span", "rmeta", `var ${pct(st.variable, st.total)} · calm ${pct(st.calm, st.total)}`));
    }
    fig.append(s, cap);
    wrap.append(fig);
  });

  // legend
  const lg = $("rose-legend");
  lg.replaceChildren();
  for (let b = SPEED_BINS.length; b >= 0; b--) {
    const it = el("span");
    const sw = el("i", "sw");
    sw.style.background = BIN_COLOURS[b];
    it.append(sw, binLabel(b));
    lg.append(it);
  }

  const scopeTxt = scope === "all" ? `${D.config.all_years_from} on` : scope;
  $("rose-note").textContent = (qual
    ? `Only the ${win} hours of days whose ${win} mean reached ≥ ${thr} kt (the same days as the bars above), ${scopeTxt}.`
    : `All daytime hours, ${scopeTxt}.`) +
    ` Petal length = share of hours with the wind from that direction (where it blows from); rings every ${Math.round(ringStep * 1000) / 10}%, same scale for every month. "Var" = variable (VRB) reports with no direction.`;

  // table
  const t = $("rose-table");
  t.replaceChildren();
  t.append(el("thead"));
  const hr = el("tr");
  hr.append(el("th", "", "Month"), ...SECTOR_NAMES.map((n) => el("th", "", n)), el("th", "", "Var"), el("th", "", "Calm"), el("th", "", "Hours"));
  t.tHead.append(hr);
  const tb = t.appendChild(el("tbody"));
  stats.forEach((st, m) => {
    const tr = el("tr");
    tr.append(el("td", "", MONTHS[m]),
      ...SECTOR_NAMES.map((_, k) => el("td", "", st.total ? pct(sectorTotal(st, k), st.total) : "—")),
      el("td", "", pct(st.variable, st.total)), el("td", "", pct(st.calm, st.total)), el("td", "", st.total.toLocaleString("en")));
    tb.append(tr);
  });
}

// ------------------------------------------------------- static text ---

function renderAbout() {
  const c = D.config;
  const ds = c.daytime;
  const body = $("def-body");
  for (const [name, k, tz] of [["Summer", "summer", "EEST, UTC+3"], ["Winter", "winter", "EET, UTC+2"]]) {
    const tr = el("tr");
    const hrs = [];
    for (let h = ds[k].start_hour; h < ds[k].end_hour; h++) hrs.push(h);
    tr.append(el("td", "", `${name} (${tz})`), el("td", "", `${pad(ds[k].start_hour)}–${pad(ds[k].end_hour)}`), el("td", "", hrs.join(", ")));
    body.append(tr);
  }

  $("window-expl").textContent = `A window such as 13:00–16:00 covers the hours starting at 13, 14 and 15, so the end hour is not included. Winter days have no data at ${listHours(summerOnlyHours())}, so windows that use those hours only count summer-time days.`;

  const last = D.years.at(-1).year;
  $("all-rule").textContent =
    `"All years" covers ${c.all_years_from}–${last}, the modern era of half-hourly reports. For days above threshold, each month shows the average count per year. Only year-months with at least ${c.min_covered_days_per_year_month} fully covered days are used, so gappy months don't drag the average down. For the hourly strip, each hour is averaged across all days of that month in those years.`;

  const yearsWithData = new Set(D.years.map((y) => y.year));
  const excluded = Object.keys(c.excluded_years).map(Number);
  const missing = [];
  for (let y = c.first_year; y <= last; y++) if (!yearsWithData.has(y) && !excluded.includes(y)) missing.push(y);
  const partial = D.years.filter((y) => y.partial && !y.current).map((y) => y.year);
  const cur = D.years.find((y) => y.current);

  const items = [
    `Data runs ${D.data_from} to ${D.data_to}. Last report: ${D.last_obs_utc} UTC.`,
    cur ? `${cur.year} is still in progress, so its counts are incomplete.` : null,
    partial.length ? `Partial years (fewer than ${c.partial_year_full_days} days with every daytime hour): ${partial.join(", ")}. They're marked in the year menu.` : null,
    missing.length ? `No reports in the archive for ${missing.join(", ")}.` : null,
    ...excluded.map((y) => `${y} is left out: ${c.excluded_years[y]}`),
    `Reports from before ${c.first_year} (1953–1967) are 1–2 a day at synoptic hours, so no window is ever complete. They're not used.`,
    `Years before ${c.all_years_from} come from older instruments and reporting cycles, and some have big gaps. Compare them with care.`,
    "Some speeds aren't whole numbers (e.g. 17.49 kt) because they were converted from m/s. They're used as reported.",
    "A report with speed but no direction is kept. Reports with no speed are dropped. Calm (0 kt) counts as 0.",
  ].filter(Boolean);
  const ul = $("caveats");
  for (const t of items) ul.append(el("li", "", t));

  $("meta").textContent = `${D.data_from} → ${D.data_to} · ${D.days.length.toLocaleString("en")} days · knots · local time`;
  $("foot").textContent = `Data built ${D.generated}. Speeds in knots (kt). Times are local, Europe/Sofia.`;

  const ramp = $("ramp");
  const lo = 3, hi = 18;
  const grad = [];
  for (let k = lo; k <= hi; k += 0.5) grad.push(`${colour(k)} ${((k - lo) / (hi - lo)) * 100}%`);
  ramp.style.background = `linear-gradient(90deg, ${grad.join(",")})`;
  for (const k of RAMP_TICKS) {
    const s = el("span", "", String(k));
    s.style.left = `${((k - lo) / (hi - lo)) * 100}%`;
    ramp.append(s);
  }
}

// ----------------------------------------------------------------- boot ---

async function main() {
  try {
    const r = await fetch("data/hourly.json");
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    D = prepare(await r.json());
  } catch (e) {
    $("meta").textContent = `Could not load data/hourly.json (${e.message}). Serve the site over HTTP, not from file://.`;
    return;
  }
  readHash();
  sanitize();
  buildControls();
  renderAbout();
  render();
}

main();
