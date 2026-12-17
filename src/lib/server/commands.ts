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
  MOUNT_FACES,
  SITE_KINDS,
  type Bay,
  type BaySection,
  type Device,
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
    default:
      throw new CommandError(`Unknown action: ${action}`, 404);
  }
}
