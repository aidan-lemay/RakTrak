# RakTrak

Self-hosted homelab visualizer: rack elevations, physical ports and virtual interfaces, cabled and virtual connections, drive bays, disks, and pools — in a single container with SQLite.

> Beta. Single account inventories with email/password auth, public read-only shares, and snapshot templates.

## Feature overview

- **Racks & devices** — multiple sites (home, off-site, cloud, colo), multiple racks per site, front/rear elevation, U1 at the bottom. Drag devices into a rack or between U positions; placements snap to whole U and face-aware collision rules prevent front/rear overlap. Unplaced devices live in a tray.
- **Schematic faceplates** — switches render port grids, storage devices render bay grids, and connected ports/bays are highlighted directly in the rack view.
- **Ports & virtual interfaces** — bulk-add physical ports (`eth1..eth24`), or add virtual interfaces (WireGuard, Tailscale, ZeroTier, VXLAN, bridges, veth, …) with an optional address/CIDR. Physical ports accept one connection; virtual interfaces accept many.
- **Connections** — cable links (type, color, length) or virtual links (protocol), between two interfaces or an interface and an external endpoint. Cross-site links are badged.
- **Storage** — bay sections with starter layouts (4/8/12 × 3.5", 24 × 2.5", 2 × M.2) or custom grids; drives as inventory records that can be installed, loose, or missing. Pulling a pool member clears its bay but keeps pool membership (marked **missing**). Pools carry a kind, manual usable capacity, health, and notes; raw member capacity is computed from drives. Serial numbers are unique per account.
- **Templates** — snapshot-based templates for devices, racks (including mounted devices and internal connections), bay sections, and pools. Instances never link back to templates.
- **Public sharing** — read-only links for a site, rack, device, or template; works logged out. Notes, interface addresses, and drive serials are hidden by default and can be toggled per share. Revoke, restore, rotate, or add an expiry date. Connections leaving the shared scope show only as “External”, never the peer's name.
- **Auth** — email/password signup and login, scrypt password hashes, DB-backed httpOnly sessions, login throttling, per-account private inventory. Explicit first-run bootstrap (see below). No outbound email.
- **Backup** — JSON export/import in Settings (inventory and templates; shares excluded) plus copying the SQLite data volume.
- **Mobile** — read-only viewer below 768px: rack elevations, device details, storage, connections, templates, and public pages stay viewable; editing affordances are hidden. Desktop-first editing.
- **Demo data** — “Load sample homelab” in Settings adds a 12U rack, NAS pool, switch/router/patch cabling, and a cloud VPS joined by WireGuard.

## Quick start (Docker)

```bash
docker compose up -d --build
```

Open `http://localhost:3000`.

### First-run bootstrap

Signup is closed until the first administrator exists:

1. **Automatic** — set `ADMIN_EMAIL` and `ADMIN_PASSWORD` (min 8 chars) before first start. The admin account is created on boot.
2. **Setup token** — without those env vars, the server prints a one-time token at startup:

   ```bash
   docker compose logs raktrak | grep -A2 "First-run setup"
   ```

   Open `/setup` and enter the token with the admin email and password. The token is regenerated per boot until setup completes.

After setup, new accounts can sign up (admin can disable signups in Settings). Each account has its own private inventory.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port (adapter-node) |
| `DATA_DIR` | `./data` (container: `/data`) | SQLite database directory (`raktrak.db`) |
| `ORIGIN` | inferred | Public origin when behind a reverse proxy (e.g. `https://raktrak.example.com`) |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | — | Optional first-run admin bootstrap (both required; password ≥ 8 chars) |

Single container, no external services. Put it behind your reverse proxy for TLS; cookies switch to `Secure` on HTTPS requests.

## Data, backup, and recovery

- Everything lives in the `/data` volume: `raktrak.db` (WAL mode) and its sidecars.
- **Settings → Backup** exports/imports JSON for the signed-in account. Imports replace that account's sites, racks, devices, interfaces, storage, templates, and share links; share links are not exported.
- **Forgot password** (requires server/data access):

  ```bash
  docker compose exec raktrak node scripts/reset-password.mjs you@example.com newpassword
  # or in a local checkout:
  npm run reset-password -- you@example.com newpassword
  ```

  Password changes and resets sign out existing sessions.

## Templates: what is captured

| Kind | Captured | Excluded |
| --- | --- | --- |
| Device | metadata, interfaces, bay sections/bays | placement, drives, pool membership, addresses, serials |
| Rack | height/notes, mounted devices, placements, connections wholly inside the rack | drives, pools, addresses, external/crossing links |
| Bay section | section layout + bays | drives |
| Pool | name, kind, notes | member drives, usable capacity, health |

Templates are snapshots: editing a template never mutates existing gear, and instances never write back. Use **Save as template** on a device, rack, bay section, or pool, then **Use** it from the Templates page.

## Virtual / off-site modelling

- Sites (`home`, `remote`, `cloud`, `colo`, `other`) hold racks and unplaced devices.
- Any device can have virtual interfaces. Links between virtual interfaces can be point-to-point (WireGuard) or fan-out (bridge/Tailscale hub) because virtual interfaces accept multiple connections.
- A connection endpoint can be an external label (ISP, wall jack, SaaS). One connection = one link; encapsulation layering (tunnel over WAN) is not modelled — put it in notes.
- Pools must stay within one site.

## Development

Requires Node 24+ (uses built-in `node:sqlite`).

```bash
npm install
npm run dev        # http://localhost:5173, data in ./data
npm run build
npm start          # runs build/ on PORT (default 3000)
npm run check      # svelte-check
npm test           # end-to-end smoke test against the built server
```

For local dev, either set `ADMIN_EMAIL`/`ADMIN_PASSWORD` or read the setup token printed in the dev server logs.

### Project layout

- `src/lib/server/db.ts` — SQLite connection, schema, transaction helper
- `src/lib/server/auth.ts` — bootstrap, signup/login, sessions, password hashing
- `src/lib/server/commands.ts` — single authenticated command dispatcher + validation
- `src/lib/server/templates.ts` — template capture/instantiate
- `src/lib/server/public.ts` — scoped, redacted public share projection
- `src/lib/server/backup.ts`, `src/lib/server/sample.ts` — backup/import and demo data
- `src/lib/components/RackViewer.svelte` — reusable read-only/drag-and-drop rack elevation
- `src/lib/components/DeviceInspector.svelte` — Overview / Interfaces / Bays & disks tabs
- `src/routes/(app)/*` — Racks, Connections, Storage, Templates, Shares, Settings
- `src/routes/s/[token]` — public read-only share page

## Scope notes (beta)

- Not modelled yet: topology auto-layout graph, IPAM/VLANs, power draw, RAID capacity calculation, live monitoring/discovery, SMTP verification/reset, multi-user workspaces, half-width/carrier mounting rules, custom faceplate photos.
- No outbound network calls; all assets are local.
