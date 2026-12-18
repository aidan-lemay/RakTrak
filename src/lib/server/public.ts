import { all, get } from './db';
import type {
  Area,
  Bay,
  BaySection,
  Connection,
  Device,
  Drive,
  NetInterface,
  Pool,
  PoolVdev,
  Rack,
  Site,
  Template
} from '$lib/types';

interface ShareRow {
  id: number;
  user_id: number;
  resource_type: 'site' | 'rack' | 'device' | 'template';
  resource_id: number;
  token: string;
  show_notes: number;
  show_serials: number;
  expires_at: string | null;
  revoked_at: string | null;
  label: string;
}

type Row = Record<string, unknown>;

function inList(ids: number[]): string {
  return ids.map(() => '?').join(',');
}

function clean(rows: Row[], showNotes: boolean, showSerials: boolean): Row[] {
  return rows.map((row) => {
    const out: Row = { ...row };
    delete out.user_id;
    if (!showNotes) {
      if ('notes' in out) out.notes = '';
      if ('address' in out) out.address = '';
    }
    if (!showSerials && 'serial' in out) out.serial = '';
    return out;
  });
}

function stripDeep(value: unknown, showNotes: boolean, showSerials: boolean): unknown {
  if (Array.isArray(value)) return value.map((v) => stripDeep(v, showNotes, showSerials));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (!showNotes && (k === 'notes' || k === 'address')) continue;
      if (!showSerials && k === 'serial') continue;
      out[k] = stripDeep(v, showNotes, showSerials);
    }
    return out;
  }
  return value;
}

export function getPublicShare(token: string): Record<string, unknown> | null {
  const now = new Date().toISOString();
  const share = get<ShareRow>(
    `SELECT * FROM shares WHERE token = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)`,
    [token, now]
  );
  if (!share) return null;

  const owner = share.user_id;
  const showNotes = !!share.show_notes;
  const showSerials = !!share.show_serials;

  if (share.resource_type === 'template') {
    const tpl = get<Template & { payload: string }>(
      'SELECT * FROM templates WHERE id = ? AND user_id = ?',
      [share.resource_id, owner]
    );
    if (!tpl) return null;
    let payload: unknown = {};
    try {
      payload = JSON.parse(tpl.payload);
    } catch {
      payload = {};
    }
    return {
      type: 'template',
      title: tpl.name,
      subtitle: `${tpl.kind} template`,
      show_notes: showNotes,
      show_serials: showSerials,
      template: {
        kind: tpl.kind,
        name: tpl.name,
        description: tpl.description,
        payload: stripDeep(payload, showNotes, showSerials)
      }
    };
  }

  let racks: Rack[] = [];
  let devices: Device[] = [];
  let title = '';
  let subtitle = '';
  let placement: { rack: string; u_start: number; u_height: number } | null = null;

  if (share.resource_type === 'site') {
    const site = get<Site>('SELECT * FROM sites WHERE id = ? AND user_id = ?', [share.resource_id, owner]);
    if (!site) return null;
    title = site.name;
    subtitle = 'Site';
    racks = all<Rack>('SELECT * FROM racks WHERE user_id = ? AND site_id = ? ORDER BY sort_order, id', [owner, site.id]);
    devices = all<Device>('SELECT * FROM devices WHERE user_id = ? AND site_id = ? ORDER BY id', [owner, site.id]);
  } else if (share.resource_type === 'rack') {
    const rack = get<Rack>('SELECT * FROM racks WHERE id = ? AND user_id = ?', [share.resource_id, owner]);
    if (!rack) return null;
    const site = get<Site>('SELECT * FROM sites WHERE id = ? AND user_id = ?', [rack.site_id, owner]);
    racks = [rack];
    devices = all<Device>('SELECT * FROM devices WHERE user_id = ? AND rack_id = ? ORDER BY u_start, id', [owner, rack.id]);
    title = rack.name;
    subtitle = site?.name || 'Rack';
  } else if (share.resource_type === 'device') {
    const device = get<Device>('SELECT * FROM devices WHERE id = ? AND user_id = ?', [share.resource_id, owner]);
    if (!device) return null;
    const site = get<Site>('SELECT * FROM sites WHERE id = ? AND user_id = ?', [device.site_id, owner]);
    devices = [device];
    title = device.name;
    subtitle = [device.role, site?.name].filter(Boolean).join(' · ') || 'Device';
    if (device.rack_id != null) {
      const rack = get<Rack>('SELECT * FROM racks WHERE id = ? AND user_id = ?', [device.rack_id, owner]);
      if (rack) placement = { rack: rack.name, u_start: device.u_start ?? 1, u_height: device.u_height };
    }
  } else {
    return null;
  }

  const deviceIds = devices.map((d) => d.id);
  const siteIds = [...new Set(devices.map((d) => d.site_id).concat(racks.map((r) => r.site_id)))];
  const sites = siteIds.length
    ? all<Site>(`SELECT * FROM sites WHERE user_id = ? AND id IN (${inList(siteIds)})`, [owner, ...siteIds])
    : [];

  const interfaces: NetInterface[] = deviceIds.length
    ? all<NetInterface>(
        `SELECT * FROM interfaces WHERE device_id IN (${inList(deviceIds)}) ORDER BY sort_order, position, id`,
        deviceIds
      )
    : [];
  const scopeIfaceIds = new Set(interfaces.map((i) => i.id));

  const baySections: BaySection[] = deviceIds.length
    ? all<BaySection>(
        `SELECT * FROM bay_sections WHERE device_id IN (${inList(deviceIds)}) ORDER BY sort_order, id`,
        deviceIds
      )
    : [];
  const sectionIds = baySections.map((s) => s.id);
  const bays: Bay[] = sectionIds.length
    ? all<Bay>(`SELECT * FROM bays WHERE section_id IN (${inList(sectionIds)}) ORDER BY position, id`, sectionIds)
    : [];
  const bayIds = bays.map((b) => b.id);

  const pools: Pool[] = deviceIds.length
    ? all<Pool>(
        `SELECT * FROM pools WHERE user_id = ? AND owner_device_id IN (${inList(deviceIds)}) ORDER BY id`,
        [owner, ...deviceIds]
      )
    : [];
  const poolIds = pools.map((p) => p.id);
  const poolVdevs: PoolVdev[] = poolIds.length
    ? all<PoolVdev>(`SELECT * FROM pool_vdevs WHERE pool_id IN (${inList(poolIds)}) ORDER BY sort_order, id`, poolIds)
    : [];

  const driveRows: Drive[] = [];
  if (bayIds.length) {
    driveRows.push(
      ...all<Drive>(`SELECT * FROM drives WHERE user_id = ? AND bay_id IN (${inList(bayIds)}) ORDER BY id`, [
        owner,
        ...bayIds
      ])
    );
  }
  if (poolIds.length) {
    driveRows.push(
      ...all<Drive>(`SELECT * FROM drives WHERE user_id = ? AND pool_id IN (${inList(poolIds)}) ORDER BY id`, [
        owner,
        ...poolIds
      ])
    );
  }
  const areaRows: Area[] = [];
  if (share.resource_type === 'site') {
    for (const siteId of siteIds) {
      areaRows.push(
        ...all<Area>('SELECT * FROM areas WHERE user_id = ? AND site_id = ? ORDER BY sort_order, id', [owner, siteId])
      );
    }
  } else {
    const areaIds = new Set<number>();
    for (const r of racks) if (r.area_id != null) areaIds.add(r.area_id);
    for (const d of devices) if (d.area_id != null) areaIds.add(d.area_id);
    if (areaIds.size) {
      const ids = [...areaIds];
      areaRows.push(
        ...all<Area>(`SELECT * FROM areas WHERE user_id = ? AND id IN (${inList(ids)}) ORDER BY sort_order, id`, [
          owner,
          ...ids
        ])
      );
    }
  }
  const areas = [...new Map(areaRows.map((a) => [a.id, a])).values()];

  const areaIds = areas.map((a) => a.id);
  if (share.resource_type === 'site' && areaIds.length) {
    driveRows.push(
      ...all<Drive>(
        `SELECT * FROM drives WHERE user_id = ? AND bay_id IS NULL AND area_id IN (${inList(areaIds)}) ORDER BY id`,
        [owner, ...areaIds]
      )
    );
  }
  const drives = [...new Map(driveRows.map((d) => [d.id, d])).values()];

  const userConnections = all<Connection>('SELECT * FROM connections WHERE user_id = ? ORDER BY id', [owner]);
  const connections: Row[] = [];
  for (const c of userConnections) {
    const aIn = scopeIfaceIds.has(c.a_interface_id);
    const bIn = c.b_interface_id != null && scopeIfaceIds.has(c.b_interface_id);
    if (!aIn && !bIn) continue;
    const base: Row = {
      id: c.id,
      link_kind: c.link_kind,
      protocol: c.protocol,
      cable_type: c.cable_type,
      color: c.color,
      length_m: c.length_m,
      label: c.label,
      notes: showNotes ? c.notes : ''
    };
    if (aIn && c.b_interface_id == null) {
      connections.push({ ...base, a_interface_id: c.a_interface_id, b_interface_id: null, external_label: c.external_label });
    } else if (aIn && bIn) {
      connections.push({
        ...base,
        a_interface_id: c.a_interface_id,
        b_interface_id: c.b_interface_id,
        external_label: ''
      });
    } else {
      // One endpoint is inside scope, the other is outside: never reveal the peer.
      connections.push({
        id: c.id,
        a_interface_id: aIn ? c.a_interface_id : c.b_interface_id,
        b_interface_id: null,
        external_label: 'External',
        link_kind: c.link_kind,
        protocol: '',
        cable_type: '',
        color: '',
        length_m: null,
        label: '',
        notes: ''
      });
    }
  }

  return {
    type: share.resource_type,
    title,
    subtitle,
    show_notes: showNotes,
    show_serials: showSerials,
    placement,
    sites: clean(sites as unknown as Row[], showNotes, showSerials),
    areas: clean(areas as unknown as Row[], showNotes, showSerials),
    racks: clean(racks as unknown as Row[], showNotes, showSerials),
    devices: clean(devices as unknown as Row[], showNotes, showSerials),
    interfaces: clean(interfaces as unknown as Row[], showNotes, showSerials),
    connections,
    bay_sections: baySections as unknown as Row[],
    bays: bays as unknown as Row[],
    drives: clean(drives as unknown as Row[], showNotes, showSerials),
    pools: clean(pools as unknown as Row[], showNotes, showSerials),
    pool_vdevs: poolVdevs as unknown as Row[]
  };
}
