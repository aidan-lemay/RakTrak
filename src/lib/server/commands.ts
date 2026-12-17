import {
  allowSignup,
  changePassword,
  checkLoginRate,
  clearLoginFailures,
  completeSetup,
  createSession,
  deleteSession,
  login,
  noteLoginFailure,
  setSetting,
  signup,
  type User
} from './auth';
import { all, get, run, tx, type SqlParam } from './db';
import { CommandError } from './errors';
import { findConflict } from '$lib/rack';
import {
  DEVICE_CATEGORIES,
  DEVICE_STATUSES,
  LINK_KINDS,
  MOUNT_FACES,
  SITE_KINDS,
  type Bay,
  type BaySection,
  type Connection,
  type Device,
  type NetInterface,
  type Rack,
  type Site
} from '$lib/types';

export interface CommandContext {
  user: User | null;
  ip: string;
  sessionToken?: string;
}

export interface CommandResult {
  data?: unknown;
  session?: { token: string; expiresAt: string };
  clearSession?: boolean;
}

export function asInt(value: unknown, name: string, min = -1_000_000_000, max = 1_000_000_000): number {
  const n = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < min || n > max) {
    throw new CommandError(`Invalid ${name}`);
  }
  return n;
}

export function asOptionalInt(
  value: unknown,
  name: string,
  min = -1_000_000_000,
  max = 1_000_000_000
): number | null {
  if (value === null || value === undefined || value === '') return null;
  return asInt(value, name, min, max);
}

export function asStr(value: unknown, name: string, max = 500): string {
  if (typeof value !== 'string') throw new CommandError(`Invalid ${name}`);
  const s = value.trim();
  if (s.length > max) throw new CommandError(`${name} is too long`);
  return s;
}

export function asRequiredStr(value: unknown, name: string, max = 500): string {
  const s = asStr(value, name, max);
  if (!s) throw new CommandError(`${name} is required`);
  return s;
}

export function asEnum<T extends string>(
  value: unknown,
  name: string,
  allowed: readonly T[]
): T {
  const s = String(value ?? '');
  if (!allowed.includes(s as T)) throw new CommandError(`Invalid ${name}`);
  return s as T;
}

export function asBool(value: unknown): boolean {
  return value === true || value === 1 || value === '1' || value === 'true';
}

export function requireUser(ctx: CommandContext): User {
  if (!ctx.user) throw new CommandError('Sign in required', 401);
  return ctx.user;
}

function ownedSite(userId: number, id: number): Site {
  const row = get<Site>('SELECT * FROM sites WHERE id = ? AND user_id = ?', [id, userId]);
  if (!row) throw new CommandError('Site not found', 404);
  return row;
}

function ownedRack(userId: number, id: number): Rack {
  const row = get<Rack>('SELECT * FROM racks WHERE id = ? AND user_id = ?', [id, userId]);
  if (!row) throw new CommandError('Rack not found', 404);
  return row;
}

function ownedDevice(userId: number, id: number): Device {
  const row = get<Device>('SELECT * FROM devices WHERE id = ? AND user_id = ?', [id, userId]);
  if (!row) throw new CommandError('Device not found', 404);
  return row;
}

function ownedInterface(userId: number, id: number): NetInterface {
  const row = get<NetInterface>(
    `SELECT i.* FROM interfaces i JOIN devices d ON d.id = i.device_id
     WHERE i.id = ? AND d.user_id = ?`,
    [id, userId]
  );
  if (!row) throw new CommandError('Interface not found', 404);
  return row;
}

function ownedConnection(userId: number, id: number): Connection {
  const row = get<Connection>('SELECT * FROM connections WHERE id = ? AND user_id = ?', [id, userId]);
  if (!row) throw new CommandError('Connection not found', 404);
  return row;
}

function assertUniqueLabel(deviceId: number, label: string, excludeId?: number): void {
  const row = get<{ id: number }>(
    'SELECT id FROM interfaces WHERE device_id = ? AND lower(label) = lower(?) AND id <> ?',
    [deviceId, label, excludeId ?? 0]
  );
  if (row) throw new CommandError(`An interface labelled "${label}" already exists on this device`);
}

function readConnectionInput(
  userId: number,
  payload: Record<string, unknown>,
  excludeConnectionId: number | null
) {
  const aId = asInt(payload.a_interface_id, 'A interface');
  const a = ownedInterface(userId, aId);
  const bId = asOptionalInt(payload.b_interface_id, 'B interface');
  const externalLabel = asStr(payload.external_label ?? '', 'external label', 120);
  let b: NetInterface | null = null;
  if (bId != null) {
    if (bId === aId) throw new CommandError('A connection needs two different endpoints');
    b = ownedInterface(userId, bId);
  } else if (!externalLabel) {
    throw new CommandError('Pick a second interface or enter an external endpoint');
  }

  const linkKind = asEnum(payload.link_kind ?? 'cable', 'link type', LINK_KINDS);
  if (linkKind === 'cable' && (a.medium !== 'physical' || (b && b.medium !== 'physical'))) {
    throw new CommandError('Cable links need physical ports. Use a virtual link for virtual interfaces.');
  }

  const assertFree = (iface: NetInterface) => {
    if (iface.medium !== 'physical') return;
    const existing = get<{ id: number }>(
      `SELECT id FROM connections
       WHERE user_id = ? AND (a_interface_id = ? OR b_interface_id = ?) AND id <> ?`,
      [userId, iface.id, iface.id, excludeConnectionId ?? 0]
    );
    if (existing) throw new CommandError(`Port "${iface.label}" is already connected`);
  };
  assertFree(a);
  if (b) assertFree(b);

  let lengthM: number | null = null;
  if (linkKind === 'cable' && payload.length_m !== null && payload.length_m !== undefined && payload.length_m !== '') {
    const n = Number(payload.length_m);
    if (!Number.isFinite(n) || n < 0 || n > 10000) throw new CommandError('Invalid cable length');
    lengthM = n;
  }

  return {
    a_interface_id: aId,
    b_interface_id: bId,
    external_label: bId == null ? externalLabel : '',
    link_kind: linkKind,
    protocol: linkKind === 'virtual' ? asStr(payload.protocol ?? '', 'protocol', 60) : '',
    cable_type: linkKind === 'cable' ? asStr(payload.cable_type ?? '', 'cable type', 80) : '',
    color: linkKind === 'cable' ? asStr(payload.color ?? '', 'color', 40) : '',
    length_m: lengthM,
    label: asStr(payload.label ?? '', 'label', 120),
    notes: asStr(payload.notes ?? '', 'notes', 5000)
  };
}

function removeShares(resourceType: string, resourceId: number): void {
  run('DELETE FROM shares WHERE resource_type = ? AND resource_id = ?', [resourceType, resourceId]);
}

function assertPlacement(
  userId: number,
  device: { id: number; u_height: number; mount_face: string },
  rack: Rack,
  uStart: number
): void {
  if (uStart < 1 || uStart + device.u_height - 1 > rack.u_height) {
    throw new CommandError(`Device must fit within U1–U${rack.u_height}`);
  }
  const peers = all<Device>(
    'SELECT * FROM devices WHERE user_id = ? AND rack_id = ? AND id <> ?',
    [userId, rack.id, device.id]
  );
  const conflict = findConflict(peers, rack.id, uStart, device.u_height, device.mount_face, device.id);
  if (conflict) {
    const end = (conflict.u_start ?? 0) + conflict.u_height - 1;
    throw new CommandError(
      `Overlaps "${conflict.name}" at U${conflict.u_start}–U${end} (${conflict.mount_face} face)`
    );
  }
}

function nextSortOrder(table: 'sites' | 'racks', userId: number, column?: 'site_id', value?: number): number {
  const sql =
    column === 'site_id'
      ? `SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM racks WHERE user_id = ? AND site_id = ?`
      : `SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM ${table} WHERE user_id = ?`;
  const params: SqlParam[] = column === 'site_id' ? [userId, value ?? 0] : [userId];
  return get<{ n: number }>(sql, params)?.n ?? 1;
}

export function dispatch(
  action: string,
  payload: Record<string, unknown>,
  ctx: CommandContext
): CommandResult {
  switch (action) {
    case 'auth.login': {
      const email = String(payload.email ?? '').trim().toLowerCase();
      const key = `${ctx.ip}|${email}`;
      checkLoginRate(key);
      try {
        const user = login(payload.email, payload.password);
        clearLoginFailures(key);
        return { data: { user }, session: createSession(user.id) };
      } catch (err) {
        if (err instanceof CommandError && err.status === 401) noteLoginFailure(key);
        throw err;
      }
    }
    case 'auth.signup': {
      const user = signup(payload.email, payload.password);
      return { data: { user }, session: createSession(user.id) };
    }
    case 'setup.complete': {
      const user = completeSetup(payload.token, payload.email, payload.password);
      return { data: { user }, session: createSession(user.id) };
    }
    case 'auth.logout': {
      deleteSession(ctx.sessionToken);
      return { data: { ok: true }, clearSession: true };
    }
    case 'auth.changePassword': {
      const user = requireUser(ctx);
      changePassword(user.id, payload.current, payload.next, ctx.sessionToken);
      return { data: { ok: true } };
    }
    case 'settings.allowSignup': {
      const user = requireUser(ctx);
      if (!user.is_admin) throw new CommandError('Admin only', 403);
      setSetting('allow_signup', asBool(payload.allow) ? '1' : '0');
      return { data: { allow_signup: allowSignup() } };
    }

    // --- Sites ---
    case 'site.create': {
      const user = requireUser(ctx);
      const name = asRequiredStr(payload.name, 'Name', 120);
      const kind = asEnum(payload.kind ?? 'home', 'site kind', SITE_KINDS);
      const notes = asStr(payload.notes ?? '', 'notes', 5000);
      const id = run('INSERT INTO sites(user_id, name, kind, notes, sort_order) VALUES(?, ?, ?, ?, ?)', [
        user.id,
        name,
        kind,
        notes,
        nextSortOrder('sites', user.id)
      ]).id;
      return { data: { id } };
    }
    case 'site.update': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'site id');
      ownedSite(user.id, id);
      const name = asRequiredStr(payload.name, 'Name', 120);
      const kind = asEnum(payload.kind ?? 'home', 'site kind', SITE_KINDS);
      const notes = asStr(payload.notes ?? '', 'notes', 5000);
      run('UPDATE sites SET name = ?, kind = ?, notes = ? WHERE id = ? AND user_id = ?', [
        name,
        kind,
        notes,
        id,
        user.id
      ]);
      return { data: { id } };
    }
    case 'site.delete': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'site id');
      ownedSite(user.id, id);
      tx(() => {
        const rackIds = all<{ id: number }>('SELECT id FROM racks WHERE site_id = ? AND user_id = ?', [id, user.id]);
        const deviceIds = all<{ id: number }>('SELECT id FROM devices WHERE site_id = ? AND user_id = ?', [id, user.id]);
        for (const r of rackIds) removeShares('rack', r.id);
        for (const d of deviceIds) removeShares('device', d.id);
        removeShares('site', id);
        run('DELETE FROM sites WHERE id = ? AND user_id = ?', [id, user.id]);
      });
      return { data: { id } };
    }

    // --- Racks ---
    case 'rack.create': {
      const user = requireUser(ctx);
      const siteId = asInt(payload.site_id, 'site');
      ownedSite(user.id, siteId);
      const name = asRequiredStr(payload.name, 'Name', 120);
      const uHeight = asInt(payload.u_height, 'rack height', 1, 60);
      const notes = asStr(payload.notes ?? '', 'notes', 5000);
      const id = run(
        'INSERT INTO racks(user_id, site_id, name, u_height, notes, sort_order) VALUES(?, ?, ?, ?, ?, ?)',
        [user.id, siteId, name, uHeight, notes, nextSortOrder('racks', user.id, 'site_id', siteId)]
      ).id;
      return { data: { id } };
    }
    case 'rack.update': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'rack id');
      const rack = ownedRack(user.id, id);
      const name = asRequiredStr(payload.name, 'Name', 120);
      const uHeight = asInt(payload.u_height, 'rack height', 1, 60);
      const notes = asStr(payload.notes ?? '', 'notes', 5000);
      const top = get<{ top: number | null }>(
        'SELECT MAX(u_start + u_height - 1) AS top FROM devices WHERE rack_id = ? AND user_id = ?',
        [rack.id, user.id]
      )?.top;
      if (top && uHeight < top) {
        throw new CommandError(`Cannot shrink below U${top}: devices are mounted up to that height`);
      }
      run('UPDATE racks SET name = ?, u_height = ?, notes = ? WHERE id = ? AND user_id = ?', [
        name,
        uHeight,
        notes,
        id,
        user.id
      ]);
      return { data: { id } };
    }
    case 'rack.delete': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'rack id');
      ownedRack(user.id, id);
      tx(() => {
        run('UPDATE devices SET rack_id = NULL, u_start = NULL WHERE rack_id = ? AND user_id = ?', [id, user.id]);
        removeShares('rack', id);
        run('DELETE FROM racks WHERE id = ? AND user_id = ?', [id, user.id]);
      });
      return { data: { id } };
    }

    // --- Devices ---
    case 'device.create': {
      const user = requireUser(ctx);
      const rackId = asOptionalInt(payload.rack_id, 'rack');
      let siteId = asOptionalInt(payload.site_id, 'site');
      if (rackId != null) {
        const rack = ownedRack(user.id, rackId);
        siteId = rack.site_id;
      }
      if (siteId == null) throw new CommandError('Site is required');
      ownedSite(user.id, siteId);
      const name = asRequiredStr(payload.name, 'Name', 120);
      const role = asStr(payload.role ?? '', 'role', 120);
      const category = asEnum(payload.category ?? 'server', 'category', DEVICE_CATEGORIES);
      const make = asStr(payload.make ?? '', 'make', 120);
      const model = asStr(payload.model ?? '', 'model', 120);
      const uHeight = asInt(payload.u_height ?? 1, 'height', 1, 60);
      const mountFace = asEnum(payload.mount_face ?? 'both', 'mount face', MOUNT_FACES);
      const status = asEnum(payload.status ?? 'installed', 'status', DEVICE_STATUSES);
      const notes = asStr(payload.notes ?? '', 'notes', 5000);
      let uStart: number | null = null;
      if (rackId != null) {
        uStart = asInt(payload.u_start ?? 1, 'U position', 1, 60);
        const rack = ownedRack(user.id, rackId);
        assertPlacement(user.id, { id: 0, u_height: uHeight, mount_face: mountFace }, rack, uStart);
      }
      const id = run(
        `INSERT INTO devices(user_id, site_id, rack_id, u_start, u_height, mount_face, name, role, category, make, model, status, notes)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [user.id, siteId, rackId, uStart, uHeight, mountFace, name, role, category, make, model, status, notes]
      ).id;
      return { data: { id } };
    }
    case 'device.update': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'device id');
      const device = ownedDevice(user.id, id);
      const name = asRequiredStr(payload.name, 'Name', 120);
      const role = asStr(payload.role ?? '', 'role', 120);
      const category = asEnum(payload.category ?? device.category, 'category', DEVICE_CATEGORIES);
      const make = asStr(payload.make ?? '', 'make', 120);
      const model = asStr(payload.model ?? '', 'model', 120);
      const uHeight = asInt(payload.u_height ?? device.u_height, 'height', 1, 60);
      const mountFace = asEnum(payload.mount_face ?? device.mount_face, 'mount face', MOUNT_FACES);
      const status = asEnum(payload.status ?? device.status, 'status', DEVICE_STATUSES);
      const notes = asStr(payload.notes ?? '', 'notes', 5000);
      if (device.rack_id != null && device.u_start != null) {
        const rack = ownedRack(user.id, device.rack_id);
        assertPlacement(user.id, { id, u_height: uHeight, mount_face: mountFace }, rack, device.u_start);
      }
      run(
        `UPDATE devices SET name = ?, role = ?, category = ?, make = ?, model = ?, u_height = ?,
         mount_face = ?, status = ?, notes = ? WHERE id = ? AND user_id = ?`,
        [name, role, category, make, model, uHeight, mountFace, status, notes, id, user.id]
      );
      return { data: { id } };
    }
    case 'device.place': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'device id');
      const device = ownedDevice(user.id, id);
      const rackId = asInt(payload.rack_id, 'rack');
      const rack = ownedRack(user.id, rackId);
      const uStart = asInt(payload.u_start, 'U position', 1, 60);
      assertPlacement(user.id, device, rack, uStart);
      run('UPDATE devices SET rack_id = ?, u_start = ?, site_id = ? WHERE id = ? AND user_id = ?', [
        rackId,
        uStart,
        rack.site_id,
        id,
        user.id
      ]);
      return { data: { id } };
    }
    case 'device.unplace': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'device id');
      ownedDevice(user.id, id);
      run('UPDATE devices SET rack_id = NULL, u_start = NULL WHERE id = ? AND user_id = ?', [id, user.id]);
      return { data: { id } };
    }
    case 'device.duplicate': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'device id');
      const device = ownedDevice(user.id, id);
      const newId = tx(() => {
        const newDeviceId = run(
          `INSERT INTO devices(user_id, site_id, rack_id, u_start, u_height, mount_face, name, role, category, make, model, status, notes)
           VALUES(?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            user.id,
            device.site_id,
            device.u_height,
            device.mount_face,
            `${device.name} copy`,
            device.role,
            device.category,
            device.make,
            device.model,
            'spare',
            device.notes
          ]
        ).id;
        const interfaces = all<{ label: string; medium: string; kind: string; group_name: string; speed: string; face: string; position: number; notes: string; sort_order: number }>(
          'SELECT * FROM interfaces WHERE device_id = ? ORDER BY sort_order, id',
          [id]
        );
        for (const i of interfaces) {
          run(
            `INSERT INTO interfaces(device_id, label, medium, kind, group_name, speed, face, position, address, notes, sort_order)
             VALUES(?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?)`,
            [newDeviceId, i.label, i.medium, i.kind, i.group_name, i.speed, i.face, i.position, i.notes, i.sort_order]
          );
        }
        const sections = all<BaySection>('SELECT * FROM bay_sections WHERE device_id = ? ORDER BY sort_order, id', [id]);
        for (const s of sections) {
          const newSectionId = run(
            'INSERT INTO bay_sections(device_id, name, face, columns, sort_order, form_factor) VALUES(?, ?, ?, ?, ?, ?)',
            [newDeviceId, s.name, s.face, s.columns, s.sort_order, s.form_factor]
          ).id;
          const bays = all<Bay>('SELECT * FROM bays WHERE section_id = ? ORDER BY position, id', [s.id]);
          for (const b of bays) {
            run('INSERT INTO bays(section_id, label, position, form_factor) VALUES(?, ?, ?, ?)', [
              newSectionId,
              b.label,
              b.position,
              b.form_factor
            ]);
          }
        }
        return newDeviceId;
      });
      return { data: { id: newId } };
    }
    case 'device.delete': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'device id');
      ownedDevice(user.id, id);
      tx(() => {
        removeShares('device', id);
        run('DELETE FROM devices WHERE id = ? AND user_id = ?', [id, user.id]);
      });
      return { data: { id } };
    }

    // --- Interfaces ---
    case 'interface.create': {
      const user = requireUser(ctx);
      const deviceId = asInt(payload.device_id, 'device');
      ownedDevice(user.id, deviceId);
      const label = asRequiredStr(payload.label, 'label', 60);
      assertUniqueLabel(deviceId, label);
      const medium = asEnum(payload.medium ?? 'physical', 'medium', ['physical', 'virtual'] as const);
      const kind = asRequiredStr(payload.kind ?? (medium === 'virtual' ? 'wireguard' : 'rj45'), 'kind', 40);
      const groupName = asStr(payload.group_name ?? '', 'group', 80);
      const speed = asStr(payload.speed ?? '', 'speed', 40);
      const face = medium === 'physical' ? asEnum(payload.face ?? 'front', 'face', ['front', 'rear'] as const) : 'front';
      const position = medium === 'physical' ? asInt(payload.position ?? 0, 'position', 0, 999) : 0;
      const address = asStr(payload.address ?? '', 'address', 120);
      const notes = asStr(payload.notes ?? '', 'notes', 2000);
      const maxOrder = get<{ m: number | null }>('SELECT MAX(sort_order) AS m FROM interfaces WHERE device_id = ?', [deviceId])?.m ?? 0;
      const id = run(
        `INSERT INTO interfaces(device_id, label, medium, kind, group_name, speed, face, position, address, notes, sort_order)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [deviceId, label, medium, kind, groupName, speed, face, position, address, notes, maxOrder + 1]
      ).id;
      return { data: { id } };
    }
    case 'interface.bulkCreate': {
      const user = requireUser(ctx);
      const deviceId = asInt(payload.device_id, 'device');
      ownedDevice(user.id, deviceId);
      const prefix = asStr(payload.prefix ?? '', 'prefix', 40);
      const start = asInt(payload.start ?? 1, 'start number', 0, 9999);
      const count = asInt(payload.count ?? 1, 'count', 1, 96);
      const kind = asRequiredStr(payload.kind ?? 'rj45', 'port kind', 40);
      const speed = asStr(payload.speed ?? '', 'speed', 40);
      const face = asEnum(payload.face ?? 'front', 'face', ['front', 'rear'] as const);
      const groupName = asStr(payload.group_name ?? '', 'group', 80);
      const labels = Array.from({ length: count }, (_, i) => `${prefix}${start + i}`);
      const existing = all<{ label: string }>('SELECT label FROM interfaces WHERE device_id = ?', [deviceId]);
      const seen = new Set(existing.map((e) => e.label.toLowerCase()));
      for (const label of labels) {
        if (seen.has(label.toLowerCase())) {
          throw new CommandError(`An interface labelled "${label}" already exists on this device`);
        }
      }
      const maxOrder = get<{ m: number | null }>('SELECT MAX(sort_order) AS m FROM interfaces WHERE device_id = ?', [deviceId])?.m ?? 0;
      tx(() => {
        labels.forEach((label, i) => {
          run(
            `INSERT INTO interfaces(device_id, label, medium, kind, group_name, speed, face, position, address, notes, sort_order)
             VALUES(?, ?, 'physical', ?, ?, ?, ?, ?, '', '', ?)`,
            [deviceId, label, kind, groupName, speed, face, Math.min(999, start + i), maxOrder + i + 1]
          );
        });
      });
      return { data: { count } };
    }
    case 'interface.update': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'interface id');
      const iface = ownedInterface(user.id, id);
      const label = asRequiredStr(payload.label, 'label', 60);
      assertUniqueLabel(iface.device_id, label, id);
      const kind = asRequiredStr(payload.kind ?? iface.kind, 'kind', 40);
      const groupName = asStr(payload.group_name ?? '', 'group', 80);
      const speed = asStr(payload.speed ?? '', 'speed', 40);
      const address = asStr(payload.address ?? '', 'address', 120);
      const notes = asStr(payload.notes ?? '', 'notes', 2000);
      const face =
        iface.medium === 'physical'
          ? asEnum(payload.face ?? iface.face, 'face', ['front', 'rear'] as const)
          : 'front';
      const position =
        iface.medium === 'physical' ? asInt(payload.position ?? iface.position, 'position', 0, 999) : 0;
      run(
        `UPDATE interfaces SET label = ?, kind = ?, group_name = ?, speed = ?, face = ?, position = ?,
         address = ?, notes = ? WHERE id = ?`,
        [label, kind, groupName, speed, face, position, address, notes, id]
      );
      return { data: { id } };
    }
    case 'interface.delete': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'interface id');
      ownedInterface(user.id, id);
      run('DELETE FROM interfaces WHERE id = ?', [id]);
      return { data: { id } };
    }

    // --- Connections ---
    case 'connection.create': {
      const user = requireUser(ctx);
      const input = readConnectionInput(user.id, payload, null);
      const id = run(
        `INSERT INTO connections(user_id, a_interface_id, b_interface_id, external_label, link_kind, protocol,
         cable_type, color, length_m, label, notes) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          user.id,
          input.a_interface_id,
          input.b_interface_id,
          input.external_label,
          input.link_kind,
          input.protocol,
          input.cable_type,
          input.color,
          input.length_m,
          input.label,
          input.notes
        ]
      ).id;
      return { data: { id } };
    }
    case 'connection.update': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'connection id');
      ownedConnection(user.id, id);
      const input = readConnectionInput(user.id, payload, id);
      run(
        `UPDATE connections SET a_interface_id = ?, b_interface_id = ?, external_label = ?, link_kind = ?,
         protocol = ?, cable_type = ?, color = ?, length_m = ?, label = ?, notes = ? WHERE id = ? AND user_id = ?`,
        [
          input.a_interface_id,
          input.b_interface_id,
          input.external_label,
          input.link_kind,
          input.protocol,
          input.cable_type,
          input.color,
          input.length_m,
          input.label,
          input.notes,
          id,
          user.id
        ]
      );
      return { data: { id } };
    }
    case 'connection.delete': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'connection id');
      ownedConnection(user.id, id);
      run('DELETE FROM connections WHERE id = ? AND user_id = ?', [id, user.id]);
      return { data: { id } };
    }
    default:
      throw new CommandError(`Unknown action: ${action}`, 404);
  }
}
