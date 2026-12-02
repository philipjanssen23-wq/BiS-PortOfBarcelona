// ref-sync: reference data for the shore power model, loaded incrementally (only what is missing).
//   weather : hourly temperature at the port, Open-Meteo archive (free, no key)
//   grid    : daily CO2 intensity of the Spanish peninsular grid, Red Electrica REData
//   prices  : hourly electricity prices (spot and PVPC), Red Electrica REData
//   ships   : Port of Barcelona ship register (GT, year built) when the portal is online
// Body: {"parts":"weather,grid,prices,ships"} (default: all). Runs daily via pg_cron.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } });
const START = "2024-01-01";
const LAT = 41.355, LON = 2.165;            // Moll Adossat (approx.)
const REE = "https://apidatos.ree.es/en/datos";
const GEO = "geo_trunc=electric_system&geo_limit=peninsular&geo_ids=8741";
const SHIPS_CSV = "https://opendata.portdebarcelona.cat/dataset/aad90c30-918b-4ae3-96a9-ed2ff176a25c/resource/54ee93b2-48a5-45db-a433-68deab63e72a/download/vaixells.csv";
const UA = { "User-Agent": "Mozilla/5.0 (BiS student project; Port of Barcelona shore power)", Accept: "application/json,text/csv,*/*" };

let T0 = Date.now();
const timeLeft = () => 120_000 - (Date.now() - T0);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (s: string, n: number) => { const d = new Date(s + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return iso(d); };

async function getJson(url: string, ms = 30_000) {
  const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(Math.min(ms, Math.max(5_000, timeLeft()))) });
  if (!r.ok) throw new Error(`HTTP ${r.status} ${url.slice(0, 80)}`);
  return r.json();
}
async function lastDate(table: string, col: string): Promise<string | null> {
  const { data } = await db.from(table).select(col).order(col, { ascending: false }).limit(1);
  return data && data.length ? String((data[0] as Record<string, unknown>)[col]).slice(0, 10) : null;
}
async function upsert(table: string, rows: unknown[]) {
  for (let i = 0; i < rows.length; i += 2000) {
    const { error } = await db.from(table).upsert(rows.slice(i, i + 2000));
    if (error) throw new Error(`${table}: ${error.message}`);
  }
}

// ---------- weather ----------
async function weather() {
  const from = (await lastDate("weather_hourly", "ts")) ?? START;
  const to = addDays(iso(new Date()), -6);         // archive lags about 5 days
  if (from >= to) return 0;
  const j = await getJson(`https://archive-api.open-meteo.com/v1/archive?latitude=${LAT}&longitude=${LON}&start_date=${from}&end_date=${to}&hourly=temperature_2m&timezone=UTC`, 60_000);
  const rows = (j.hourly.time as string[]).map((t, i) => ({ ts: t + ":00Z", temp_c: j.hourly.temperature_2m[i] }))
    .filter((r) => r.temp_c != null);
  await upsert("weather_hourly", rows);
  return rows.length;
}

// ---------- grid CO2 intensity (daily) ----------
function series(j: any, pick: (it: any) => boolean): Map<string, number> {
  const out = new Map<string, number>();
  for (const it of j.included ?? []) {
    if (!pick(it)) continue;
    for (const v of it.attributes.values ?? []) {
      const d = String(v.datetime).slice(0, 10);
      out.set(d, (out.get(d) ?? 0) + Number(v.value));
    }
  }
  return out;
}
async function grid() {
  let from = addDays((await lastDate("grid_daily", "day")) ?? addDays(START, -1), 1);
  const yesterday = addDays(iso(new Date()), -1);
  let n = 0;
  while (from <= yesterday && timeLeft() > 25_000) {
    const end = [addDays(from, 180), yesterday].sort()[0];
    const q = `start_date=${from}T00:00&end_date=${end}T23:59&time_trunc=day&${GEO}`;
    let gen: any, em: any;
    try {
      [gen, em] = await Promise.all([
        getJson(`${REE}/generacion/estructura-generacion?${q}`),
        getJson(`${REE}/generacion/no-renovables-detalle-emisiones-CO2?${q}`),
      ]);
    } catch (e) {
      // Red Electrica publishes the daily mix a few days late and answers HTTP 502 "no data" until then.
      // Not an error: the app uses the average of the last 14 published days for these days (view daily_inputs).
      if (String(e).includes("HTTP 502") && from >= addDays(yesterday, -14)) return `${n} (Red Electrica has not published ${from} yet)`;
      throw e;
    }
    const g = series(gen, (it) => /generaci[oó]n total|total generation/i.test(it.type ?? it.attributes?.title ?? ""));
    const gAll = g.size ? g : series(gen, (it) => !it.attributes?.composite);
    const e = series(em, (it) => /total tco2/i.test(it.type ?? ""));
    const rows = [...gAll.entries()].map(([day, mwh]) => {
      const co2 = e.get(day) ?? null;
      return { day, generation_mwh: mwh, co2_t: co2, intensity_t_mwh: co2 != null && mwh > 0 ? co2 / mwh : null };
    });
    await upsert("grid_daily", rows);
    n += rows.length;
    from = addDays(end, 1);
  }
  return n;
}

// ---------- prices (hourly), one month per request ----------
async function prices() {
  let from = (await lastDate("price_hourly", "ts")) ?? START;
  const today = iso(new Date());
  let n = 0;
  while (from <= today && timeLeft() > 20_000) {
    const d = new Date(from + "T00:00:00Z");
    const monthEnd = iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)));
    const end = [monthEnd, today].sort()[0];
    const j = await getJson(`${REE}/mercados/precios-mercados-tiempo-real?start_date=${from}T00:00&end_date=${end}T23:59&time_trunc=hour`);
    const byTs = new Map<string, { ts: string; spot_eur_mwh: number | null; pvpc_eur_mwh: number | null }>();
    for (const it of j.included ?? []) {
      const name = String(it.type ?? it.attributes?.title ?? "").toLowerCase();
      const key = name.includes("pvpc") ? "pvpc_eur_mwh" : name.includes("spot") ? "spot_eur_mwh" : null;
      if (!key) continue;
      for (const v of it.attributes.values ?? []) {
        const ts = new Date(v.datetime).toISOString();
        const row = byTs.get(ts) ?? { ts, spot_eur_mwh: null, pvpc_eur_mwh: null };
        (row as any)[key] = Number(v.value);
        byTs.set(ts, row);
      }
    }
    await upsert("price_hourly", [...byTs.values()]);
    n += byTs.size;
    from = addDays(end, 1);
  }
  return n;
}

// ---------- ship register ----------
function parseCsv(text: string): Record<string, string>[] {
  const first = text.split(/\r?\n/, 1)[0];
  const sep = (first.match(/;/g) ?? []).length > (first.match(/,/g) ?? []).length ? ";" : ",";
  const rows: string[][] = []; let row: string[] = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === sep) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cell); cell = ""; if (row.some((x) => x !== "")) rows.push(row); row = []; }
    else cell += c;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  const head = rows.shift()?.map((h) => h.trim().toUpperCase()) ?? [];
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? "").trim()])));
}
async function ships() {
  const r = await fetch(SHIPS_CSV, { headers: UA, signal: AbortSignal.timeout(Math.min(60_000, timeLeft())) });
  if (!r.ok) throw new Error(`ship register HTTP ${r.status} (portal down?)`);
  const buf = new Uint8Array(await r.arrayBuffer());
  let txt: string;
  try { txt = new TextDecoder("utf-8", { fatal: true }).decode(buf); } catch { txt = new TextDecoder("iso-8859-1").decode(buf); }
  const rows = parseCsv(txt.replace(/^\uFEFF/, ""));
  if (!rows.length) return 0;
  const cols = Object.keys(rows[0]);
  const find = (...re: RegExp[]) => cols.find((c) => re.some((x) => x.test(c)));
  const cImo = find(/^IMO$/, /CODIMO/, /LLOYDS/), cName = find(/NOM/), cGt = find(/^GT$/, /ARQUEIG.*BRUT/, /GROSS/, /^GT_/);
  const cBuilt = find(/ANY.*CONSTR/, /CONSTRUC/, /BUILT/, /ANYCONS/);
  if (!cImo) throw new Error(`ship register: no IMO column (${cols.join(",")})`);
  const out = rows.map((x) => ({
    imo: Number(String(x[cImo]).replace(/\D/g, "")) || null,
    ship: cName ? x[cName] : null,
    gt: cGt ? Math.round(Number(String(x[cGt]).replace(/\./g, "").replace(",", "."))) || null : null,
    built: cBuilt ? Number(String(x[cBuilt]).slice(0, 4)) || null : null,
    source: "Port of Barcelona ship register",
  })).filter((x) => x.imo);
  // never overwrite what the team entered by hand (ops_ready, source of a confirmed entry)
  const { data: manual } = await db.from("ships_ref").select("imo").neq("source", "Port of Barcelona ship register");
  const keep = new Set((manual ?? []).map((m) => Number(m.imo)));
  await upsert("ships_ref", [...new Map(out.filter((x) => !keep.has(x.imo!)).map((x) => [x.imo, x])).values()]);
  return out.length + ` rows; columns: ${cols.slice(0, 30).join(",")}`;
}

async function run(parts: string[]) {
  T0 = Date.now();
  const { data: runRow } = await db.from("sync_runs").insert({ job: "ref" }).select("id").single();
  const log: string[] = []; let ok = true;
  const jobs: Record<string, () => Promise<unknown>> = { weather, grid, prices, ships };
  for (const p of parts) {
    if (!jobs[p]) continue;
    if (timeLeft() < 15_000) { log.push(`${p}: skipped (out of time)`); continue; }
    try { log.push(`${p}: ${await jobs[p]()}`); } catch (e) { ok = false; log.push(`${p}: FAILED ${e instanceof Error ? e.message : e}`); }
  }
  await db.from("sync_runs").update({ finished_at: new Date().toISOString(), ok, message: log.join(" | ") }).eq("id", runRow!.id);
  return { ok, log };
}

Deno.serve(async (req) => {
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* none */ }
  const parts = String(body.parts ?? "weather,grid,prices,ships").split(",").map((s) => s.trim());
  if (new URL(req.url).searchParams.get("wait") === "1") return Response.json(await run(parts));
  EdgeRuntime.waitUntil(run(parts));
  return Response.json({ started: true, parts }, { status: 202 });
});
