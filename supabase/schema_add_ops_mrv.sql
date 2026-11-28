
-- ===== Added 28 Nov 2026: shore power status per ship and EU MRV emissions =====
-- ships_ref: researched shore power (OPS) status per cruise ship, filled from research/ops_status.py
alter table public.ships_ref add column if not exists ops_status text, add column if not exists ops_since int,
  add column if not exists line text, add column if not exists ops_source text, add column if not exists ops_note text;
-- status: fitted (line confirms), likely (line policy for this age or class), planned (retrofit, year in ops_since),
--         no (outside the line's published fitted list), unknown (no public information)

-- mrv_ships: EU MRV (THETIS-MRV) public emission report rows for ships that call at Barcelona as cruise ships
create table if not exists public.mrv_ships (
  imo bigint not null, year int not null, sheet text not null default 'full', version int,
  name text, ship_type text, co2_total real, co2_berth real, fuel_total real, hours_sea real, data jsonb,
  fetched_at timestamptz default now(), primary key (imo, year, sheet));
alter table public.mrv_ships enable row level security;
create policy "public read mrv" on public.mrv_ships for select using (true);

create or replace view public.cruise_imos as select distinct imo from public.port_calls where is_cruise and imo is not null;

create or replace view public.ship_facts with (security_invoker = true) as
with m as (
  select distinct on (imo) imo, year mrv_year, name mrv_name, co2_berth mrv_co2_berth, co2_total mrv_co2_total, hours_sea mrv_hours_sea
  from public.mrv_ships where sheet = 'full' and co2_berth is not null order by imo, year desc)
select coalesce(r.imo, m.imo) imo, coalesce(r.ship, m.mrv_name) ship, r.line, r.gt, r.ops_status, r.ops_since, r.ops_ready, r.ops_source, r.ops_note,
       m.mrv_year, m.mrv_co2_berth, m.mrv_co2_total, m.mrv_hours_sea
from public.ships_ref r full join m on m.imo = r.imo;
grant select on public.ship_facts to anon, authenticated;

-- monthly refresh of EU MRV data (edge function mrv-sync)
-- select cron.schedule('mrv-sync-monthly', '41 6 2 * *', $$ select net.http_post(... '/functions/v1/mrv-sync', body := {"years":[y-2, y-1]}) $$);
