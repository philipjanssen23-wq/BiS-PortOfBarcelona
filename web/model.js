/* Shared shore power model, used by the simulator (one day) and the year summary (many days).
   Settings live in one object S and are remembered in the browser, so both pages use the same scenario. */
(function () {
  const tz = "Europe/Madrid";

  /* ---------- fixed assumptions (sources and status: docs/BiS Group 4 - Data overview.xlsx, sheet Assumptions) ---------- */
  const A = {
    kwPerGt: 0.045,        // hotel load at berth, kW per GT at 20 °C
    tempSlope: 0.025,      // +2.5% demand per °C above 20 °C (air conditioning)
    co2Fuel: 0.69,         // t CO2 per MWh made on board (0.215 t gasoil per MWh x 3.206 t CO2 per t)
    noxFuel: 10,           // kg NOx per MWh made on board (auxiliary engines)
    so2Fuel: 0.43,         // kg SO2 per MWh (gasoil with 0.1% sulphur: 2 x 0.001 x 0.215 t per MWh)
    pmFuel: 0.2,           // kg particulate matter per MWh (assumption, to verify)
    gridCo2Fallback: 0.10, // t CO2 per MWh if the day's grid value is missing
    priceFallback: 70,     // EUR per MWh if the day's price is missing
    minStay: 2,            // hours; FuelEU exempts shorter stays
  };
  const OPS_LABEL = { fitted: "Fitted, confirmed by the cruise line", likely: "Fitted, by cruise line policy", planned: "Retrofit planned",
    no: "Not fitted", unknown: "No public information", none: "No public information" };
  const gtFromLength = L => Math.round(0.00251 * Math.pow(L, 3.1));   // fit on 20 cruise ships, median error about 12%

  /* ---------- scenarios ---------- */
  const FUTURE_TERMINALS = ["C", "D", "E", "G", "H"];               // Moll Adossat after the reorganisation
  const YEARS = {
    2028: { points: ["D", "E", "G", "H"], cap: 48, share: 40,
      note: "Four connection points: H (MSC, the first one), G (new Royal Caribbean terminal) and D, E. The new terminal C opens this year without a point yet." },
    2030: { points: ["C", "D", "E", "G", "H"], cap: 60, share: 100,
      note: "Five connection points, one per cruise terminal. FuelEU Maritime requires ships to use shore power at berth from 2030, so all ships are assumed equipped." },
  };
  // most likely settings: what the reset button restores
  const DEFAULTS = { year: 2028, points: YEARS[2028].points, layout: "fixed", cap: 48, share: 40, conn: 60, prio: "emis", fuelEur: 150, adderEur: 40 };
  const forYear = y => ({ ...DEFAULTS, year: y, points: [...YEARS[y].points], cap: YEARS[y].cap, share: YEARS[y].share });

  const KEY = "portbcn.scenario.v2";   // v2: share now applies only to ships without public information
  function loadSettings() {
    try { const s = JSON.parse(localStorage.getItem(KEY) || "null"); if (s && YEARS[s.year]) return { ...DEFAULTS, ...s }; } catch (e) { /* storage off */ }
    return { ...DEFAULTS, points: [...DEFAULTS.points] };
  }
  function saveSettings(S) { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { /* storage off */ } }
  function isDefault(S) { return JSON.stringify({ ...S, points: [...S.points].sort() }) === JSON.stringify({ ...DEFAULTS, points: [...DEFAULTS.points].sort() }); }

  /* ---------- helpers ---------- */
  const hash = n => { let x = Number(n) || 0; x = ((x >>> 16) ^ x) * 0x45d9f3b; x = ((x >>> 16) ^ x) * 0x45d9f3b; return ((x >>> 16) ^ x) >>> 0; };
  function localMidnight(d) {
    const guess = new Date(d + "T00:00:00Z");
    const off = (new Date(guess.toLocaleString("en-US", { timeZone: tz })) - new Date(guess.toLocaleString("en-US", { timeZone: "UTC" }))) / 36e5;
    return new Date(guess.getTime() - off * 36e5);
  }
  const dayLabel = d => new Date(d + "T12:00:00Z").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  const addDays = (d, n) => { const x = new Date(d + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

  // one row of the daily_inputs view into 24 hourly values with gaps filled
  function dayInputs(row) {
    const arr = obj => { const a = new Array(24).fill(null); if (obj) for (const [h, v] of Object.entries(obj)) if (+h >= 0 && +h < 24 && v != null) a[+h] = +v; return a; };
    const fill = a => { const k = a.filter(v => v != null); const avg = k.length ? k.reduce((x, y) => x + y, 0) / k.length : null; return a.map(v => v ?? avg); };
    const t = arr(row && row.temps), p = arr(row && row.prices);
    return { temps: fill(t).map(v => v ?? 20), prices: fill(p).map(v => v ?? A.priceFallback),
      tempsKnown: t.some(v => v != null), pricesKnown: p.some(v => v != null), gridCo2: row ? row.grid_co2 : null };
  }

  /* ---------- one day ---------- */
  // D = { day, start (Date), calls, ref (by imo), temps[24], prices[24], gridCo2 }
  function prepare(D, S) {
    const S0 = D.start.getTime();
    return D.calls.map((c, i) => {
      const a0 = (Date.parse(c.eta) - S0) / 36e5, b0 = (Date.parse(c.etd) - S0) / 36e5;
      const a = Math.max(0, a0), b = Math.min(24, b0);
      const r = (D.ref && D.ref[c.imo]) || {};
      const gtEst = !r.gt;
      const gt = r.gt || (c.length_m ? gtFromLength(c.length_m) : 50000);
      // equipped: researched status per ship (ships_ref), the scenario share only for ships without public information
      const st = r.ops_status || "none";
      let ready;
      if (S.share >= 100) ready = true;                                   // 2030: FuelEU makes shore power mandatory
      else if (st === "fitted" || st === "likely") ready = true;
      else if (st === "planned") ready = (r.ops_since || 9999) <= S.year;
      else if (st === "no") ready = false;
      else ready = (hash(c.imo || c.call_id || i) % 100) < S.share;
      const readySrc = OPS_LABEL[st] + (st === "unknown" || st === "none" ? ` (assumed ${S.share}%)` : "");
      const tAt = h => D.temps[Math.max(0, Math.min(23, Math.floor(h)))] ?? 20;
      const hrs = []; for (let h = Math.floor(a); h < Math.ceil(b); h++) hrs.push(tAt(h));
      const avgT = hrs.length ? hrs.reduce((x, y) => x + y, 0) / hrs.length : 20;
      const kwAt = t => gt * A.kwPerGt * (1 + A.tempSlope * Math.max(0, t - 20));
      const kw = kwAt(avgT);
      const term = (c.terminal || "?").toUpperCase();
      return { ...c, id: i, a, b, a0, b0, stay: b0 - a0, gt, gtEst, ready, readySrc, opsStatus: st, opsNote: r.ops_note || null, opsSource: r.ops_source || null,
        line: r.line || null, mrvBerth: r.mrv_co2_berth ?? null, mrvYear: r.mrv_year ?? null, avgT, kw, kwAt, tAt, term,
        moved: !FUTURE_TERMINALS.includes(term), arrivesToday: a0 >= 0 && a0 < 24,
        co2h: kw / 1000 * A.co2Fuel, noxh: kw / 1000 * A.noxFuel };
    });
  }

  function allocate(calls, S) {
    const cw = S.conn / 60, pts = new Set(S.points);
    const res = calls.map(c => ({ ...c, lane: null, s: null, e: null, reason: null }));
    res.forEach(c => { if (!c.ready) c.reason = "Not equipped"; else if (c.stay < A.minStay) c.reason = "Stay under 2 h"; });
    const order = res.filter(c => !c.reason);
    if (S.prio === "emis") order.sort((x, y) => (y.kw * (y.b - y.a - 2 * cw)) - (x.kw * (x.b - x.a - 2 * cw)));
    else if (S.prio === "worst") order.sort((x, y) => (x.kw * (x.b - x.a - 2 * cw)) - (y.kw * (y.b - y.a - 2 * cw)));
    else order.sort((x, y) => x.a0 - y.a0);
    if (S.layout === "fixed") order.sort((x, y) => x.moved - y.moved);          // own-terminal ships first
    const lanes = FUTURE_TERMINALS.filter(t => pts.has(t)).map(t => ({ term: t, use: [] }));
    const load = new Array(96).fill(0);
    for (const c of order) {
      const s = c.a0 + cw, e = c.b0 - cw;
      if (e - s <= 0) { c.reason = "Stay too short"; continue; }
      const vs = Math.max(0, s), ve = Math.min(24, e);
      if (ve <= vs) { c.reason = "Connected outside this day"; continue; }
      const free = l => l.use.every(u => e <= u.s || s >= u.e);
      const cand = (S.layout === "shared" || c.moved) ? lanes : lanes.filter(l => l.term === c.term);
      if (!cand.length) { c.reason = `No point at terminal ${c.term}`; continue; }
      const lane = cand.find(free);
      if (!lane) { c.reason = cand.length > 1 ? "All points busy" : "Point busy with another ship"; continue; }
      const si = Math.floor(vs * 4), ei = Math.ceil(ve * 4);
      let gridOK = true;
      for (let k = si; k < ei; k++) if (load[k] + c.kwAt(c.tAt(k / 4)) / 1000 > S.cap + 1e-9) { gridOK = false; break; }
      if (!gridOK) { c.reason = "Grid capacity reached"; continue; }
      lane.use.push({ s, e }); c.lane = lanes.indexOf(lane); c.laneTerm = lane.term; c.s = s; c.e = e;
      for (let k = si; k < ei; k++) load[k] += c.kwAt(c.tAt(k / 4)) / 1000;
    }
    return { res, load, lanes };
  }

  // energy and emissions for the part of each stay that falls on this day
  function metrics(res, load, D, S) {
    const gridCo2 = D.gridCo2 ?? A.gridCo2Fallback;
    const m = { calls: res.length, ready: 0, connected: 0, arrivals: 0, arrivalsConnected: 0, mwh: 0, mwhNeed: 0, berthH: 0, elecH: 0,
      costShore: 0, costFuel: 0, peak: Math.max(0, ...load), gridHit: false, reasons: {}, gridCo2 };
    res.forEach(c => {
      if (c.ready) m.ready++;
      if (c.lane !== null) m.connected++;
      if (c.arrivesToday) { m.arrivals++; if (c.lane !== null) m.arrivalsConnected++; }
      if (c.reason && c.lane === null) m.reasons[c.reason.replace(/^No point at terminal .+$/, "No point at its terminal")] = (m.reasons[c.reason.replace(/^No point at terminal .+$/, "No point at its terminal")] || 0) + 1;
      if (c.reason === "Grid capacity reached") m.gridHit = true;
      m.berthH += Math.max(0, c.b - c.a);
      for (let k = Math.floor(c.a * 4); k < Math.ceil(c.b * 4); k++) m.mwhNeed += c.kwAt(c.tAt(k / 4)) / 1000 * 0.25;
      if (c.lane !== null) {
        const vs = Math.max(0, c.s), ve = Math.min(24, c.e);
        for (let k = Math.floor(vs * 4); k < Math.ceil(ve * 4); k++) {
          const e = c.kwAt(c.tAt(k / 4)) / 1000 * 0.25;
          m.mwh += e; m.costShore += e * ((D.prices[Math.floor(k / 4)] ?? A.priceFallback) + S.adderEur); m.costFuel += e * S.fuelEur;
        }
        m.elecH += ve - vs;
      }
    });
    m.co2Base = m.mwhNeed * A.co2Fuel;                 // t, if every ship stayed on its engines
    m.co2Avoid = m.mwh * (A.co2Fuel - gridCo2);        // t, net of grid CO2
    m.noxBase = m.mwhNeed * A.noxFuel; m.noxAvoid = m.mwh * A.noxFuel;   // kg
    m.so2Base = m.mwhNeed * A.so2Fuel; m.so2Avoid = m.mwh * A.so2Fuel;   // kg
    m.pmBase = m.mwhNeed * A.pmFuel;   m.pmAvoid = m.mwh * A.pmFuel;     // kg
    m.fuelCostBase = m.mwhNeed * S.fuelEur;            // EUR, fuel bill if every ship stayed on fuel
    return m;
  }

  function simulateDay(D, S) {
    const calls = prepare(D, S);
    const { res, load, lanes } = allocate(calls, S);
    return { res, load, lanes, m: metrics(res, load, D, S) };
  }

  /* ---------- best and worst possible allocation for one day ----------
     Tries every set of equipped ships that could be connected (up to 15 candidates a day, otherwise a greedy rule).
     best:  the set that puts the most energy on shore power.
     worst: the set with the least energy among sets that leave no point idle while an equipped ship waits for it
            (nobody is turned away from a free point, but nobody plans who gets which point). */
  function optimizeDay(D, S, mode) {
    const calls = prepare(D, S);
    const cw = S.conn / 60, pts = new Set(S.points);
    const lanesT = FUTURE_TERMINALS.filter(t => pts.has(t));
    const res = calls.map(c => ({ ...c, lane: null, s: null, e: null, reason: null }));
    res.forEach(c => { if (!c.ready) c.reason = "Not equipped"; else if (c.stay < A.minStay) c.reason = "Stay under 2 h"; });
    const cand = [];
    for (const c of res) {
      if (c.reason) continue;
      const s = c.a0 + cw, e = c.b0 - cw;
      if (e - s <= 0) { c.reason = "Stay too short"; continue; }
      const vs = Math.max(0, s), ve = Math.min(24, e);
      if (ve <= vs) { c.reason = "Connected outside this day"; continue; }
      const allowed = [];
      lanesT.forEach((t, i) => { if (S.layout === "shared" || c.moved || t === c.term) allowed.push(i); });
      if (!allowed.length) { c.reason = `No point at terminal ${c.term}`; continue; }
      const si = Math.floor(vs * 4), ei = Math.ceil(ve * 4), slots = [];
      let w = 0;
      for (let k = si; k < ei; k++) { const mw = c.kwAt(c.tAt(k / 4)) / 1000; slots.push(mw); w += mw * 0.25; }
      cand.push({ c, s, e, si, slots, w, allowed, peak: Math.max(...slots) });
    }
    cand.sort((x, y) => x.s - y.s);
    const n = cand.length;
    // can this set of ships all be connected? returns lane per ship or null.
    // Ships tied to their own terminal go first; ships that may use any point are then tried on every free point.
    const L = lanesT.length;
    function assign(mask) {
      const occ = Array.from({ length: L }, () => []), lanes = new Array(n).fill(-1);
      const free = (l, x) => occ[l].every(u => x.e <= u[0] + 1e-9 || x.s >= u[1] - 1e-9);
      let peakSum = 0;
      const flex = [];
      for (let i = 0; i < n; i++) {
        if (!(mask >> i & 1)) continue;
        const x = cand[i]; peakSum += x.peak;
        if (x.allowed.length === 1) { const l = x.allowed[0]; if (!free(l, x)) return null; occ[l].push([x.s, x.e]); lanes[i] = l; }
        else flex.push(i);
      }
      function place(k) {
        if (k === flex.length) return true;
        const i = flex[k], x = cand[i];
        for (const l of x.allowed) if (free(l, x)) { occ[l].push([x.s, x.e]); lanes[i] = l; if (place(k + 1)) return true; occ[l].pop(); lanes[i] = -1; }
        return false;
      }
      if (!place(0)) return null;
      if (peakSum > S.cap + 1e-9) {
        const load = new Float64Array(96);
        for (let i = 0; i < n; i++) if (mask >> i & 1) { const x = cand[i]; for (let k = 0; k < x.slots.length; k++) if ((load[x.si + k] += x.slots[k]) > S.cap + 1e-9) return null; }
      }
      return lanes;
    }
    let pick = 0, exact = n <= 15;
    if (n && exact) {
      const N = 1 << n, feas = new Uint8Array(N), wt = new Float64Array(N);
      for (let m = 1; m < N; m++) { const low = m & -m; wt[m] = wt[m ^ low] + cand[31 - Math.clz32(low)].w; }
      feas[0] = 1;
      for (let m = 1; m < N; m++) {
        // a set can only work if all its subsets with one ship fewer work
        let ok = 1;
        for (let r = m; r && ok; r &= r - 1) if (!feas[m ^ (r & -r)]) ok = 0;
        feas[m] = ok && assign(m) ? 1 : 0;
      }
      let bestW = mode === "best" ? -1 : Infinity;
      for (let m = 0; m < N; m++) {
        if (!feas[m]) continue;
        if (mode === "best") { if (wt[m] > bestW + 1e-9) { bestW = wt[m]; pick = m; } continue; }
        let maximal = true;
        for (let j = 0; j < n && maximal; j++) if (!(m >> j & 1) && feas[m | 1 << j]) maximal = false;
        if (maximal && wt[m] < bestW - 1e-9) { bestW = wt[m]; pick = m; }
      }
    }
    if (n && !exact) {
      const g = allocate(calls, { ...S, prio: mode === "best" ? "emis" : "worst" });
      return { res: g.res, load: g.load, lanes: g.lanes, m: metrics(g.res, g.load, D, S), exact: false, n };
    }
    const lanesOut = assign(pick) || [];
    const load = new Array(96).fill(0);
    cand.forEach((x, i) => {
      if (pick >> i & 1) {
        const c = x.c; c.lane = lanesOut[i]; c.laneTerm = lanesT[lanesOut[i]]; c.s = x.s; c.e = x.e;
        x.slots.forEach((v, k) => { load[x.si + k] += v; });
      } else x.c.reason = "Point given to another ship";
    });
    return { res, load, lanes: lanesT.map(t => ({ term: t })), m: metrics(res, load, D, S), exact: true, n };
  }

  window.PBModel = { optimizeDay, A, OPS_LABEL, YEARS, DEFAULTS, FUTURE_TERMINALS, forYear, loadSettings, saveSettings, isDefault,
    gtFromLength, hash, localMidnight, dayLabel, addDays, dayInputs, prepare, allocate, metrics, simulateDay, tz };
})();
