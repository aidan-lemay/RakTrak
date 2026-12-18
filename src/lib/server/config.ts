import { all, get, run, tx } from './db';
import { CommandError } from './errors';
import { getWorkspace } from './queries';
import {
  DEVICE_CATEGORIES,
  DEVICE_STATUSES,
  DRIVE_MEDIA,
  DRIVE_STATUSES,
  MOUNT_FACES,
  POOL_HEALTH,
  POOL_KINDS,
  POOL_LAYOUTS,
  type Device
} from '$lib/types';

type Rec = Record<string, unknown>;

function asRec(value: unknown, name: string): Rec {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new CommandError(`Invalid config: "${name}" must be an object`);
  }
  return value as Rec;
}

function asList(value: unknown, name: string): Rec[] {
  if (!Array.isArray(value)) throw new CommandError(`Invalid config: "${name}" must be a list`);
  return value.map((item) => asRec(item, `${name} entry`));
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

function optInt(value: unknown, fallback: number | null, min = 0, max = 1_000_000_000): number | null {
  if (value == null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

export function exportDeviceConfig(userId: number, deviceId: number): Rec {
  const ws = getWorkspace(userId);
  const device = ws.devices.find((d) => d.id === deviceId);
  if (!device) throw new CommandError('Device not found', 404);

  const ifaces = ws.interfaces
    .filter((i) => i.device_id === deviceId)
    .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
  const indexById = new Map(ifaces.map((i, idx) => [i.id, idx]));

  const sections = ws.bay_sections
    .filter((s) => s.device_id === deviceId)
    .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id)
    .map((s) => ({
      name: s.name,
      face: s.face,
      columns: s.columns,
      sort_order: s.sort_order,
      form_factor: s.form_factor,
      bays: ws.bays
        .filter((b) => b.section_id === s.id)
        .sort((a, b) => a.position - b.position || a.id - b.id)
        .map((b) => ({ label: b.label, position: b.position, form_factor: b.form_factor }))
    }));

  const deviceBays = new Set(
    ws.bays
      .filter((b) => ws.bay_sections.some((s) => s.id === b.section_id && s.device_id === deviceId))
      .map((b) => b.id)
  );
  const bayById = new Map(ws.bays.map((b) => [b.id, b]));
  const sectionById = new Map(ws.bay_sections.map((s) => [s.id, s]));
  const poolById = new Map(ws.pools.map((p) => [p.id, p]));
  const vdevById = new Map(ws.pool_vdevs.map((v) => [v.id, v]));

  const bayDrives = ws.drives
    .filter((d) => d.bay_id != null && deviceBays.has(d.bay_id))
    .map((d) => {
      const bay = bayById.get(d.bay_id as number);
      const section = bay ? sectionById.get(bay.section_id) : undefined;
      const pool = d.pool_id != null ? poolById.get(d.pool_id) : undefined;
      const vdev = d.vdev_id != null ? vdevById.get(d.vdev_id) : undefined;
      return {
        label: d.label,
        make: d.make,
        model: d.model,
        serial: d.serial,
        capacity_gb: d.capacity_gb,
        media: d.media,
        interface: d.interface,
        form_factor: d.form_factor,
        status: d.status,
        filesystem: d.filesystem,
        role: d.role,
        notes: d.notes,
        bay_section: section?.name || '',
        bay_face: section?.face || 'front',
        bay_label: bay?.label || '',
        pool_name: pool?.name || '',
        vdev_name: vdev?.name || ''
      };
    });

  const poolIds = new Set<number>();
  for (const p of ws.pools) if (p.owner_device_id === deviceId) poolIds.add(p.id);
  for (const d of ws.drives) {
    if (d.bay_id != null && deviceBays.has(d.bay_id) && d.pool_id != null) poolIds.add(d.pool_id);
  }
  const pools = ws.pools
    .filter((p) => poolIds.has(p.id))
    .map((p) => ({
      name: p.name,
      kind: p.kind,
      usable_capacity_gb: p.usable_capacity_gb,
      health: p.health,
      notes: p.notes,
      vdevs: ws.pool_vdevs
        .filter((v) => v.pool_id === p.id)
        .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id)
        .map((v) => ({ name: v.name, layout: v.layout, sort_order: v.sort_order }))
    }));

  return {
    format: 'raktrak-device-config',
    version: 1,
    exported_at: new Date().toISOString(),
    device: {
      name: device.name,
      role: device.role,
      category: device.category,
      make: device.make,
      model: device.model,
      u_height: device.u_height,
      mount_face: device.mount_face,
      status: device.status,
      notes: device.notes
    },
    interfaces: ifaces.map((i) => ({
      label: i.label,
      medium: i.medium,
      kind: i.kind,
      group_name: i.group_name,
      speed: i.speed,
      face: i.face,
      position: i.position,
      address: i.address,
      notes: i.notes,
      sort_order: i.sort_order,
      pair_index:
        i.pair_id != null && indexById.has(i.pair_id) ? (indexById.get(i.pair_id) as number) : null
    })),
    bay_sections: sections,
    drives: bayDrives,
    pools
  };
}

export interface ImportConfigOptions {
  device_id?: unknown;
  site_id?: unknown;
  replace_interfaces?: unknown;
  replace_bays?: unknown;
  clear_serial_conflicts?: unknown;
}

function truthy(v: unknown): boolean {
  return v === true || v === 1 || v === '1' || v === 'true';
}

export function importDeviceConfig(
  userId: number,
  raw: unknown,
  opts: ImportConfigOptions
): Record<string, unknown> {
  const data = asRec(raw, 'file');
  if (data.format !== 'raktrak-device-config' || int(data.version, 0) !== 1) {
    throw new CommandError('Unsupported config file. Expected a RakTrak device config version 1.');
  }
  const interfaces = asList(data.interfaces ?? [], 'interfaces');
  const baySections = asList(data.bay_sections ?? [], 'bay_sections');
  const drives = asList(data.drives ?? [], 'drives');
  const pools = asList(data.pools ?? [], 'pools');
  const deviceMeta = data.device && typeof data.device === 'object' && !Array.isArray(data.device)
    ? (data.device as Rec)
    : {};

  const replaceInterfaces = truthy(opts.replace_interfaces);
  const replaceBays = truthy(opts.replace_bays);
  const clearSerials = truthy(opts.clear_serial_conflicts);

  const summary = {
    device_id: 0,
    created_device: false,
    interfaces_created: 0,
    interfaces_skipped: 0,
    sections_created: 0,
    bays_created: 0,
    drives_created: 0,
    drives_skipped: 0,
    serial_conflicts: 0,
    pools_created: 0,
    vdevs_created: 0
  };

  tx(() => {
    let deviceId: number;
    const targetRaw = opts.device_id;
    if (targetRaw != null && targetRaw !== '') {
      const id = int(targetRaw, 0, 1, 1_000_000_000);
      const owned = get<Device>('SELECT * FROM devices WHERE id = ? AND user_id = ?', [id, userId]);
      if (!owned) throw new CommandError('Device not found', 404);
      deviceId = owned.id;
    } else {
      const siteId = int(opts.site_id, 0, 0, 1_000_000_000);
      if (!siteId || !get('SELECT id FROM sites WHERE id = ? AND user_id = ?', [siteId, userId])) {
        throw new CommandError('Pick a target site');
      }
      deviceId = run(
        `INSERT INTO devices(user_id, site_id, rack_id, u_start, u_height, mount_face, name, role, category, make, model, status, notes)
         VALUES(?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          userId,
          siteId,
          int(deviceMeta.u_height, 1, 1, 60),
          pick(deviceMeta.mount_face, MOUNT_FACES, 'both'),
          reqStr(deviceMeta.name, 'Imported device', 120),
          str(deviceMeta.role, '', 120),
          pick(deviceMeta.category, DEVICE_CATEGORIES, 'server'),
          str(deviceMeta.make, '', 120),
          str(deviceMeta.model, '', 120),
          pick(deviceMeta.status, DEVICE_STATUSES, 'spare'),
          str(deviceMeta.notes, '', 5000)
        ]
      ).id;
      summary.created_device = true;
    }
    summary.device_id = deviceId;

    // --- Interfaces (merge; optional replace) ---
    if (replaceInterfaces) {
      run('DELETE FROM interfaces WHERE device_id = ?', [deviceId]);
    }
    const existingLabels = new Set(
      all<{ label: string }>('SELECT label FROM interfaces WHERE device_id = ?', [deviceId]).map((r) =>
        r.label.toLowerCase()
      )
    );
    const parsedIfaces = interfaces.map((r, idx) => ({
      idx,
      label: reqStr(r.label, `port${idx + 1}`, 60),
      medium: pick(r.medium, ['physical', 'virtual'] as const, 'physical'),
      kind: reqStr(r.kind, r.medium === 'virtual' ? 'other' : 'rj45', 40),
      group_name: str(r.group_name, '', 80),
      speed: str(r.speed, '', 40),
      face: pick(r.face, ['front', 'rear'] as const, 'front'),
      position: int(r.position, 0, 0, 999),
      address: str(r.address, '', 120),
      notes: str(r.notes, '', 2000),
      sort_order: int(r.sort_order, idx, 0, 1_000_000),
      pair_index: optInt(r.pair_index, null, 0, interfaces.length - 1)
    }));
    const handled = new Set<number>();
    let interfaceOrder =
      get<{ m: number | null }>('SELECT MAX(sort_order) AS m FROM interfaces WHERE device_id = ?', [deviceId])?.m ?? 0;
    for (let i = 0; i < parsedIfaces.length; i++) {
      if (handled.has(i)) continue;
      const row = parsedIfaces[i];
      const pairIndex = row.pair_index;
      const pair =
        pairIndex != null && pairIndex !== i && parsedIfaces[pairIndex] && !handled.has(pairIndex)
          ? parsedIfaces[pairIndex]
          : null;
      const label = row.label;
      const key = label.toLowerCase();
      if (existingLabels.has(key)) {
        handled.add(i);
        if (pair) handled.add(pairIndex as number);
        summary.interfaces_skipped += pair ? 2 : 1;
        continue;
      }
      existingLabels.add(key);
      if (pair) {
        const front = row.face === 'front' ? row : pair;
        const rear = row.face === 'front' ? pair : row;
        const mk = (side: 'front' | 'rear', r: typeof row) => {
          interfaceOrder += 1;
          return run(
            `INSERT INTO interfaces(device_id, label, medium, kind, group_name, speed, face, position, address, notes, sort_order)
             VALUES(?, ?, 'physical', ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              deviceId,
              label,
              r.kind,
              r.group_name,
              r.speed,
              side,
              r.position,
              r.address,
              r.notes,
              interfaceOrder
            ]
          ).id;
        };
        const frontId = mk('front', front);
        const rearId = mk('rear', rear);
        run('UPDATE interfaces SET pair_id = ? WHERE id = ?', [rearId, frontId]);
        run('UPDATE interfaces SET pair_id = ? WHERE id = ?', [frontId, rearId]);
        handled.add(i);
        handled.add(pairIndex as number);
        summary.interfaces_created += 2;
      } else {
        interfaceOrder += 1;
        run(
          `INSERT INTO interfaces(device_id, label, medium, kind, group_name, speed, face, position, address, notes, sort_order)
           VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            deviceId,
            label,
            row.medium,
            row.kind,
            row.group_name,
            row.speed,
            row.medium === 'physical' ? row.face : 'front',
            row.medium === 'physical' ? row.position : 0,
            row.address,
            row.notes,
            interfaceOrder
          ]
        );
        handled.add(i);
        summary.interfaces_created += 1;
      }
    }

    // --- Bay sections/bays (merge; optional replace) ---
    if (replaceBays) {
      run('DELETE FROM bay_sections WHERE device_id = ?', [deviceId]);
    }
    const bayKey = (sectionName: string, face: string, bayLabel: string) =>
      `${sectionName.toLowerCase()}|${face.toLowerCase()}|${bayLabel.toLowerCase()}`;
    const targetBays = new Map<string, number>();
    for (const sec of all<{ id: number; name: string; face: string }>(
      'SELECT id, name, face FROM bay_sections WHERE device_id = ?',
      [deviceId]
    )) {
      for (const b of all<{ id: number; label: string }>('SELECT id, label FROM bays WHERE section_id = ?', [sec.id])) {
        targetBays.set(bayKey(sec.name, sec.face, b.label), b.id);
      }
    }
    let sectionOrder =
      get<{ m: number | null }>('SELECT MAX(sort_order) AS m FROM bay_sections WHERE device_id = ?', [deviceId])?.m ?? 0;
    for (const secRaw of baySections) {
      const name = reqStr(secRaw.name, 'Drive bays', 80);
      const face = pick(secRaw.face, ['front', 'rear'] as const, 'front');
      const columns = int(secRaw.columns, 4, 1, 48);
      const formFactor = str(secRaw.form_factor, '3.5"', 40);
      let sec = get<{ id: number }>(
        'SELECT id FROM bay_sections WHERE device_id = ? AND lower(name) = lower(?) AND face = ?',
        [deviceId, name, face]
      );
      if (!sec) {
        sectionOrder += 1;
        const secId = run(
          'INSERT INTO bay_sections(device_id, name, face, columns, sort_order, form_factor) VALUES(?, ?, ?, ?, ?, ?)',
          [deviceId, name, face, columns, sectionOrder, formFactor]
        ).id;
        sec = { id: secId };
        summary.sections_created += 1;
      }
      const bayList = Array.isArray(secRaw.bays) ? secRaw.bays : [];
      for (const bRaw of bayList) {
        if (!bRaw || typeof bRaw !== 'object' || Array.isArray(bRaw)) continue;
        const br = bRaw as Rec;
        const label = reqStr(br.label, 'Bay', 60);
        const key = bayKey(name, face, label);
        if (targetBays.has(key)) continue;
        const pos = int(br.position, 0, 0, 9999);
        const bayId = run('INSERT INTO bays(section_id, label, position, form_factor) VALUES(?, ?, ?, ?)', [
          sec.id,
          label,
          pos,
          str(br.form_factor, formFactor, 40)
        ]).id;
        targetBays.set(key, bayId);
        summary.bays_created += 1;
      }
    }

    // --- Pools/vdevs (create missing; merge by name on the target device) ---
    const poolMap = new Map<string, number>();
    const vdevMap = new Map<string, number>();
    const vdevKey = (poolName: string, vdevName: string) => `${poolName.toLowerCase()}|${vdevName.toLowerCase()}`;
    for (const pRaw of pools) {
      const name = reqStr(pRaw.name, 'Pool', 120);
      const key = name.toLowerCase();
      let pool = get<{ id: number }>(
        'SELECT id FROM pools WHERE user_id = ? AND owner_device_id = ? AND lower(name) = lower(?)',
        [userId, deviceId, name]
      );
      if (!pool) {
        const poolId = run(
          `INSERT INTO pools(user_id, owner_device_id, name, kind, usable_capacity_gb, health, notes)
           VALUES(?, ?, ?, ?, ?, ?, ?)`,
          [
            userId,
            deviceId,
            name,
            pick(pRaw.kind, POOL_KINDS, 'zfs'),
            int(pRaw.usable_capacity_gb, 0, 0, 10_000_000),
            pick(pRaw.health, POOL_HEALTH, 'unknown'),
            str(pRaw.notes, '', 5000)
          ]
        ).id;
        pool = { id: poolId };
        summary.pools_created += 1;
      }
      poolMap.set(key, pool.id);
      const vdevsRaw = Array.isArray(pRaw.vdevs) && pRaw.vdevs.length
        ? pRaw.vdevs
        : [{ name: 'vdev-1', layout: 'other' }];
      const existingVdevs = all<{ id: number; name: string }>(
        'SELECT id, name FROM pool_vdevs WHERE pool_id = ?',
        [pool.id]
      );
      let vdevSort = existingVdevs.length;
      for (const vRawUnknown of vdevsRaw) {
        if (!vRawUnknown || typeof vRawUnknown !== 'object' || Array.isArray(vRawUnknown)) continue;
        const vRaw = vRawUnknown as Rec;
        const vName = reqStr(vRaw.name, `vdev-${vdevSort + 1}`, 80);
        let vdev = existingVdevs.find((v) => v.name.toLowerCase() === vName.toLowerCase());
        if (!vdev) {
          vdevSort += 1;
          const vId = run('INSERT INTO pool_vdevs(pool_id, name, layout, sort_order) VALUES(?, ?, ?, ?)', [
            pool.id,
            vName,
            pick(vRaw.layout, POOL_LAYOUTS, 'other'),
            vdevSort
          ]).id;
          vdev = { id: vId, name: vName };
          existingVdevs.push(vdev);
          summary.vdevs_created += 1;
        }
        vdevMap.set(vdevKey(name, vName), vdev.id);
      }
      if (!vdevMap.has(vdevKey(name, 'vdev-1'))) {
        const firstVdev = get<{ id: number; name: string }>(
          'SELECT id, name FROM pool_vdevs WHERE pool_id = ? ORDER BY sort_order, id LIMIT 1',
          [pool.id]
        );
        if (firstVdev) vdevMap.set(vdevKey(name, firstVdev.name), firstVdev.id);
      }
    }

    // --- Drives (merge into matching bays) ---
    for (const dRaw of drives) {
      const sectionName = str(dRaw.bay_section, '', 80);
      const face = pick(dRaw.bay_face, ['front', 'rear'] as const, 'front');
      const bayLabel = str(dRaw.bay_label, '', 60);
      const targetBayId = targetBays.get(bayKey(sectionName, face, bayLabel));
      if (!targetBayId) {
        summary.drives_skipped += 1;
        continue;
      }
      const occupied = get<{ id: number }>('SELECT id FROM drives WHERE bay_id = ? AND user_id = ?', [
        targetBayId,
        userId
      ]);
      if (occupied) {
        summary.drives_skipped += 1;
        continue;
      }
      let serial = str(dRaw.serial, '', 120).trim();
      if (serial) {
        const dupe = get<{ id: number }>('SELECT id FROM drives WHERE user_id = ? AND serial = ?', [userId, serial]);
        if (dupe) {
          summary.serial_conflicts += 1;
          if (clearSerials) serial = '';
          else {
            summary.drives_skipped += 1;
            continue;
          }
        }
      }
      const poolName = str(dRaw.pool_name, '', 120).toLowerCase();
      const mappedPool = poolName ? poolMap.get(poolName) ?? null : null;
      let mappedVdev: number | null = null;
      if (mappedPool != null) {
        mappedVdev = vdevMap.get(vdevKey(poolName, str(dRaw.vdev_name, '', 80))) ?? null;
        if (mappedVdev == null) {
          mappedVdev =
            get<{ id: number }>('SELECT id FROM pool_vdevs WHERE pool_id = ? ORDER BY sort_order, id LIMIT 1', [
              mappedPool
            ])?.id ?? null;
        }
      }
      run(
        `INSERT INTO drives(user_id, bay_id, pool_id, vdev_id, label, make, model, serial, capacity_gb, media, interface,
         form_factor, status, filesystem, role, notes) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          userId,
          targetBayId,
          mappedPool,
          mappedVdev,
          str(dRaw.label, '', 120),
          str(dRaw.make, '', 120),
          str(dRaw.model, '', 120),
          serial,
          int(dRaw.capacity_gb, 0, 0, 10_000_000),
          pick(dRaw.media, DRIVE_MEDIA, 'hdd'),
          str(dRaw.interface, '', 60),
          str(dRaw.form_factor, '', 40),
          pick(dRaw.status, DRIVE_STATUSES, 'healthy'),
          str(dRaw.filesystem, '', 60),
          str(dRaw.role, '', 200),
          str(dRaw.notes, '', 5000)
        ]
      );
      summary.drives_created += 1;
    }
  });

  return summary;
}
