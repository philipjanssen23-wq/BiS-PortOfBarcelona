// port-sync: downloads Port of Barcelona open data (CSV) into public.port_calls.
// Hourly (pg_cron): 7-day forecast (+ snapshot for delay tracking), ships in port, today's arrivals.
// Daily / on demand (?history=2024,2025,2026): yearly arrivals & departures.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } });

const D = "https://opendata.portdebarcelona.cat/dataset";
const CKAN = ["https://opendata.portdebarcelona.cat/api/3/action", "https://opendatapre.portdebarcelona.cat/api/3/action"];
const DIRECT: Record<string, string> = {
  forecast_7d: `${D}/21315800-f5c7-40b1-9154-716272108775/resource/d7a6cc76-0795-48a3-90ea-b5fa8e6ee599/download/arribadessetdies.csv`,
  in_port: `${D}/c6f3045b-8aee-476e-9ea3-7a46c453e04a/resource/7e75a37e-bafc-43fc-8b0a-02c0e051d8e5/download/portbcnvaixellsavui.csv`,
  today: `${D}/342fe09b-017b-4019-a743-ee773f09befd/resource/72f0fc9e-b4b4-4a61-a0fb-e7b65b601b4d/download/arribadesavui.csv`,
  arrivals_2024: `${D}/478fa90f-2998-4431-b163-6570209536ba/resource/1dfe46aa-b84e-4de2-b2b3-88b063d022e6/download/escales_arribades_2024.csv`,
  arrivals_2025: `${D}/478fa90f-2998-4431-b163-6570209536ba/resource/b8966d7a-d570-4256-bd1b-b5757ad3a0d6/download/escales_arribades_2025.csv`,
  arrivals_2026: `${D}/478fa90f-2998-4431-b163-6570209536ba/resource/b37a4782-1dab-4f63-a5d6-daa9be0c570b/download/escales_arribades_2026.csv`,
};
const SLUG: Record<string, string> = { arrivals: "escales-arribades", departures: "escales-sortides" };
const RENAME: Record<string, string> = {
  ESCALANUM: "call_id", NUMESCALA: "call_id", VAIXELLNOM: "ship", NOMVAIXELL: "ship",
  IMO: "imo", NUMLLOYDS: "imo", VAIXELLTIPUS: "ship_type", TIPUSVAIXELLLLOYDS: "ship_type",
  TERMINALCODI: "terminal", TERMINALNOM: "terminal_name", MOLLCODI: "berth",
  PORTORIGENCODI: "from_port", PORTDESTICODI: "to_port",
  ETAUTC: "eta_utc", ETDUTC: "etd_utc", ETA: "eta_local", ETD: "etd_local",
  VAICODIMO: "imo", CODALINEACIO: "berth", ESLORA_METRES: "length", ESLORA: "length",
  NAVIERA: "operator", CONSIGNATARI: "agent", USUNOMRAOSOCIAL: "agent",
  PORTORIGENNOM: "from_port_name", PORTDESTINOM: "to_port_name", ESCALAESTAT: "call_status",
};
// "Passatge" = passenger/cruise in the port data (ferries are "Transbordadors")
const CRUISE = /^PASSATGE|CRUCER|CRUISE|CREUER/i;
let T0 = Date.now();                  // reset at the start of every run
const BUDGET_MS = 115_000;            // stop starting new work before Supabase's 150 s limit
const timeLeft = () => BUDGET_MS - (Date.now() - T0);
const UA = { "User-Agent": "Mozilla/5.0 (BiS student project; Port of Barcelona shore power)", Accept: "text/csv,application/json,*/*" };

// ---------- helpers ----------
async function fetchText(url: string): Promise<string> {
  let last: unknown;
  for (let i = 0; i < 2 && timeLeft() > 10_000; i++) {
    try {
      const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(Math.min(30_000, timeLeft())) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const buf = new Uint8Array(await r.arrayBuffer());
      try { return new TextDecoder("utf-8", { fatal: true }).decode(buf).replace(/^\uFEFF/, ""); }
      catch { return new TextDecoder("iso-8859-1").decode(buf); }
    } catch (e) { last = e; }
  }
  throw last ?? new Error("no time left");
}

function parseCsv(text: string): Record<string, string>[] {
  const first = text.split(/\r?\n/, 1)[0];
  const sep = (first.match(/;/g) ?? []).length > (first.match(/,/g) ?? []).length ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === sep) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((x) => x !== "")) rows.push(row);
      row = [];
    } else cell += c;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  const head = rows.shift()?.map((h) => h.trim()) ?? [];
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? "").trim()])));
}

function parseDate(v: string | undefined, utc: boolean): string | null {
  if (!v) return null;
  let m = v.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
  let y, mo, d, h, mi, s;
  if (m) [, y, mo, d, h, mi, s] = m;
  else {
    m = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
    if (!m) return null;
    [, d, mo, y, h, mi, s] = m;
  }
  const iso = `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}T${String(h ?? 0).padStart(2, "0")}:${mi ?? "00"}:${s ?? "00"}`;
  // local times are Europe/Madrid; we store them as +01:00 (winter) / +02:00 (summer) approximately
  if (utc) return iso + "Z";
  const month = Number(mo);
  return iso + (month >= 4 && month <= 10 ? "+02:00" : "+01:00");
}

function toRow(dataset: string, raw: Record<string, string>) {
  const r: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) { const n = RENAME[k.toUpperCase()]; if (n && !(n in r)) r[n] = v; }
  const eta = parseDate(r.eta_utc, true) ?? parseDate(r.eta_local, false);
  const etd = parseDate(r.etd_utc, true) ?? parseDate(r.etd_local, false);
  const imo = Number(String(r.imo ?? "").replace(/\D/g, "")) || null;
  const id = r.call_id || `${r.ship ?? "?"}|${eta ?? "?"}|${r.terminal ?? ""}`;
  return {
    dataset, call_id: id, ship: r.ship || null, imo, ship_type: r.ship_type || null,
    is_cruise: CRUISE.test(r.ship_type ?? ""), terminal: r.terminal || null, terminal_name: r.terminal_name || null,
    berth: r.berth || null, from_port: r.from_port || null, to_port: r.to_port || null, eta, etd,
    hours_at_berth: eta && etd ? Math.round((Date.parse(etd) - Date.parse(eta)) / 36e3) / 100 : null,
    length_m: Number(String(r.length ?? "").replace(",", ".")) || null,
    operator: r.operator || null, agent: r.agent || null, from_port_name: r.from_port_name || null,
    to_port_name: r.to_port_name || null, call_status: r.call_status || null,
    raw, fetched_at: new Date().toISOString(),
  };
}

async function ckanResources(kind: string): Promise<Record<number, string>> {
  // 1) ask the portal API (main, then mirror); remember every link it gives us
  for (const base of CKAN) {
    try {
      const r = await fetch(`${base}/package_show?id=${SLUG[kind]}`, { headers: UA, signal: AbortSignal.timeout(20_000) });
      const j = await r.json();
      if (!j.success) continue;
      const out: Record<number, string> = {};
      for (const res of j.result.resources ?? []) {
        const y = String(res.name ?? res.url ?? "").match(/20\d\d/);
        if (y && /csv/i.test(`${res.format} ${res.url}`)) out[Number(y[0])] = res.url;
      }
      const rows = Object.entries(out).map(([y, url]) => ({ kind, year: Number(y), url, seen_at: new Date().toISOString() }));
      if (rows.length) await db.from("resource_links").upsert(rows);
      return out;
    } catch { /* try next */ }
  }
  // 2) API down: use the links remembered from an earlier successful call
  const { data } = await db.from("resource_links").select("year,url").eq("kind", kind);
  return Object.fromEntries((data ?? []).map((r) => [r.year, r.url]));
}

async function load(dataset: string, url: string, replace: boolean) {
  const rows = parseCsv(await fetchText(url)).map((r) => toRow(dataset, r));
  const uniq = [...new Map(rows.map((r) => [r.call_id, r])).values()];
  if (replace) await db.from("port_calls").delete().eq("dataset", dataset);
  for (let i = 0; i < uniq.length; i += 1000) {
    const { error } = await db.from("port_calls").upsert(uniq.slice(i, i + 1000));
    if (error) throw new Error(`${dataset}: ${error.message}`);
  }
  return uniq;
}

async function run(history: number[], kinds: string[], live: boolean) {
  T0 = Date.now();
  const { data: runRow } = await db.from("sync_runs").insert({ job: "port" }).select("id").single();
  const log: string[] = [];
  let total = 0, ok = true;
  const step = async (name: string, fn: () => Promise<number>) => {
    if (timeLeft() < 15_000) { ok = false; log.push(`${name}: skipped (portal too slow, out of time)`); return; }
    try { const n = await fn(); total += n; log.push(`${name}: ${n}`); }
    catch (e) { ok = false; log.push(`${name}: FAILED ${e instanceof Error ? e.message : e}`); }
  };

  if (live) await step("forecast_7d", async () => {
    const rows = await load("forecast_7d", DIRECT.forecast_7d, true);
    const snap = new Date(); snap.setUTCMinutes(0, 0, 0);
    const s = rows.filter((r) => r.eta).map((r) => ({ snapshot_at: snap.toISOString(), call_id: r.call_id, ship: r.ship, eta: r.eta, etd: r.etd }));
    if (s.length) { const { error } = await db.from("forecast_snapshots").upsert(s); if (error) throw error; }
    return rows.length;
  });
  if (live) {
    await step("in_port", async () => (await load("in_port", DIRECT.in_port, true)).length);
    await step("today", async () => (await load("today", DIRECT.today, true)).length);
  }

  for (const kind of history.length ? kinds : []) {
    const urls = await ckanResources(kind);
    for (const y of history) {
      const url = urls[y] ?? DIRECT[`${kind}_${y}`];
      if (!url) { log.push(`${kind}_${y}: no link (portal API down?)`); continue; }
      await step(`${kind}_${y}`, async () => (await load(`${kind}_${y}`, url, false)).length);
    }
  }
  await db.rpc("fill_in_port_types");
  await db.from("sync_runs").delete().lt("started_at", new Date(Date.now() - 14 * 86400e3).toISOString()).eq("job", "port");
  await db.from("sync_runs").update({ finished_at: new Date().toISOString(), ok, rows: total, message: log.join(" | ") }).eq("id", runRow!.id);
  return { ok, total, log };
}

Deno.serve(async (req) => {
  const u = new URL(req.url);
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* no body */ }
  const h = String(u.searchParams.get("history") ?? body.history ?? "");
  const history = h ? h.split(",").map(Number).filter((y) => y > 2000) : [];
  // kinds: "arrivals", "departures" or both. Keep to ONE year per call for big files (150 s limit).
  const k = String(u.searchParams.get("kinds") ?? body.kinds ?? "arrivals,departures");
  const kinds = k.split(",").filter((x) => x in SLUG);
  const live = String(u.searchParams.get("live") ?? body.live ?? "true") !== "false";
  if (u.searchParams.get("wait") === "1") return Response.json(await run(history, kinds, live));
  EdgeRuntime.waitUntil(run(history, kinds, live));
  return Response.json({ started: true, history, kinds, live }, { status: 202 });
});
