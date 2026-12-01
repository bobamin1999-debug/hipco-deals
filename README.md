# HIPCO Deals

HIPCO's deal tracker as a phone app (installs from the browser with "Add to Home Screen").
Two separate businesses: **Beirut** and **Offshore**. The app opens on "Which business?" (Beirut back since 13.11.2026; inquiries dropped Nov 2026). Tabs: **Today · This week · Offers · Clients · Shipments · Prices**.
Tap a deal to see its progress, documents and details. Built and operated by Claude for Bob (Ibrahim Amin).

## Also in this repository

- `delivery/`: **HIPCO Delivery**, the delivery-orders app (see `delivery/README.md`). Same Supabase project, separate tables and team list.

## How it works

| Part | Where | Notes |
|---|---|---|
| App files | this repository, published free with GitHub Pages | `index.html`, `db.js`, `sw.js`, `manifest.json`, `icons/`, `vendor/` |
| Live data | Supabase table `kv` (col, id, data) | deals, clients (shared client documents), config (settings) |
| Attachments | Supabase Storage bucket `deal-files` (private) | opened through short-lived signed links |
| Logins | Supabase Authentication (email + password) | only people in the `members` table see anything |
| Offline | `sw.js` + phone storage | last data shown offline; changes made offline are sent when back online |

**No company data is ever committed to this repository.** The repository is public; the data lives only in Supabase,
behind logins and row-level security. `config.js` holds the project URL and the anon/publishable key, which are safe to
publish for that reason. The service_role / secret key is never put here or in chat.

## Who can do what

- `editor` (Bob): add and move deals, attach and remove files, change settings.
- `viewer` (Ahmad): sees everything live, opens and saves files, cannot change anything.

Add a person: Supabase → Authentication → Users → **Add user** → Create new user (email, password, tick *Auto Confirm User*),
then run the `insert into public.members ...` lines at the bottom of `setup.sql` with their email and role.
Keep *Authentication → Sign In / Providers → Allow new users to sign up* switched **off**.

## Updating

- App change: edit files, bump `VERSION` in `sw.js`, push to `main`. GitHub Pages deploys in 1–2 minutes; phones reload on the next open.
- New data from Excel/PDF: Claude reads it, shows a draft, and after "approve" writes it to Supabase (as a SQL file Bob runs, or through the app).
- Data import from the old Claude page: `python3 tools/export_to_sql.py <export_dir> seed.sql`, then run `seed.sql` in the SQL Editor.

## Standing rules

- Never guess data: anything not in the source is written as "not stated".
- Nothing goes live until Bob says "approve".
- Offer refs stay as HIPCO uses them (HIP 26xxx, offshore F26xx, inquiries INQ-0xx).

## Decisions

- 2026-10-26: Real logins (Supabase Auth) instead of a shared "secret header", because a header written in public code can be copied.
- 2026-10-26: Libraries (supabase-js 2.117.3, SheetJS 0.18.5) are bundled in `vendor/` so the app works offline and does not depend on a CDN.
- 2026-10-26: Push alerts built on standard Web Push + a Supabase Edge Function instead of OneSignal: free, no extra account, data stays in Supabase.

## Change log

- v1 (2026-10-26): first standalone version of the deals page: sign-in, live data, attachments, offline, install to home screen.

## Notifications

- Every phone that taps **🔔 Turn on alerts** gets a notification for every change to a deal (new inquiry, offer sent, client signed,
  mill PI, deposit, shipped, arrived, paid, lost, documents added…), except the person who made the change.
- Every day at 08:00 Beirut a check sends reminders for actions that come due (red = urgent, repeated daily until done;
  amber = this week, repeated every 3 days; purple = follow-up, once).
- How: database trigger on `kv` → Edge Function `notify` (`supabase/functions/notify/index.ts`) → Web Push (free, no outside service).
  Keys: `VAPID_PUBLIC` is in `config.js`; `VAPID_PRIVATE` and `NOTIFY_SECRET` are Edge Function secrets in Supabase only.
- iPhone: alerts only work in the installed app (Add to Home Screen), iOS 16.4 or newer.

## Claude connector (for Lama's Claude)

- Edge Function `hipco-mcp` (`supabase/functions/hipco-mcp/index.ts`) is an MCP server. Add
  `https://lkgvghqvtkbqrovfohqe.supabase.co/functions/v1/hipco-mcp` in Claude → Settings → Connectors → Add custom connector.
- Sign-in uses Supabase's OAuth 2.1 server; the approval screen is `oauth/consent.html` in this app. Each person connects with their own login,
  and every query runs as them, so the database rules apply (editors change, viewers read).
- Tools: find_deals, get_deal, create_deal, update_deal, record_step, attach_link. Claude can't upload files itself; `attach_link`
  gives a link (`?upload=<deal>&cat=<type>`) that opens the deal on the right "+ Attach" button.
- Supabase settings it needs: Authentication → OAuth Server on, dynamic client registration on, authorization path `/oauth/consent`;
  Site URL `https://bobamin1999-debug.github.io/hipco-deals`; asymmetric JWT signing key (ES256, already on); function `hipco-mcp` with
  "Verify JWT" off (the function checks the login itself).
