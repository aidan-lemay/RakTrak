import { run, tx } from './db';
import { CommandError } from './errors';
import { getWorkspace } from './queries';
import {
  AREA_KINDS,
  BAY_FACES,
  DEVICE_CATEGORIES,
  DEVICE_STATUSES,
  DRIVE_MEDIA,
  DRIVE_STATUSES,
  LINK_KINDS,
  MOUNT_FACES,
  POOL_HEALTH,
  POOL_KINDS,
  POOL_LAYOUTS,
  SITE_KINDS
} from '$lib/types';

type R = Record<string, unknown>;

function list(value: unknown, name: string): R[] {
  if (!Array.isArray(value)) throw new CommandError(`Invalid backup: "${name}" must be a list`);
  return value.map((v) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as R) : {}));
}

function str(value: unknown, fallback = '', max = 5000): string {
  return typeof value === 'string' ? value.slice(0, max) : fallback;
}

function reqStr(value: unknown, fallback: string, max = 5000): string {
  const s = str(value, '', max).trim();
  return s || fallback;
}

function int(value: unknown, fallback = 0, min = -1_000_000_000, max = 1_000_000_000): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function optNum(value: unknown, min: number, max: number): number | null {
  if (value == null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.min(max, Math.max(min, n));
}

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

function stripUser<T extends { user_id?: number }>(rows: T[]): Omit<T, 'user_id'>[] {
  return rows.map((row) => {
    const copy = { ...row };
    delete copy.user_id;
    return copy;
  });
}

export function exportBackup(userId: number): Record<string, unknown> {
  const ws = getWorkspace(userId);
  return {
    format: 'raktrak-backup',
    version: 5,
    exported_at: new Date().toISOString(),
    sites: stripUser(ws.sites),
    areas: stripUser(ws.areas),
    racks: stripUser(ws.racks),
    devices: stripUser(ws.devices),
    interfaces: ws.interfaces,
    connections: stripUser(ws.connections),
    bay_sections: ws.bay_sections,
    bays: ws.bays,
    drives: stripUser(ws.drives),
    pools: stripUser(ws.pools),
    pool_vdevs: ws.pool_vdevs,
    templates: ws.templates.map((t) => ({
      id: t.id,
      kind: t.kind,
      name: t.name,
      description: t.description,
      payload: t.payload,
      created_at: t.created_at,
      updated_at: t.updated_at
    }))
  };
}

export function importBackup(userId: number, raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new CommandError('Invalid backup file');
  }
  const data = raw as R;
  const version = int(data.version, 0);
  if (
    data.format !== 'raktrak-backup' ||
    (version !== 1 && version !== 2 && version !== 3 && version !== 4 && version !== 5)
  ) {
    throw new CommandError('Unsupported backup file. Expected a RakTrak backup (version 1–5).');
  }

  const sites = list(data.sites, 'sites');
  const areas = version >= 4 ? list(data.areas, 'areas') : [];
  const racks = list(data.racks, 'racks');
  const devices = list(data.devices, 'devices');
  const interfaces = list(data.interfaces, 'interfaces');
  const connections = list(data.connections, 'connections');
  const baySections = list(data.bay_sections, 'bay_sections');
  const bays = list(data.bays, 'bays');
  const dryPools = list(data.pools, 'pools');
  const poolVdevs = version >= 2 ? list(data.pool_vdevs, 'pool_vdevs') : [];
  const drives = list(data.drives, 'drives');
  const templates = list(data.templates, 'templates');

  const summary = {
    sites: 0,
    areas: 0,
    racks: 0,
    devices: 0,
    interfaces: 0,
    connections: 0,
    bay_sections: 0,
    bays: 0,
    drives: 0,
    pools: 0,
    pool_vdevs: 0,
    templates: 0
  };

  tx(() => {
    run('DELETE FROM shares WHERE user_id = ?', [userId]);
    run('DELETE FROM templates WHERE user_id = ?', [userId]);
    run('DELETE FROM connections WHERE user_id = ?', [userId]);
    run('DELETE FROM drives WHERE user_id = ?', [userId]);
    run('DELETE FROM pools WHERE user_id = ?', [userId]);
    run('DELETE FROM sites WHERE user_id = ?', [userId]);
    run('DELETE FROM racks WHERE user_id = ?', [userId]);
    run('DELETE FROM devices WHERE user_id = ?', [userId]);

    const siteMap = new Map<number, number>();
    for (const row of sites) {
      const oldId = int(row.id, 0);
      const id = run('INSERT INTO sites(user_id, name, kind, notes, sort_order) VALUES(?, ?, ?, ?, ?)', [
        userId,
        reqStr(row.name, 'Site', 120),
        pick(row.kind, SITE_KINDS, 'home'),
        str(row.notes, '', 5000),
        int(row.sort_order, 0)
      ]).id;
      if (oldId) siteMap.set(oldId, id);
      summary.sites += 1;
    }

    const areaMap = new Map<number, number>();
    const areaByName = new Map<string, number>();
    const insertArea = (siteId: number, name: string, kind: string, color: string, notes: string, sortOrder: number, x: number, y: number, w: number, h: number) => {
      const key = `${siteId}:${name.toLowerCase()}`;
      const existing = areaByName.get(key);
      if (existing != null) return existing;
      const index = areaMap.size;
      const id = run(
        `INSERT INTO areas(user_id, site_id, name, kind, color, notes, sort_order, x, y, w, h)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [userId, siteId, name, kind, color, notes, sortOrder, x, y, w, h]
      ).id;
      areaByName.set(key, id);
      return id;
    };
    for (const row of areas) {
      const siteId = siteMap.get(int(row.site_id, 0));
      if (!siteId) continue;
      const oldId = int(row.id, 0);
      const index = areaMap.size;
      const id = run(
        `INSERT INTO areas(user_id, site_id, name, kind, color, notes, sort_order, x, y, w, h)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          userId,
          siteId,
          reqStr(row.name, 'Area', 120),
          pick(row.kind, AREA_KINDS, 'zone'),
          str(row.color, '', 40),
          str(row.notes, '', 2000),
          int(row.sort_order, 0),
          optNum(row.x, 0, 10000) ?? 24 + (index % 3) * 352,
          optNum(row.y, 0, 10000) ?? 24 + Math.floor(index / 3) * 252,
          optNum(row.w, 220, 2000) ?? 320,
          optNum(row.h, 140, 2000) ?? 220
        ]
      ).id;
      if (oldId) areaMap.set(oldId, id);
      areaByName.set(`${siteId}:${reqStr(row.name, 'Area', 120).toLowerCase()}`, id);
      summary.areas += 1;
    }

    const areaIdForLocation = (siteId: number, location: unknown): number | null => {
      const name = str(location, '', 120).trim();
      if (!name) return null;
      const key = `${siteId}:${name.toLowerCase()}`;
      const existing = areaByName.get(key);
      if (existing != null) return existing;
      const index = areaMap.size;
      return insertArea(
        siteId,
        name,
        'zone',
        '',
        '',
        index,
        24 + (index % 3) * 352,
        24 + Math.floor(index / 3) * 252,
        320,
        220
      );
    };

    const rackMap = new Map<number, number>();
    for (const row of racks) {
      const siteId = siteMap.get(int(row.site_id, 0));
      if (!siteId) continue;
      const oldId = int(row.id, 0);
      const areaId = version >= 4 ? areaMap.get(int(row.area_id, 0)) ?? null : null;
      const id = run(
        'INSERT INTO racks(user_id, site_id, area_id, name, u_height, notes, sort_order) VALUES(?, ?, ?, ?, ?, ?, ?)',
        [
          userId,
          siteId,
          areaId,
          reqStr(row.name, 'Rack', 120),
          int(row.u_height, 12, 1, 60),
          str(row.notes, '', 5000),
          int(row.sort_order, 0)
        ]
      ).id;
      if (oldId) rackMap.set(oldId, id);
      summary.racks += 1;
    }

    const deviceMap = new Map<number, number>();
    for (const row of devices) {
      const siteId = siteMap.get(int(row.site_id, 0));
      if (!siteId) continue;
      const rackId = row.rack_id == null ? null : rackMap.get(int(row.rack_id, 0)) ?? null;
      const oldId = int(row.id, 0);
      const uStart = rackId ? int(row.u_start, 1, 1, 60) : null;
      let areaId: number | null = null;
      if (rackId == null) {
        if (version >= 4) areaId = areaMap.get(int(row.area_id, 0)) ?? null;
        else if (version === 3) areaId = areaIdForLocation(siteId, row.location);
      }
      const id = run(
        `INSERT INTO devices(user_id, site_id, rack_id, area_id, u_start, u_height, mount_face, name, role, category, make, model, status, notes)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          userId,
          siteId,
          rackId,
          areaId,
          uStart,
          int(row.u_height, 1, 1, 60),
          pick(row.mount_face, MOUNT_FACES, 'both'),
          reqStr(row.name, 'Device', 120),
          str(row.role, '', 120),
          pick(row.category, DEVICE_CATEGORIES, 'server'),
          str(row.make, '', 120),
          str(row.model, '', 120),
          pick(row.status, DEVICE_STATUSES, 'installed'),
          str(row.notes, '', 5000)
        ]
      ).id;
      if (oldId) deviceMap.set(oldId, id);
      summary.devices += 1;
    }

    const interfaceMap = new Map<number, number>();
    const pairLinks: { newId: number; oldPairId: number }[] = [];
    for (const row of interfaces) {
      const deviceId = deviceMap.get(int(row.device_id, 0));
      if (!deviceId) continue;
      const oldId = int(row.id, 0);
      const medium = pick(row.medium, ['physical', 'virtual'] as const, 'physical');
      const id = run(
        `INSERT INTO interfaces(device_id, label, medium, kind, group_name, speed, face, position, address, notes, sort_order)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          deviceId,
          reqStr(row.label, 'port', 60),
          medium,
          reqStr(row.kind, medium === 'virtual' ? 'other' : 'rj45', 40),
          str(row.group_name, '', 80),
          str(row.speed, '', 40),
          pick(row.face, BAY_FACES, 'front'),
          int(row.position, 0, 0, 999),
          str(row.address, '', 120),
          str(row.notes, '', 2000),
          int(row.sort_order, 0)
        ]
      ).id;
      if (oldId) interfaceMap.set(oldId, id);
      const oldPairId = int(row.pair_id, 0);
      if (oldPairId) pairLinks.push({ newId: id, oldPairId });
      summary.interfaces += 1;
    }
    for (const link of pairLinks) {
      const newPairId = interfaceMap.get(link.oldPairId);
      if (newPairId) run('UPDATE interfaces SET pair_id = ? WHERE id = ?', [newPairId, link.newId]);
    }

    for (const row of connections) {
      const aId = interfaceMap.get(int(row.a_interface_id, 0));
      if (!aId) continue;
      const bId = interfaceMap.get(int(row.b_interface_id, 0)) ?? null;
      const externalLabel = str(row.external_label, '', 120);
      if (bId == null && !externalLabel) continue;
      const linkKind = pick(row.link_kind, LINK_KINDS, 'cable');
      run(
        `INSERT INTO connections(user_id, a_interface_id, b_interface_id, external_label, link_kind, protocol,
         cable_type, color, length_m, label, notes) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          userId,
          aId,
          bId,
          bId == null ? externalLabel : '',
          linkKind,
          linkKind === 'virtual' ? str(row.protocol, '', 60) : '',
          linkKind === 'cable' ? str(row.cable_type, '', 80) : '',
          linkKind === 'cable' ? str(row.color, '', 40) : '',
          linkKind === 'cable' ? optNum(row.length_m, 0, 10000) : null,
          str(row.label, '', 120),
          str(row.notes, '', 5000)
        ]
      );
      summary.connections += 1;
    }

    const sectionMap = new Map<number, number>();
    for (const row of baySections) {
      const deviceId = deviceMap.get(int(row.device_id, 0));
      if (!deviceId) continue;
      const oldId = int(row.id, 0);
      const id = run(
        'INSERT INTO bay_sections(device_id, name, face, columns, sort_order, form_factor) VALUES(?, ?, ?, ?, ?, ?)',
        [
          deviceId,
          reqStr(row.name, 'Drive bays', 80),
          pick(row.face, BAY_FACES, 'front'),
          int(row.columns, 4, 1, 48),
          int(row.sort_order, 0),
          str(row.form_factor, '3.5"', 40)
        ]
      ).id;
      if (oldId) sectionMap.set(oldId, id);
      summary.bay_sections += 1;
    }

    const bayMap = new Map<number, number>();
    for (const row of bays) {
      const sectionId = sectionMap.get(int(row.section_id, 0));
      if (!sectionId) continue;
      const oldId = int(row.id, 0);
      const id = run('INSERT INTO bays(section_id, label, position, form_factor) VALUES(?, ?, ?, ?)', [
        sectionId,
        reqStr(row.label, 'Bay', 60),
        int(row.position, 0, 0, 9999),
        str(row.form_factor, '', 40)
      ]).id;
      if (oldId) bayMap.set(oldId, id);
      summary.bays += 1;
    }

    const poolMap = new Map<number, number>();
    for (const row of dryPools) {
      const ownerId = deviceMap.get(int(row.owner_device_id, 0));
      if (!ownerId) continue;
      const oldId = int(row.id, 0);
      const id = run(
        `INSERT INTO pools(user_id, owner_device_id, name, kind, usable_capacity_gb, health, notes)
         VALUES(?, ?, ?, ?, ?, ?, ?)`,
        [
          userId,
          ownerId,
          reqStr(row.name, 'Pool', 120),
          pick(row.kind, POOL_KINDS, 'zfs'),
          int(row.usable_capacity_gb, 0, 0, 10_000_000),
          pick(row.health, POOL_HEALTH, 'unknown'),
          str(row.notes, '', 5000)
        ]
      ).id;
      if (oldId) poolMap.set(oldId, id);
      summary.pools += 1;
    }

    const vdevMap = new Map<number, number>();
    const vdevPoolMap = new Map<number, number>();
    const defaultVdevByPool = new Map<number, number>();
    for (const row of poolVdevs) {
      const poolId = poolMap.get(int(row.pool_id, 0));
      if (!poolId) continue;
      const oldId = int(row.id, 0);
      const id = run('INSERT INTO pool_vdevs(pool_id, name, layout, sort_order) VALUES(?, ?, ?, ?)', [
        poolId,
        reqStr(row.name, 'vdev-1', 80),
        pick(row.layout, POOL_LAYOUTS, 'other'),
        int(row.sort_order, 0)
      ]).id;
      if (oldId) vdevMap.set(oldId, id);
      vdevPoolMap.set(id, poolId);
      if (!defaultVdevByPool.has(poolId)) defaultVdevByPool.set(poolId, id);
      summary.pool_vdevs += 1;
    }
    for (const newPoolId of poolMap.values()) {
      if (!defaultVdevByPool.has(newPoolId)) {
        const id = run("INSERT INTO pool_vdevs(pool_id, name, layout, sort_order) VALUES(?, 'vdev-1', 'other', 1)", [
          newPoolId
        ]).id;
        vdevPoolMap.set(id, newPoolId);
        defaultVdevByPool.set(newPoolId, id);
        summary.pool_vdevs += 1;
      }
    }

    const usedSerials = new Set<string>();
    const usedBays = new Set<number>();
    for (const row of drives) {
      const mappedBay = bayMap.get(int(row.bay_id, 0)) ?? null;
      const bayId = mappedBay && !usedBays.has(mappedBay) ? mappedBay : null;
      if (bayId) usedBays.add(bayId);
      const mappedArea =
        version >= 5 && bayId == null ? areaMap.get(int(row.area_id, 0)) ?? null : null;
      const mappedPool = poolMap.get(int(row.pool_id, 0)) ?? null;
      let mappedVdev = vdevMap.get(int(row.vdev_id, 0)) ?? null;
      if (mappedVdev != null && mappedPool != null && vdevPoolMap.get(mappedVdev) !== mappedPool) {
        mappedVdev = null;
      }
      if (mappedPool == null) mappedVdev = null;
      if (mappedPool != null && mappedVdev == null) {
        mappedVdev = defaultVdevByPool.get(mappedPool) ?? null;
      }
      let serial = str(row.serial, '', 120).trim();
      if (serial && usedSerials.has(serial)) serial = '';
      if (serial) usedSerials.add(serial);
      run(
        `INSERT INTO drives(user_id, bay_id, area_id, pool_id, vdev_id, label, make, model, serial, capacity_gb, media, interface,
         form_factor, status, filesystem, role, notes) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          userId,
          bayId,
          mappedArea,
          mappedPool,
          mappedVdev,
          str(row.label, '', 120),
          str(row.make, '', 120),
          str(row.model, '', 120),
          serial,
          int(row.capacity_gb, 0, 0, 10_000_000),
          pick(row.media, DRIVE_MEDIA, 'hdd'),
          str(row.interface, '', 60),
          str(row.form_factor, '', 40),
          pick(row.status, DRIVE_STATUSES, 'healthy'),
          str(row.filesystem, '', 60),
          str(row.role, '', 200),
          str(row.notes, '', 5000)
        ]
      );
      summary.drives += 1;
    }

    for (const row of templates) {
      const kind = pick(row.kind, ['device', 'rack', 'bay_section', 'pool'] as const, 'device');
      let payload = row.payload;
      if (typeof payload === 'string') {
        try {
          payload = JSON.parse(payload);
        } catch {
          payload = {};
        }
      }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) payload = {};
      run('INSERT INTO templates(user_id, kind, name, description, payload) VALUES(?, ?, ?, ?, ?)', [
        userId,
        kind,
        reqStr(row.name, 'Template', 120),
        str(row.description, '', 1000),
        JSON.stringify(payload)
      ]);
      summary.templates += 1;
    }
  });

  return summary;
}
