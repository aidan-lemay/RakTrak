# RakTrak

Self-hosted homelab visualizer: rack elevations, physical ports and virtual interfaces, cabled and virtual connections, drive bays, disks, and pools — in a single container with SQLite.

> Beta. Single account inventories with email/password auth, public read-only shares, and snapshot templates.

## Feature overview

- **Dashboard** — landing page at `/` with an all-sites or per-site filter, summary counts (devices, patched physical ports, usable/raw storage, installed/missing/loose drives), a needs-attention list (degraded/faulted pools, missing or failed drives, public shares expiring within 7 days), per-site rack/area cards, and a searchable, filterable all-devices table. Device links open the existing Racks/Areas editor with the site, rack, and device preselected.
- **Racks & devices** — multiple sites (home, off-site, cloud, colo), multiple racks per site, front/rear elevation, U1 at the bottom. Drag devices into a rack, between U positions, or out to the Unracked tray. Dropping onto occupied same-face space pushes conflicting devices down (cascade, atomic, ghost preview); front/rear conflicts are tracked separately. Unracked devices live in a tray grouped by area; they support ports, virtual interfaces, storage, and connections without needing a rack. Placing a device into a rack clears its area (unracking returns it to the rack's area). Blank faceplates/spacers occupy rack space with quick Add blank (no ports or bays).
- **Areas** — per-site board of resizable boxes (Attic, Second floor, Office, Shelf, Drawer, etc.) holding unracked devices, racks, and loose drives stored without a bay. Drag devices, racks, and drives between boxes or into the Unassigned tray to reassign them. Devices auto-tile inside each box; boxes themselves are dragged/resized on the board. Read-only and stacked on mobile.
- **Schematic faceplates** — switches render port grids, storage devices render bay grids, spacers render hatched blanks, and connected ports/bays are highlighted directly in the rack view.
- **KVM & consoles** — `kvm drawer` and `ip-kvm` device categories, KVM/VGA/DVI/PS2/console port kinds, and inspector presets for a local console port or 4 IP-KVM target ports. Map devices with normal connections.
- **Ports & virtual interfaces** — bulk-add physical ports (`eth1..eth24`), pass-through patch ports (front + rear paired interfaces with a connection on each side), or virtual interfaces (WireGuard, Tailscale, ZeroTier, VXLAN, bridges, veth, …) with an optional address/CIDR. Physical ports accept one connection per interface; virtual interfaces accept many.
- **Connections** — cable links (type, color, length) or virtual links (protocol), between two interfaces or an interface and an external endpoint. Cross-site links are badged. Pass-through endpoints are labelled with their front/rear side.
- **Storage** — bay sections with starter layouts (4/8/12 × 3.5", 24 × 2.5", 2 × M.2) or custom grids; drives as inventory records that can be installed, loose, or missing. A drive with no bay can be stored directly in an area (shelf/drawer/room) without selecting a bay slot — bay and storage area are mutually exclusive. Pulling a pool member clears its bay but keeps pool membership (marked **missing**) and can optionally record the area where the drive is now kept. Pools contain one or more vdevs/arrays with layouts (`single`, `stripe`, `mirror`, `raidz1`, `raidz2`, `raidz3`, `raid5`, `raid6`, `raid10`, `jbod`, `other`), auto-calculated usable capacity with optional manual override, kind, health, and notes. Serial numbers are unique per account.
- **Templates & config files** — snapshot-based templates for devices, racks (including mounted devices and internal connections), bay sections, and pools (including vdev layouts), with JSON download/upload. Per-device config JSON exports/imports interfaces, bay sections, drives, pools, and vdevs with merge/replace options. Instances never link back to templates.
- **Public sharing** — read-only links for a site, rack, device, or template; works logged out. Notes, interface addresses, and drive serials are hidden by default and can be toggled per share. Revoke, restore, rotate, or add an expiry date. Connections leaving the shared scope show only as “External”, never the peer's name.
- **Auth** — email/password signup and login, scrypt password hashes, DB-backed httpOnly sessions, login throttling, per-account private inventory. Explicit first-run bootstrap (see below). No outbound email.
- **Backup** — account JSON export/import in Settings (v5 format includes pool vdevs, areas, and stored drive areas; v1/v2/v3/v4 imports still accepted, with v3 location strings converted to areas; shares excluded) plus copying the SQLite data volume.
- **Mobile** — read-only viewer below 768px: rack elevations, device details, storage, connections, templates, and public pages stay viewable; editing affordances are hidden. Desktop-first editing.
- **Demo data** — “Load sample homelab” in Settings adds a 12U rack, NAS pool, switch/router/patch cabling, a Spare shelf with a loose drive, and a cloud VPS joined by WireGuard.

## Quick start (Docker Compose)

Requires Docker Engine and **Docker Compose v2** (`docker compose`). The compose file uses the Compose Specification (no top-level `version:` key) and runs RakTrak as one container; SQLite lives in the `/data` volume, so there is no database container.

```bash
docker compose up -d --build
docker compose ps
```

Open `http://localhost:3000`. Data persists in the `raktrak-data` volume across restarts and rebuilds.

The container runs as UID/GID `10001`. Keep the named volume for zero-setup persistence. If you replace it with a host bind mount, make the host directory writable by UID `10001` first, or startup fails with `Error: unable to open database file` (SQLite errcode 14):

```bash
mkdir -p ./data
sudo chown -R 10001:10001 ./data
```

Then mount it as `./data:/data` (add `:Z` on SELinux hosts).

```bash
docker compose logs -f raktrak                       # logs + first-run setup token
docker compose build raktrak && docker compose up -d # rebuild after pulling changes
docker compose down                                  # stop (keeps the volume)
docker compose down -v                               # stop and DELETE all data
```

### Add RakTrak to an existing Compose project

Clone/copy this repo inside your Compose project (example path `./apps/raktrak`), then merge this service and volume into your existing Compose file. Do not duplicate the top-level `services:` or `volumes:` keys — add entries under them.

```yaml
services:
  raktrak:
    build: ./apps/raktrak        # path to this repo, relative to your Compose file
    image: raktrak:beta
    restart: unless-stopped
    environment:
      DATA_DIR: /data
      PORT: "3000"
      BODY_SIZE_LIMIT: 10M
      # Set this to the URL users and share links use:
      ORIGIN: https://raktrak.example.com
      # Optional unattended first admin (otherwise use the setup token in logs):
      # ADMIN_EMAIL: you@example.com
      # ADMIN_PASSWORD: change-me-please
    volumes:
      - raktrak-data:/data
    # Publish only when no reverse proxy fronts RakTrak:
    ports:
      - "3000:3000"
    # Attach to your proxy network instead of publishing ports:
    # networks:
    #   - proxy

volumes:
  raktrak-data:
```

Notes for an existing project:

- `build:` is relative to your existing Compose file, or use an absolute path / `image:` if you already built the image.
- Prefer the named `raktrak-data:/data` volume. If you bind-mount a host path instead, ensure it is writable by UID `10001` (`sudo chown -R 10001:10001 /path/to/data`), since the app runs as a non-root user and SQLite needs write access to the directory.
- If your project already has a volume key named `raktrak-data` in use, pick a different key; Compose prefixes volume names with the project name.
- To include it as a separate Compose file instead of copying the block, use `docker compose -f compose.yaml -f apps/raktrak/docker-compose.yml up -d --build` (both must declare the shared volume/network keys you want merged).
- The service name `raktrak` is assumed by the `docker compose exec raktrak ...` and `logs raktrak` commands in this README; adjust if you rename it.
- Always set `ORIGIN` to the external scheme + hostname (and port, if any). It drives secure-cookie detection and public share URLs behind a proxy.

### Reverse proxy with nginx in the same Compose project

RakTrak serves the complete app (UI, API, SSR, static assets) on port 3000, so nginx only needs to proxy all requests to `http://raktrak:3000`. Keep RakTrak off published ports and attach nginx to the same Compose network.

A complete working example lives in [`examples/nginx/`](examples/nginx/): `docker-compose.yml` builds this repo and starts `nginx` alongside it using `default.conf`.

```yaml
services:
  raktrak:
    build: ./apps/raktrak
    image: raktrak:beta
    restart: unless-stopped
    environment:
      DATA_DIR: /data
      PORT: "3000"
      BODY_SIZE_LIMIT: 10M
      ORIGIN: https://raktrak.example.com
      # Single nginx proxy in front: makes login rate limiting see the real client IP.
      ADDRESS_HEADER: X-Forwarded-For
      XFF_DEPTH: "1"
    volumes:
      - raktrak-data:/data
    expose:
      - "3000"        # internal only; do not publish with ports:
    networks:
      - web

  nginx:
    image: nginx:1.29-alpine
    restart: unless-stopped
    depends_on:
      - raktrak
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - ./nginx/conf.d/raktrak.conf:/etc/nginx/conf.d/default.conf:ro
      - ./nginx/certs:/etc/nginx/certs:ro   # fullchain.pem + privkey.pem
    networks:
      - web

volumes:
  raktrak-data:

networks:
  web:
```

#### Example nginx config (HTTPS)

`nginx/conf.d/raktrak.conf` (same config as [`examples/nginx/default.conf`](examples/nginx/default.conf)):

```nginx
server {
    listen 80;
    listen [::]:80;
    server_name raktrak.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    server_name raktrak.example.com;

    ssl_certificate     /etc/nginx/certs/fullchain.pem;
    ssl_certificate_key /etc/nginx/certs/privkey.pem;

    # Matches BODY_SIZE_LIMIT=10M so JSON backup restores are not rejected.
    client_max_body_size 10m;

    location / {
        proxy_pass http://raktrak:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host $host;
        proxy_read_timeout 60s;
    }
}
```

#### Example nginx config (plain HTTP)

For local testing, or when TLS terminates at an upstream proxy in front of nginx, use a single HTTP server block. In that case set `ORIGIN` to the exact HTTP URL users open, e.g. `http://raktrak.example.com` or `http://localhost`.

```nginx
server {
    listen 80;
    listen [::]:80;
    server_name raktrak.example.com;

    # Matches BODY_SIZE_LIMIT=10M so JSON backup restores are not rejected.
    client_max_body_size 10m;

    location / {
        proxy_pass http://raktrak:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host $host;
        proxy_read_timeout 60s;
    }
}
```

- For the HTTPS config, put your certificate chain/key in `nginx/certs/fullchain.pem` and `nginx/certs/privkey.pem` (host paths are relative to your Compose file; the example mounts `./certs`).
- `server_name` and `ORIGIN` must match your external URL. For plain-HTTP testing, replace the TLS config with the HTTP example above and set `ORIGIN: http://localhost`.
- `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;` plus `ADDRESS_HEADER: X-Forwarded-For` and `XFF_DEPTH: "1"` is correct for one nginx proxy. Increase `XFF_DEPTH` if another trusted proxy sits in front of nginx.
- If TLS is terminated by an upstream proxy in front of this nginx HTTP block, forward the original scheme from that proxy and use `proxy_set_header X-Forwarded-Proto $http_x_forwarded_proto;` here so it is not downgraded to `http`. Keep the app's `ORIGIN` as the external `https://` URL.
- If you already have an nginx/Traefik/Caddy container in your Compose project, reuse its network and proxy config instead of adding the second `nginx` service; point it at `raktrak:3000` and keep the same `ORIGIN` rule.
- `http2 on;` requires nginx 1.25.1+ (the example uses `nginx:1.29-alpine`). On older nginx use `listen 443 ssl http2;`.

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
| `ADDRESS_HEADER` / `XFF_DEPTH` | unset / `1` | Optional client-IP source for login rate limiting behind a proxy (`X-Forwarded-For` + number of trusted proxies) |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | — | Optional first-run admin bootstrap (both required; password ≥ 8 chars) |

Single container, no external services. Put it behind your reverse proxy for TLS; cookies switch to `Secure` on HTTPS requests.

## Data, backup, and recovery

- Everything lives in the `/data` volume: `raktrak.db` (WAL mode) and its sidecars.
- **Settings → Backup** exports/imports JSON for the signed-in account (v5; v1/v2/v3/v4 files are still accepted, with default vdevs created for pools, v3 location strings converted to areas, and stored drive areas cleared for pre-v5 files). Imports replace that account's sites, areas, racks, devices, interfaces, storage, vdevs, templates, and share links; share links are not exported.
- **Device config files** (Device inspector → Export config / Import config, and Racks tray → Import for a new device) carry interfaces, bay sections, drives, pools, and vdevs in a versioned `raktrak-device-config` JSON file. Merge is the default; Replace interfaces/bays is opt-in and serial conflicts are skipped unless clearing serials is enabled.
- **Forgot password** (requires server/data access):

  ```bash
  docker compose exec raktrak node scripts/reset-password.mjs you@example.com newpassword
  # existing Compose project using the example nginx setup:
  docker compose -f examples/nginx/docker-compose.yml exec raktrak node scripts/reset-password.mjs you@example.com newpassword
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
| Pool | name, kind, notes, vdev names/layouts | member drives, usable capacity, health |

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
- `src/lib/server/config.ts` — per-device config export/import
- `src/lib/storage.ts` — pool vdev/raid capacity estimates
- `src/lib/components/RackViewer.svelte` — reusable read-only/drag-and-drop rack elevation
- `src/lib/components/DeviceInspector.svelte` — Overview / Interfaces / Bays & disks tabs
- `src/routes/(app)/*` — Dashboard (`/`), Racks, Areas, Connections, Storage, Templates, Shares, Settings
- `src/routes/s/[token]` — public read-only share page

## Scope notes (beta)

- Not modelled yet: topology auto-layout graph, IPAM/VLANs, power draw, live monitoring/discovery, SMTP verification/reset, multi-user workspaces, half-width/carrier mounting rules, custom faceplate photos.
- No outbound network calls; all assets are local.
