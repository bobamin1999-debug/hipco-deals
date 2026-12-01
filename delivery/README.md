# HIPCO Delivery

Phone app (Add to Home Screen) for HIPCO's delivery orders (Bon de Livraison): which driver takes which order,
the stages (in warehouse → loading → on the road → delivered), partial loads/deliveries, the daily trips PDF,
and a public page where each client tracks their goods with a code.

- App: https://bobamin1999-debug.github.io/hipco-deals/delivery/
- Client tracking: https://bobamin1999-debug.github.io/hipco-deals/delivery/track/

## Daily flow (numbered steps in the app)
1. Add the delivery orders (photo or by hand) · 2. Pick a driver for each · 3. Arrange each driver's trips (1st, 2nd…, saved as `seq`) · 4. Trips table → PDF · 5. Rabih: loading → on the road → delivered. "All orders" and "Reports" sit apart.

## How it works

| Part | Where |
|---|---|
| App files | `delivery/` in this repository (GitHub Pages) — shares `vendor/` and `icons/` with HIPCO Deals |
| Data | same Supabase project as Deals, its **own** tables: `dlv_kv` (orders, settings), `dlv_members` (team), `dlv_track` (sealed client copies) |
| Photos | private bucket `dlv-files` (proof of delivery) |
| Reading a delivery-order photo | Edge Function `dlv-read` (needs the `ANTHROPIC_API_KEY` secret; without it orders are typed by hand) |
| Client page | `delivery/track/` asks `dlv_track_get(id)`; the id and the key both come from the client's code, so the server never sees the code and can't list orders |

Delivery people never see deals data and the other way round: each app checks its own team list.
**No company data is committed here.** Order data goes straight into Supabase.

## Who can do what
- `editor` (Bob, Heba, Rabih): add delivery orders, pick drivers, move stages, add photos.
- `viewer` (Ahmad): sees everything live.

Add a person: Supabase → Authentication → Users → Invite user (or Add user), then run the `insert into public.dlv_members` line at the
bottom of `delivery/setup.sql` with their email, a short name and the role.

## Updating
Edit files, bump `VERSION` in `delivery/sw.js`, push to `main`. GitHub Pages publishes in 1–2 minutes.
