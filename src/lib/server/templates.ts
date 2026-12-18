import { all, get, run, tx } from './db';
import { CommandError } from './errors';
import {
  DEVICE_CATEGORIES,
  DEVICE_STATUSES,
  LINK_KINDS,
  MOUNT_FACES,
  POOL_KINDS,
  POOL_LAYOUTS,
  type Bay,
  type BaySection,
  type Device,
  type NetInterface,
  type Pool,
  type PoolVdev,
  type Rack,
  type Template
} from '$lib/types';

type Rec = Record<string, unknown>;

function rec(value: unknown): Rec {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Rec) : {};
}

function arr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown, fallback = '', max = 5000): string {
  if (typeof value !== 'string') return fallback;
  const s = value.trim().slice(0, max);
  return s || fallback;
}

function num(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  const s = typeof value === 'string' ? value : '';
  return (allowed as readonly string[]).includes(s) ? (s as T) : fallback;
}

interface InterfaceSnapshot {
  label: string;
  medium: 'physical' | 'virtual';
  kind: string;
  group_name: string;
  speed: string;
  face: 'front' | 'rear';
  position: number;
  notes: string;
  pair_index: number | null;
}

interface BaySectionSnapshot {
  name: string;
  face: 'front' | 'rear';
  columns: number;
  sort_order: number;
  form_factor: string;
  bays: { label: string; position: number; form_factor: string }[];
}

interface DeviceSnapshot {
  name?: string;
  role: string;
  category: string;
  make: string;
  model: string;
  u_height: number;
  mount_face: 'front' | 'rear' | 'both';
  status?: string;
  u_start?: number;
  notes: string;
  interfaces: InterfaceSnapshot[];
  bay_sections: BaySectionSnapshot[];
}

function captureInterfaces(deviceId: number): InterfaceSnapshot[] {
  const rows = all<NetInterface>('SELECT * FROM interfaces WHERE device_id = ? ORDER BY sort_order, id', [deviceId]);
  const indexById = new Map(rows.map((i, idx) => [i.id, idx]));
  return rows.map((i) => ({
    label: i.label,
    medium: i.medium,
    kind: i.kind,
    group_name: i.group_name,
    speed: i.speed,
    face: i.face,
    position: i.position,
    notes: i.notes,
    pair_index: i.pair_id != null && indexById.has(i.pair_id) ? (indexById.get(i.pair_id) as number) : null
  }));
}

function captureBaySections(deviceId: number): BaySectionSnapshot[] {
  const sections = all<BaySection>('SELECT * FROM bay_sections WHERE device_id = ? ORDER BY sort_order, id', [deviceId]);
  return sections.map((s) => ({
    name: s.name,
    face: s.face,
    columns: s.columns,
    sort_order: s.sort_order,
    form_factor: s.form_factor,
    bays: all<Bay>('SELECT * FROM bays WHERE section_id = ? ORDER BY position, id', [s.id]).map((b) => ({
      label: b.label,
      position: b.position,
      form_factor: b.form_factor
    }))
  }));
}

function captureDevice(device: Device): DeviceSnapshot {
  return {
    role: device.role,
    category: device.category,
    make: device.make,
    model: device.model,
    u_height: device.u_height,
    mount_face: device.mount_face,
    notes: device.notes,
    interfaces: captureInterfaces(device.id),
    bay_sections: captureBaySections(device.id)
  };
}

export function captureTemplate(
  userId: number,
  kind: string,
  sourceId: number
): { kind: Template['kind']; name: string; payload: Rec } {
  if (kind === 'device') {
    const device = get<Device>('SELECT * FROM devices WHERE id = ? AND user_id = ?', [sourceId, userId]);
    if (!device) throw new CommandError('Device not found', 404);
    return { kind, name: device.name, payload: { ...captureDevice(device) } };
  }
  if (kind === 'rack') {
    const rack = get<Rack>('SELECT * FROM racks WHERE id = ? AND user_id = ?', [sourceId, userId]);
    if (!rack) throw new CommandError('Rack not found', 404);
    const devices = all<Device>(
      'SELECT * FROM devices WHERE user_id = ? AND rack_id = ? AND u_start IS NOT NULL ORDER BY u_start, id',
      [userId, rack.id]
    );
    const indexById = new Map(devices.map((d, i) => [d.id, i]));
    const interfaceRows = all<NetInterface>(
      `SELECT i.* FROM interfaces i JOIN devices d ON d.id = i.device_id
       WHERE d.user_id = ? AND d.rack_id = ? ORDER BY i.id`,
      [userId, rack.id]
    );
    const ifaceById = new Map(interfaceRows.map((i) => [i.id, i]));
    const conns = all<{
      a_interface_id: number;
      b_interface_id: number | null;
      link_kind: string;
      protocol: string;
      cable_type: string;
      color: string;
      length_m: number | null;
      label: string;
      notes: string;
    }>(
      `SELECT c.* FROM connections c WHERE c.user_id = ? ORDER BY c.id`,
      [userId]
    ).filter((c) => {
      if (c.b_interface_id == null) return false;
      const a = ifaceById.get(c.a_interface_id);
      const b = ifaceById.get(c.b_interface_id);
      return !!a && !!b && indexById.has(a.device_id) && indexById.has(b.device_id);
    });

    return {
      kind,
      name: rack.name,
      payload: {
        u_height: rack.u_height,
        notes: rack.notes,
        devices: devices.map((d) => ({
          ...captureDevice(d),
          name: d.name,
          status: d.status,
          u_start: d.u_start
        })),
        connections: conns.map((c) => {
          const a = ifaceById.get(c.a_interface_id)!;
          const b = ifaceById.get(c.b_interface_id!)!;
          return {
            a_device: indexById.get(a.device_id),
            a_label: a.label,
            a_face: a.face,
            b_device: indexById.get(b.device_id),
            b_label: b.label,
            b_face: b.face,
            link_kind: c.link_kind,
            protocol: c.protocol,
            cable_type: c.cable_type,
            color: c.color,
            length_m: c.length_m,
            label: c.label,
            notes: c.notes
          };
        })
      }
    };
  }
  if (kind === 'bay_section') {
    const section = get<BaySection>(
      `SELECT bs.* FROM bay_sections bs JOIN devices d ON d.id = bs.device_id
       WHERE bs.id = ? AND d.user_id = ?`,
      [sourceId, userId]
    );
    if (!section) throw new CommandError('Bay section not found', 404);
    const bays = all<Bay>('SELECT * FROM bays WHERE section_id = ? ORDER BY position, id', [section.id]);
    return {
      kind,
      name: section.name,
      payload: {
        name: section.name,
        face: section.face,
        columns: section.columns,
        form_factor: section.form_factor,
        bays: bays.map((b) => ({ label: b.label, position: b.position, form_factor: b.form_factor }))
      }
    };
  }
  if (kind === 'pool') {
    const pool = get<Pool>('SELECT * FROM pools WHERE id = ? AND user_id = ?', [sourceId, userId]);
    if (!pool) throw new CommandError('Pool not found', 404);
    const vdevs = all<PoolVdev>('SELECT * FROM pool_vdevs WHERE pool_id = ? ORDER BY sort_order, id', [pool.id]);
    return {
      kind,
      name: pool.name,
      payload: {
        kind: pool.kind,
        notes: pool.notes,
        vdevs: vdevs.map((v) => ({ name: v.name, layout: v.layout }))
      }
    };
  }
  throw new CommandError('Invalid template kind');
}

function readInterfaces(value: unknown): InterfaceSnapshot[] {
  const rawList = arr(value);
  return rawList.map((raw, i) => {
    const r = rec(raw);
    const pairIndex =
      r.pair_index == null || r.pair_index === ''
        ? null
        : num(r.pair_index, -1, 0, rawList.length - 1);
    return {
      label: text(r.label, `port${i + 1}`, 60),
      medium: r.medium === 'virtual' ? 'virtual' : 'physical',
      kind: text(r.kind, r.medium === 'virtual' ? 'other' : 'rj45', 40),
      group_name: text(r.group_name, '', 80),
      speed: text(r.speed, '', 40),
      face: r.face === 'rear' ? 'rear' : 'front',
      position: num(r.position, 0, 0, 999),
      notes: text(r.notes, '', 2000),
      pair_index: pairIndex != null && pairIndex !== i ? pairIndex : null
    };
  });
}

function readBaySections(value: unknown): BaySectionSnapshot[] {
  return arr(value).map((raw) => {
    const r = rec(raw);
    return {
      name: text(r.name, 'Drive bays', 80),
      face: r.face === 'rear' ? 'rear' : 'front',
      columns: num(r.columns, 4, 1, 48),
      sort_order: num(r.sort_order, 0, 0, 100000),
      form_factor: text(r.form_factor, '3.5"', 40),
      bays: arr(r.bays).map((b) => {
        const br = rec(b);
        return {
          label: text(br.label, 'Bay', 60),
          position: num(br.position, 0, 0, 9999),
          form_factor: text(br.form_factor, text(r.form_factor, '3.5"', 40), 40)
        };
      })
    };
  });
}

function insertBaySections(deviceId: number, sections: BaySectionSnapshot[]): void {
  let order =
    get<{ m: number | null }>('SELECT MAX(sort_order) AS m FROM bay_sections WHERE device_id = ?', [deviceId])?.m ?? 0;
  for (const s of sections) {
    order += 1;
    const sectionId = run(
      'INSERT INTO bay_sections(device_id, name, face, columns, sort_order, form_factor) VALUES(?, ?, ?, ?, ?, ?)',
      [deviceId, s.name, s.face, s.columns, order, s.form_factor]
    ).id;
    for (const b of s.bays) {
      run('INSERT INTO bays(section_id, label, position, form_factor) VALUES(?, ?, ?, ?)', [
        sectionId,
        b.label,
        b.position,
        b.form_factor
      ]);
    }
  }
}

function insertInterfaces(deviceId: number, list: InterfaceSnapshot[]): void {
  let order =
    get<{ m: number | null }>('SELECT MAX(sort_order) AS m FROM interfaces WHERE device_id = ?', [deviceId])?.m ?? 0;
  const seen = new Set<string>();
  const labels: string[] = [];
  const insertedIds: number[] = [];
  for (let idx = 0; idx < list.length; idx++) {
    const i = list[idx];
    let label: string;
    if (i.pair_index != null && labels[i.pair_index]) {
      label = labels[i.pair_index];
    } else {
      label = i.label;
      let n = 2;
      while (seen.has(label.toLowerCase())) label = `${i.label}-${n++}`;
      seen.add(label.toLowerCase());
    }
    labels[idx] = label;
    order += 1;
    const insertedId = run(
      `INSERT INTO interfaces(device_id, label, medium, kind, group_name, speed, face, position, address, notes, sort_order)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?)`,
      [
        deviceId,
        label,
        i.medium,
        i.kind,
        i.group_name,
        i.speed,
        i.medium === 'physical' ? i.face : 'front',
        i.medium === 'physical' ? i.position : 0,
        i.notes,
        order
      ]
    ).id;
    insertedIds[idx] = insertedId;
  }
  for (let idx = 0; idx < list.length; idx++) {
    const pairIndex = list[idx].pair_index;
    if (pairIndex != null && insertedIds[pairIndex]) {
      run('UPDATE interfaces SET pair_id = ? WHERE id = ?', [insertedIds[pairIndex], insertedIds[idx]]);
    }
  }
}

function insertDeviceFromSnapshot(
  userId: number,
  siteId: number,
  snapshot: Rec,
  name: string,
  statusFallback: string,
  placement?: { rack_id: number; u_start: number }
): number {
  const interfaces = readInterfaces(snapshot.interfaces);
  const sections = readBaySections(snapshot.bay_sections);
  const deviceId = run(
    `INSERT INTO devices(user_id, site_id, rack_id, u_start, u_height, mount_face, name, role, category, make, model, status, notes)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      userId,
      siteId,
      placement?.rack_id ?? null,
      placement?.u_start ?? null,
      num(snapshot.u_height, 1, 1, 60),
      pick(snapshot.mount_face, MOUNT_FACES, 'both'),
      name,
      text(snapshot.role, '', 120),
      pick(snapshot.category, DEVICE_CATEGORIES, 'server'),
      text(snapshot.make, '', 120),
      text(snapshot.model, '', 120),
      pick(snapshot.status, DEVICE_STATUSES, statusFallback as (typeof DEVICE_STATUSES)[number]),
      text(snapshot.notes, '', 5000)
    ]
  ).id;
  insertInterfaces(deviceId, interfaces);
  insertBaySections(deviceId, sections);
  return deviceId;
}

export interface InstantiateTarget {
  site_id?: unknown;
  device_id?: unknown;
  owner_device_id?: unknown;
  name?: unknown;
}

function ownedSiteId(userId: number, raw: unknown): number {
  const id = num(raw, 0, 0, 1_000_000_000);
  if (!id || !get('SELECT id FROM sites WHERE id = ? AND user_id = ?', [id, userId])) {
    throw new CommandError('Pick a site', 400);
  }
  return id;
}

function ownedDeviceId(userId: number, raw: unknown, label: string): number {
  const id = num(raw, 0, 0, 1_000_000_000);
  if (!id || !get('SELECT id FROM devices WHERE id = ? AND user_id = ?', [id, userId])) {
    throw new CommandError(`Pick a ${label}`, 400);
  }
  return id;
}

export function instantiateTemplate(
  userId: number,
  template: Template,
  target: InstantiateTarget
): { id: number; kind: string } {
  const payload = rec(template.payload);
  const nameOverride = text(target.name, '', 120);

  if (template.kind === 'device') {
    const siteId = ownedSiteId(userId, target.site_id);
    const id = tx(() =>
      insertDeviceFromSnapshot(userId, siteId, payload, nameOverride || template.name, 'spare')
    );
    return { id, kind: 'device' };
  }

  if (template.kind === 'bay_section') {
    const deviceId = ownedDeviceId(userId, target.device_id, 'target device');
    const sections = readBaySections([
      {
        name: payload.name ?? template.name,
        face: payload.face,
        columns: payload.columns,
        form_factor: payload.form_factor,
        bays: payload.bays
      }
    ]);
    const id = tx(() => {
      insertBaySections(deviceId, sections);
      return deviceId;
    });
    return { id, kind: 'bay_section' };
  }

  if (template.kind === 'pool') {
    const ownerId = ownedDeviceId(userId, target.owner_device_id, 'owner device');
    const rawVdevs = arr(payload.vdevs);
    const vdevs = (rawVdevs.length ? rawVdevs : [{ name: 'vdev-1', layout: 'other' }]).map((raw, idx) => {
      const r = rec(raw);
      return {
        name: text(r.name, `vdev-${idx + 1}`, 80),
        layout: pick(r.layout, POOL_LAYOUTS, 'other')
      };
    });
    const id = tx(() => {
      const poolId = run(
        `INSERT INTO pools(user_id, owner_device_id, name, kind, usable_capacity_gb, health, notes)
         VALUES(?, ?, ?, ?, 0, 'unknown', ?)`,
        [
          userId,
          ownerId,
          nameOverride || template.name,
          pick(payload.kind, POOL_KINDS, 'zfs'),
          text(payload.notes, '', 5000)
        ]
      ).id;
      vdevs.forEach((v, i) => {
        run('INSERT INTO pool_vdevs(pool_id, name, layout, sort_order) VALUES(?, ?, ?, ?)', [
          poolId,
          v.name,
          v.layout,
          i + 1
        ]);
      });
      return poolId;
    });
    return { id, kind: 'pool' };
  }

  if (template.kind === 'rack') {
    const siteId = ownedSiteId(userId, target.site_id);
    const uHeight = num(payload.u_height, 12, 1, 60);
    const snapshots = arr(payload.devices).map(rec);
    const connectionInputs = arr(payload.connections).map(rec);
    const rackId = tx(() => {
      const order =
        get<{ m: number | null }>(
          'SELECT MAX(sort_order) AS m FROM racks WHERE user_id = ? AND site_id = ?',
          [userId, siteId]
        )?.m ?? 0;
      const rId = run(
        'INSERT INTO racks(user_id, site_id, name, u_height, notes, sort_order) VALUES(?, ?, ?, ?, ?, ?)',
        [userId, siteId, nameOverride || template.name, uHeight, text(payload.notes, '', 5000), order + 1]
      ).id;

      const createdDeviceIds: number[] = [];
      const ifaceIdsByDevice: Map<string, number>[] = [];
      const exactIfacesByDevice: Map<string, number>[] = [];
      snapshots.forEach((snap, idx) => {
        const h = num(snap.u_height, 1, 1, 60);
        const start = Math.min(num(snap.u_start, 1, 1, uHeight), Math.max(1, uHeight - h + 1));
        const dId = insertDeviceFromSnapshot(
          userId,
          siteId,
          snap,
          text(snap.name, `Device ${idx + 1}`, 120),
          'installed',
          { rack_id: rId, u_start: start }
        );
        createdDeviceIds.push(dId);
        const map = new Map<string, number>();
        const exact = new Map<string, number>();
        for (const iface of all<NetInterface>('SELECT * FROM interfaces WHERE device_id = ?', [dId])) {
          map.set(iface.label.toLowerCase(), iface.id);
          exact.set(`${iface.label.toLowerCase()}|${iface.face}`, iface.id);
        }
        ifaceIdsByDevice.push(map);
        exactIfacesByDevice.push(exact);
      });

      for (const c of connectionInputs) {
        const aIdx = num(c.a_device, -1, -1, 100000);
        const bIdx = num(c.b_device, -1, -1, 100000);
        if (aIdx < 0 || bIdx < 0 || aIdx >= createdDeviceIds.length || bIdx >= createdDeviceIds.length) continue;
        const aKey = text(c.a_label, '', 60).toLowerCase();
        const bKey = text(c.b_label, '', 60).toLowerCase();
        const aFace = text(c.a_face, '', 20).toLowerCase();
        const bFace = text(c.b_face, '', 20).toLowerCase();
        const aIface =
          (aFace && exactIfacesByDevice[aIdx].get(`${aKey}|${aFace}`)) ||
          ifaceIdsByDevice[aIdx].get(aKey);
        const bIface =
          (bFace && exactIfacesByDevice[bIdx].get(`${bKey}|${bFace}`)) ||
          ifaceIdsByDevice[bIdx].get(bKey);
        if (!aIface || !bIface || aIface === bIface) continue;
        const linkKind = pick(c.link_kind, LINK_KINDS, 'cable');
        const length = c.length_m == null || c.length_m === '' ? null : num(c.length_m, 0, 0, 10000);
        run(
          `INSERT INTO connections(user_id, a_interface_id, b_interface_id, external_label, link_kind, protocol,
           cable_type, color, length_m, label, notes) VALUES(?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?)`,
          [
            userId,
            aIface,
            bIface,
            linkKind,
            linkKind === 'virtual' ? text(c.protocol, '', 60) : '',
            linkKind === 'cable' ? text(c.cable_type, '', 80) : '',
            linkKind === 'cable' ? text(c.color, '', 40) : '',
            linkKind === 'cable' ? length : null,
            text(c.label, '', 120),
            text(c.notes, '', 5000)
          ]
        );
      }
      return rId;
    });
    return { id: rackId, kind: 'rack' };
  }

  throw new CommandError('Invalid template kind');
}

