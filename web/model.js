/* Shared shore power model, used by the simulator (one day) and the year summary (many days).
   Settings live in one object S and are remembered in the browser, so both pages use the same scenario. */
(function () {
  const tz = "Europe/Madrid";

  /* ---------- fixed assumptions (sources and status: docs/BiS Group 4 - Data overview.xlsx, sheet Assumptions) ---------- */
  // Emission factors per MWh made on board at berth, by the fuel the ship burns there.
  // MGO: auxiliary engines on marine gasoil with 0.1% sulphur (EU Sulphur Directive at berth).
  // LNG: dual-fuel four-stroke engines in gas mode at low load; CO2e includes methane slip
  //      (about 5 g CH4 per kWh at low load, GWP 28), NOx at IMO Tier III level.
  const FUEL = {
    MGO: { label: "marine gasoil", t: 0.215, co2: 0.69, co2Only: 0.69, nox: 10, so2: 0.43, pm: 0.2, cost: 1.0 },
    LNG: { label: "LNG", t: 0.16, co2: 0.58, co2Only: 0.44, nox: 2, so2: 0.01, pm: 0.02, cost: 0.7 },
  };
  const A = {
    kwPerGt: 0.045,        // hotel load at berth, kW per GT at 20 °C
    tempSlope: 0.025,      // +2.5% demand per °C above 20 °C (air conditioning)
    fuel: FUEL,
    co2Fuel: FUEL.MGO.co2, // t CO2 per MWh on marine gasoil (0.215 t per MWh x 3.206 t CO2 per t); kept for labels
    noxFuel: FUEL.MGO.nox, // kg NOx per MWh on marine gasoil (auxiliary engines, Tier II)
    so2Fuel: FUEL.MGO.so2, // kg SO2 per MWh (gasoil with 0.1% sulphur: 2 x 0.001 x 0.215 t per MWh)
    pmFuel: FUEL.MGO.pm,   // kg particulate matter per MWh (assumption, to verify)
    etsEur: 80,            // EUR per t CO2e, EU ETS; emissions at berth in EU ports are fully covered from 2026
    plugMw: 16,            // most one connection point can supply (Terminal H is designed for 16 MVA)
    gridCo2Fallback: 0.10, // t CO2 per MWh if the day's grid value is missing
    priceFallback: 70,     // EUR per MWh if the day's price is missing
    minStay: 2,            // hours; FuelEU and AFIR exempt shorter stays
  };
  const PUBLIC_TERMINALS = ["C", "D", "E"];   // open to every cruise line; G (Royal Caribbean) and H (MSC) are private terminals
  const OPS_LABEL = { fitted: "Fitted, confirmed by the cruise line", likely: "Fitted, by cruise line policy", planned: "Retrofit planned",
    no: "Not fitted", unknown: "No public information", none: "No public information" };
  const gtFromLength = L => Math.round(0.00251 * Math.pow(L, 3.1));   // fit on 20 cruise ships, median error about 12%
  const norm = s => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");

  // Cruise ships that run on LNG (cruise line statements and fleet lists, December 2026). All others: marine gasoil.
  const LNG_SHIPS = new Set(["AIDANOVA", "AIDACOSMA", "COSTA SMERALDA", "COSTA TOSCANA", "IONA", "ARVIA", "SUN PRINCESS", "STAR PRINCESS",
    "MARDI GRAS", "CARNIVAL CELEBRATION", "CARNIVAL JUBILEE", "MSC EURIBIA", "MSC WORLD EUROPA", "MSC WORLD AMERICA", "MSC WORLD ASIA",
    "ICON OF THE SEAS", "STAR OF THE SEAS", "UTOPIA OF THE SEAS", "LEGEND OF THE SEAS", "SILVER NOVA", "SILVER RAY",
    "DISNEY WISH", "DISNEY TREASURE", "DISNEY DESTINY", "MEIN SCHIFF RELAX", "MEIN SCHIFF FLOW", "EXPLORA III"].map(norm));
  const fuelOf = ship => LNG_SHIPS.has(norm(ship)) ? "LNG" : "MGO";

  // Plug status for ships missing from ships_ref or marked unknown there (same sources as research/ops_status.py).
  const OPS_EXTRA = Object.fromEntries([
    ...["MSC BELLISSIMA", "MSC SEASHORE", "MSC SEASCAPE", "MSC WORLD AMERICA", "MSC WORLD ASIA"].map(n => [n, ["fitted", "MSC Cruises", "MSC: every ship built since 2017 has shore power"]]),
    ["WONDER OF THE SEAS", ["fitted", "Royal Caribbean", "Shore power listed in the ship's environmental fact sheet"]],
    ["ICON OF THE SEAS", ["fitted", "Royal Caribbean", "Connected to shore power in Miami, 2024"]],
    ...["UTOPIA OF THE SEAS", "STAR OF THE SEAS", "CELEBRITY BEYOND"].map(n => [n, ["likely", "Royal Caribbean Group", "Royal Caribbean Group: every ship delivered since 2020 has shore power"]]),
  ].map(([n, v]) => [norm(n), v]));
  const opsOf = (ship, r) => { const st = (r && r.ops_status) || "none", ex = OPS_EXTRA[norm(ship)]; return (st === "none" || st === "unknown") && ex ? ex[0] : st; };

  /* ---------- scenarios ---------- */
  const FUTURE_TERMINALS = ["C", "D", "E", "G", "H"];               // Moll Adossat after the reorganisation
  // Which terminal a ship uses from 2028, by cruise line (2025 data: H is used by MSC, D and E by Carnival group lines):
  //   MSC and Explora: H (MSC terminal). Royal Caribbean, Celebrity, Silversea: G (Royal Caribbean terminal).
  //   Carnival group (Costa, AIDA, P&O, Princess, Cunard, Holland America, Seabourn, Carnival): D or E.
  //   All other lines: their 2025 terminal if it is C, D or E, otherwise the new public terminal C.
  function lineGroup(ship, line) {
    const l = String(line || ""), n = String(ship || "").toUpperCase();
    if (/MSC|Explora/i.test(l) || /^MSC |^EXPLORA/.test(n)) return "MSC";
    if (/Royal Caribbean|Celebrity|Silversea/i.test(l) || /OF THE SEAS$|^CELEBRITY |^SILVER /.test(n)) return "RCG";
    if (/Costa|AIDA|Princess|Cunard|Holland|Seabourn|Carnival|P&O/i.test(l)
      || /^COSTA |^AIDA|PRINCESS$|^QUEEN (MARY|VICTORIA|ELIZABETH|ANNE)|^SEABOURN|^CARNIVAL |^MARDI GRAS|^(ARVIA|IONA|AZURA|ARCADIA|AURORA|BRITANNIA|VENTURA)$|^(OOSTERDAM|ZUIDERDAM|VOLENDAM|NIEUW STATENDAM|ROTTERDAM|EURODAM|NIEUW AMSTERDAM|KONINGSDAM)$/.test(n)) return "Carnival";
    return "other";
  }
  const GROUP_LABEL = { MSC: "MSC terminal", RCG: "Royal Caribbean terminal", Carnival: "Carnival terminals", other: "public terminal" };
  function homeTerminals(group, hist) {
    if (group === "MSC") return ["H"];
    if (group === "RCG") return ["G"];
    if (group === "Carnival") return hist === "D" || hist === "E" ? [hist] : ["D", "E"];
    return ["C", "D", "E"].includes(hist) ? [hist] : ["C"];
  }
  const YEARS = {
    2028: { points: ["G", "H"], cap: 48, share: 65, plugIn: 85,
      note: "The two connection points with a signed contract: H (MSC, in service 2027) and G (Royal Caribbean). Ships without public information: 65% assumed fitted (CLIA: 61% of member ships today, 86% by 2028). Grid: 48 MW of the port's 78 MW assumed for the cruise terminals. 85% of calls by equipped ships plug in." },
    2030: { points: ["C", "D", "E", "G", "H"], cap: 48, share: 100, plugIn: 95,
      note: "Five connection points, one per cruise terminal. FuelEU Maritime requires ships to use shore power at berth from 2030, so all ships are assumed equipped. Grid: 48 MW of the port's 78 MW assumed for the cruise terminals. 95% of calls by equipped ships plug in: skipping shore power then costs €1.50 per kWh (FuelEU), only exemptions remain." },
  };
  // most likely settings: what the reset button restores
  // plugIn: share of calls by equipped ships that actually connect (crew, faults, short notice; EU AFIR target is 90% of calls)
  // most likely with the tool in place: the port coordinates berths (own terminal plus the public ones) and books plug slots (40 min to connect)
  // conn / disc: minutes to connect and to disconnect. Port of Barcelona Shorepower Dept. (reply of 2 Dec 2026): Grimaldi terminal
  // about 30 min to connect and 15 min to disconnect; BEST terminal about 90 and 60 min. We assume 30 min each way with booked slots.
  // green: option, plugs supplied with renewable power so grid CO2 counts as zero (the Port's renewable contract for its plugs ran to 31 Aug 2026).
  // Default off: CO2 avoided is net of the day's grid CO2 (Red Electrica).
  const DEFAULTS = { year: 2028, points: YEARS[2028].points, layout: "coord", cap: 48, share: 65, conn: 30, disc: 30, green: false, plugIn: 85, prio: "emis", fuelEur: 150, adderEur: 40 };
  const forYear = y => ({ ...DEFAULTS, year: y, points: [...YEARS[y].points], cap: YEARS[y].cap, share: YEARS[y].share, plugIn: YEARS[y].plugIn });

  const KEY = "portbcn.scenario.v10";  // v10: 30 min to connect and 30 to disconnect, grid mix by default (renewable power as an option)
  function loadSettings() {
    try { const s = JSON.parse(localStorage.getItem(KEY) || "null"); if (s && YEARS[s.year]) return { ...DEFAULTS, ...s }; } catch (e) { /* storage off */ }
    return { ...DEFAULTS, points: [...DEFAULTS.points] };
  }
  function saveSettings(S) { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { /* storage off */ } }
  function isDefault(S) { const D = forYear(S.year); return JSON.stringify({ ...S, points: [...S.points].sort() }) === JSON.stringify({ ...D, points: [...D.points].sort() }); }

  /* ---------- helpers ---------- */
  const strHash = t => { let h = 2166136261; for (let k = 0; k < t.length; k++) { h ^= t.charCodeAt(k); h = Math.imul(h, 16777619); } return h >>> 0; };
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
      // equipped: researched status per ship (ships_ref, then OPS_EXTRA), the scenario share only for ships without public information
      const extra = OPS_EXTRA[norm(c.ship)];
      const st = opsOf(c.ship, r);
      const note = extra && st === extra[0] && !r.ops_note ? extra[2] : r.ops_note || null, line = r.line || (extra ? extra[1] : null);
      let ready;
      if (S.share >= 100) ready = true;                                   // 2030: FuelEU makes shore power mandatory
      else if (st === "fitted" || st === "likely") ready = true;
      else if (st === "planned") ready = (r.ops_since || 9999) <= S.year;
      else if (st === "no") ready = false;
      else ready = (hash(c.imo || c.call_id || i) % 100) < S.share;
      const plugs = (hash(strHash(String(c.call_id ?? c.ship + c.eta)) ^ 0x5bd1e995) % 100) < (S.plugIn ?? 100);   // same call, same answer on every day and every page
      const readySrc = OPS_LABEL[st] + (st === "unknown" || st === "none" ? ` (assumed ${S.share}%)` : "");
      const tAt = h => D.temps[Math.max(0, Math.min(23, Math.floor(h)))] ?? 20;
      const hrs = []; for (let h = Math.floor(a); h < Math.ceil(b); h++) hrs.push(tAt(h));
      const avgT = hrs.length ? hrs.reduce((x, y) => x + y, 0) / hrs.length : 20;
      const kwAt = t => gt * A.kwPerGt * (1 + A.tempSlope * Math.max(0, t - 20));
      const kw = kwAt(avgT), kwMax = kwAt(hrs.length ? Math.max(...hrs) : 20);
      const fuel = fuelOf(c.ship), f = FUEL[fuel];
      const term = (c.terminal || "?").toUpperCase();
      const group = lineGroup(c.ship, line), home = homeTerminals(group, term);
      return { ...c, id: i, a, b, a0, b0, stay: b0 - a0, gt, gtEst, ready, plugs, readySrc, opsStatus: st, opsNote: note, opsSource: r.ops_source || null,
        line, mrvBerth: r.mrv_co2_berth ?? null, mrvYear: r.mrv_year ?? null, avgT, kw, kwMax, kwAt, tAt, term, fuel, f,
        group, home, moved: !home.includes(term), arrivesToday: a0 >= 0 && a0 < 24, carried: a0 < 0,
        co2h: kw / 1000 * f.co2, noxh: kw / 1000 * f.nox };
    });
  }

  // reasons a ship cannot be connected at all, whatever the allocation
  function blocked(c) {
    if (!c.ready) return "Not equipped";
    if (!c.plugs) return "Equipped, did not plug in";
    if (c.stay < A.minStay) return "Stay under 2 h";
    if (c.kwMax / 1000 > A.plugMw + 1e-9) return `Needs more than ${A.plugMw} MW`;
    return null;
  }

  // which terminals' points a ship may use: own terminal (fixed), own terminal plus the public ones (coord), any (shared)
  const canUse = (c, t, layout) => layout === "shared" || c.home.includes(t) || (layout === "coord" && PUBLIC_TERMINALS.includes(t));

  // an equipped ship with no plug it may use is reported as "no point at terminal", not as "did not plug in"
  function noPlugFirst(res, terms, S) {
    res.forEach(c => { if (c.reason === "Equipped, did not plug in" && !terms.some(t => canUse(c, t, S.layout))) c.reason = `No point at terminal ${c.home.join(" or ")}`; });
  }
  // forced: Map call_id -> true/false, the decision taken on the day the connection started (ships staying overnight keep it)
  function allocate(calls, S, forced) {
    const cw = S.conn / 60, cwOff = (S.disc ?? S.conn) / 60, pts = new Set(S.points);
    const res = calls.map(c => ({ ...c, lane: null, s: null, e: null, reason: null }));
    res.forEach(c => { c.reason = blocked(c); });
    noPlugFirst(res, FUTURE_TERMINALS.filter(t => pts.has(t)), S);
    const cw0 = S.conn / 60;
    if (forced) res.forEach(c => { if (!c.reason && c.a0 + cw0 < 0 && forced.get(c.call_id ?? c.id) === false) c.reason = "Not connected on arrival day"; });
    const order = res.filter(c => !c.reason);
    if (S.prio === "emis") order.sort((x, y) => (y.kw * (y.b - y.a - cw - cwOff)) - (x.kw * (x.b - x.a - cw - cwOff)));
    else if (S.prio === "worst") order.sort((x, y) => (x.kw * (x.b - x.a - cw - cwOff)) - (y.kw * (y.b - y.a - cw - cwOff)));
    else order.sort((x, y) => x.a0 - y.a0);
    if (S.layout === "fixed") order.sort((x, y) => x.moved - y.moved);          // own-terminal ships first
    order.sort((x, y) => y.carried - x.carried);                               // ships already at berth since yesterday keep their point
    const lanes = FUTURE_TERMINALS.filter(t => pts.has(t)).map(t => ({ term: t, use: [] }));
    const load = new Array(96).fill(0);
    for (const c of order) {
      const s = c.a0 + cw, e = c.b0 - cwOff;
      if (e - s <= 0) { c.reason = "Stay too short"; continue; }
      const vs = Math.max(0, s), ve = Math.min(24, e);
      if (ve <= vs) { c.reason = "Connected outside this day"; continue; }
      const free = l => l.use.every(u => e <= u.s || s >= u.e);
      const cand = lanes.filter(l => canUse(c, l.term, S.layout)).sort((x, y) => c.home.includes(y.term) - c.home.includes(x.term));   // own terminal first
      if (!cand.length) { c.reason = `No point at terminal ${c.home.join(" or ")}`; continue; }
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
    const gridReal = D.gridCo2 ?? A.gridCo2Fallback;
    const gridCo2 = S.green ? 0 : gridReal;                                // renewable power: no CO2 counted for the electricity
    const m = { calls: res.length, ready: 0, connected: 0, arrivals: 0, arrivalsConnected: 0, eligibleAtBerth: 0, eligibleIds: [], connIds: [],
      mwh: 0, mwhNeed: 0, berthH: 0, elecH: 0, fuelT: 0, co2Base: 0, co2Avoid: 0, noxBase: 0, noxAvoid: 0, so2Base: 0, so2Avoid: 0, pmBase: 0, pmAvoid: 0,
      costShore: 0, costFuel: 0, costEts: 0, fuelCostBase: 0, lngCalls: 0, peak: Math.max(0, ...load), gridHit: false, reasons: {}, gridCo2: gridReal, gridCo2Used: gridCo2 };
    res.forEach(c => {
      const f = c.f, id = c.call_id ?? c.id;
      if (c.ready) m.ready++;
      if (c.fuel === "LNG") m.lngCalls++;
      if (c.stay >= A.minStay) m.eligibleAtBerth++;
      if (c.lane !== null) { m.connected++; m.connIds.push(id); }
      if (c.arrivesToday) {
        m.arrivals++; if (c.lane !== null) m.arrivalsConnected++;
        if (c.stay >= A.minStay) m.eligibleIds.push(id);                 // EU definition: calls of 2 h or more
      }
      if (c.reason && c.lane === null) { const r = c.reason.replace(/^No point at terminal .+$/, "No point at its terminal"); m.reasons[r] = (m.reasons[r] || 0) + 1; }
      if (c.reason === "Grid capacity reached") m.gridHit = true;
      m.berthH += Math.max(0, c.b - c.a);
      let need = 0;
      for (let k = Math.floor(c.a * 4); k < Math.ceil(c.b * 4); k++) need += c.kwAt(c.tAt(k / 4)) / 1000 * 0.25;
      m.mwhNeed += need; m.co2Base += need * f.co2; m.noxBase += need * f.nox; m.so2Base += need * f.so2; m.pmBase += need * f.pm;
      m.fuelCostBase += need * S.fuelEur * f.cost;
      if (c.lane !== null) {
        const vs = Math.max(0, c.s), ve = Math.min(24, c.e);
        let e = 0;
        for (let k = Math.floor(vs * 4); k < Math.ceil(ve * 4); k++) {
          const ek = c.kwAt(c.tAt(k / 4)) / 1000 * 0.25;
          e += ek; m.costShore += ek * ((D.prices[Math.floor(k / 4)] ?? A.priceFallback) + S.adderEur);
        }
        m.mwh += e; m.fuelT += e * f.t;
        m.costFuel += e * S.fuelEur * f.cost; m.costEts += e * f.co2 * A.etsEur;
        m.co2Avoid += e * (f.co2 - gridCo2);                              // t CO2e, net of grid CO2 (zero with renewable power)
        m.noxAvoid += e * f.nox; m.so2Avoid += e * f.so2; m.pmAvoid += e * f.pm;   // kg
        m.elecH += ve - vs;
      }
    });
    m.saving = m.costFuel + m.costEts - m.costShore;                       // EUR, for ship operators
    return m;
  }

  function simulateDay(D, S, forced) {
    const calls = prepare(D, S);
    const { res, load, lanes } = allocate(calls, S, forced);
    return { res, load, lanes, m: metrics(res, load, D, S) };
  }

  /* ---------- best and worst possible allocation for one day ----------
     Tries every set of equipped ships that could be connected (up to 15 candidates a day, otherwise a greedy rule).
     best:  the set that puts the most energy on shore power.
     worst: the set with the least energy among sets that leave no point idle while an equipped ship waits for it
            (nobody is turned away from a free point, but nobody plans who gets which point). */
  function optimizeDay(D, S, mode, forced) {
    const calls = prepare(D, S);
    const cw = S.conn / 60, cwOff = (S.disc ?? S.conn) / 60, pts = new Set(S.points);
    const lanesT = FUTURE_TERMINALS.filter(t => pts.has(t));
    const res = calls.map(c => ({ ...c, lane: null, s: null, e: null, reason: null }));
    res.forEach(c => { c.reason = blocked(c); });
    noPlugFirst(res, lanesT, S);
    const cand = [];
    for (const c of res) {
      if (c.reason) continue;
      const s = c.a0 + cw, e = c.b0 - cwOff;
      const fz = s < 0 && forced ? forced.get(c.call_id ?? c.id) : undefined;   // connection started yesterday: keep yesterday's decision
      if (fz === false) { c.reason = "Not connected on arrival day"; continue; }
      if (e - s <= 0) { c.reason = "Stay too short"; continue; }
      const vs = Math.max(0, s), ve = Math.min(24, e);
      if (ve <= vs) { c.reason = "Connected outside this day"; continue; }
      const allowed = [];
      lanesT.forEach((t, i) => { if (canUse(c, t, S.layout)) allowed.push(i); });
      if (!allowed.length) { c.reason = `No point at terminal ${c.home.join(" or ")}`; continue; }
      const si = Math.floor(vs * 4), ei = Math.ceil(ve * 4), slots = [];
      let w = 0;
      for (let k = si; k < ei; k++) { const mw = c.kwAt(c.tAt(k / 4)) / 1000; slots.push(mw); w += mw * 0.25; }
      cand.push({ c, s, e, si, slots, w, allowed, peak: Math.max(...slots), must: fz === true });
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
    let mustMask = 0; cand.forEach((x, i) => { if (x.must) mustMask |= 1 << i; });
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
      if (mustMask && !feas[mustMask]) mustMask = 0;        // cannot keep all overnight ships (rare): decide freely
      let bestW = mode === "best" ? -1 : Infinity;
      for (let m = 0; m < N; m++) {
        if (!feas[m] || (m & mustMask) !== mustMask) continue;
        if (mode === "best") { if (wt[m] > bestW + 1e-9) { bestW = wt[m]; pick = m; } continue; }
        let maximal = true;
        for (let j = 0; j < n && maximal; j++) if (!(m >> j & 1) && feas[m | 1 << j]) maximal = false;   // supersets keep mustMask
        if (maximal && wt[m] < bestW - 1e-9) { bestW = wt[m]; pick = m; }
      }
    }
    if (n && !exact) {
      const g = allocate(calls, { ...S, prio: mode === "best" ? "emis" : "worst" }, forced);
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

  /* ---------- a year: per-call share on shore power (EU definition) ----------
     A call counts once, in the month it arrives, if it stays 2 h or more; it counts as connected if it was
     on shore power on any day of its stay (a ship arriving late in the evening may only plug in after midnight). */
  function callTracker() {
    const elig = new Map(), conn = new Set();
    return {
      add(m, month) { m.eligibleIds.forEach(id => elig.set(id, month)); m.connIds.forEach(id => conn.add(id)); },
      byMonth() {
        const out = Array.from({ length: 12 }, () => ({ elig: 0, eligConn: 0 }));
        for (const [id, mo] of elig) { out[mo].elig++; if (conn.has(id)) out[mo].eligConn++; }
        return out;
      },
    };
  }

  window.PBModel = { optimizeDay, canUse, PUBLIC_TERMINALS, lineGroup, homeTerminals, GROUP_LABEL, A, FUEL, OPS_LABEL, YEARS, DEFAULTS, FUTURE_TERMINALS, forYear, loadSettings, saveSettings, isDefault,
    gtFromLength, hash, localMidnight, dayLabel, addDays, dayInputs, prepare, allocate, metrics, simulateDay, callTracker, fuelOf, opsOf, tz };
})();
