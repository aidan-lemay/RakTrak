import crypto from 'node:crypto';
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
import { computeCascadePlacement, findConflict, findFreeU } from '$lib/rack';
import { captureTemplate, instantiateTemplate } from './templates';
import { importBackup } from './backup';
import { loadSample } from './sample';
import { exportDeviceConfig, importDeviceConfig } from './config';
import {
  AREA_KINDS,
  DEVICE_CATEGORIES,
  DEVICE_STATUSES,
  DRIVE_MEDIA,
  DRIVE_STATUSES,
  LINK_KINDS,
  MOUNT_FACES,
  POOL_HEALTH,
  POOL_KINDS,
  POOL_LAYOUTS,
  SITE_KINDS,
  type Area,
  type Bay,
  type BaySection,
  type Connection,
  type Device,
  type Drive,
  type NetInterface,
  type Pool,
  type PoolVdev,
  type Rack,
  type Share,
  type Site,
  type Template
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

function ownedArea(userId: number, id: number): Area {
  const row = get<Area>('SELECT * FROM areas WHERE id = ? AND user_id = ?', [id, userId]);
  if (!row) throw new CommandError('Area not found', 404);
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

function assertUniqueLabel(deviceId: number, label: string, excludeIds: number[] = []): void {
  const ids = excludeIds.length ? excludeIds : [0];
  const placeholders = ids.map(() => '?').join(',');
  const row = get<{ id: number }>(
    `SELECT id FROM interfaces WHERE device_id = ? AND lower(label) = lower(?) AND id NOT IN (${placeholders})`,
    [deviceId, label, ...ids]
  );
  if (row) throw new CommandError(`An interface labelled "${label}" already exists on this device`);
}

function readPassthroughPair(payload: Record<string, unknown>): boolean {
  return asBool(payload.passthrough);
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

function ownedBaySection(userId: number, id: number): BaySection {
  const row = get<BaySection>(
    `SELECT bs.* FROM bay_sections bs JOIN devices d ON d.id = bs.device_id
     WHERE bs.id = ? AND d.user_id = ?`,
    [id, userId]
  );
  if (!row) throw new CommandError('Bay section not found', 404);
  return row;
}

function bayLocation(userId: number, bayId: number): { bay_id: number; section_id: number; device_id: number; site_id: number; label: string } {
  const row = get<{ bay_id: number; section_id: number; device_id: number; site_id: number; label: string }>(
    `SELECT b.id AS bay_id, b.label, bs.id AS section_id, bs.device_id, d.site_id
     FROM bays b JOIN bay_sections bs ON bs.id = b.section_id JOIN devices d ON d.id = bs.device_id
     WHERE b.id = ? AND d.user_id = ?`,
    [bayId, userId]
  );
  if (!row) throw new CommandError('Bay not found', 404);
  return row;
}

function ownedPool(userId: number, id: number): Pool {
  const row = get<Pool>('SELECT * FROM pools WHERE id = ? AND user_id = ?', [id, userId]);
  if (!row) throw new CommandError('Pool not found', 404);
  return row;
}

function ownedDrive(userId: number, id: number): Drive {
  const row = get<Drive>('SELECT * FROM drives WHERE id = ? AND user_id = ?', [id, userId]);
  if (!row) throw new CommandError('Drive not found', 404);
  return row;
}

function ownedShare(userId: number, id: number): Share {
  const row = get<Share>('SELECT * FROM shares WHERE id = ? AND user_id = ?', [id, userId]);
  if (!row) throw new CommandError('Share not found', 404);
  return row;
}

function assertShareResource(userId: number, type: string, id: number): void {
  const tables: Record<string, string> = { site: 'sites', rack: 'racks', device: 'devices', template: 'templates' };
  const table = tables[type];
  if (!table || !get(`SELECT id FROM ${table} WHERE id = ? AND user_id = ?`, [id, userId])) {
    throw new CommandError('Shared item not found', 404);
  }
}

function normalizeExpiry(raw: unknown): string | null {
  if (raw == null || raw === '') return null;
  const s = String(raw).trim();
  if (!s) return null;
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T23:59:59.999Z` : s;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) throw new CommandError('Invalid expiry date');
  if (d.getTime() < Date.now() - 24 * 60 * 60 * 1000) throw new CommandError('Expiry date must be in the future');
  return d.toISOString();
}

function newShareToken(): string {
  return crypto.randomBytes(18).toString('base64url');
}

function ownedTemplate(userId: number, id: number): Template {
  const row = get<Omit<Template, 'payload'> & { payload: string }>(
    'SELECT * FROM templates WHERE id = ? AND user_id = ?',
    [id, userId]
  );
  if (!row) throw new CommandError('Template not found', 404);
  let payload: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(row.payload);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) payload = parsed as Record<string, unknown>;
  } catch {
    payload = {};
  }
  return { ...row, payload };
}

function deviceSite(userId: number, deviceId: number): number {
  const row = get<{ site_id: number }>('SELECT site_id FROM devices WHERE id = ? AND user_id = ?', [deviceId, userId]);
  if (!row) throw new CommandError('Device not found', 404);
  return row.site_id;
}

function readVdevInputs(raw: unknown): { id: number | null; name: string; layout: string }[] {
  if (raw == null) return [{ id: null, name: 'vdev-1', layout: 'other' }];
  if (!Array.isArray(raw)) throw new CommandError('Vdevs must be a list');
  if (raw.length === 0) throw new CommandError('A pool needs at least one vdev');
  const seenIds = new Set<number>();
  return raw.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new CommandError('Invalid vdev entry');
    }
    const r = item as Record<string, unknown>;
    const id = asOptionalInt(r.id, 'vdev id');
    if (id != null) {
      if (seenIds.has(id)) throw new CommandError('Duplicate vdev');
      seenIds.add(id);
    }
    let rawName = typeof r.name === 'string' ? r.name.trim().slice(0, 80) : '';
    if (!rawName) rawName = `vdev-${idx + 1}`;
    return {
      id,
      name: rawName,
      layout: asEnum(r.layout ?? 'other', 'vdev layout', POOL_LAYOUTS)
    };
  });
}

function resolveVdevId(
  poolId: number | null,
  rawValue: unknown,
  existing: Drive | null
): number | null {
  if (poolId == null) return null;
  let vdevId = asOptionalInt(rawValue, 'vdev');
  if (vdevId == null && existing && existing.pool_id === poolId && existing.vdev_id != null) {
    vdevId = existing.vdev_id;
  }
  if (vdevId == null) {
    const first = get<{ id: number }>(
      'SELECT id FROM pool_vdevs WHERE pool_id = ? ORDER BY sort_order, id LIMIT 1',
      [poolId]
    );
    if (!first) throw new CommandError('Pool has no vdevs');
    vdevId = first.id;
  }
  const vdev = get<{ id: number }>('SELECT id FROM pool_vdevs WHERE id = ? AND pool_id = ?', [vdevId, poolId]);
  if (!vdev) throw new CommandError('Vdev does not belong to this pool');
  return vdevId;
}

function readDriveInput(
  userId: number,
  payload: Record<string, unknown>,
  existing: Drive | null
): {
  bay_id: number | null;
  area_id: number | null;
  pool_id: number | null;
  vdev_id: number | null;
  label: string;
  make: string;
  model: string;
  serial: string;
  capacity_gb: number;
  media: string;
  interface: string;
  form_factor: string;
  status: string;
  filesystem: string;
  role: string;
  notes: string;
} {
  const bayId = asOptionalInt(payload.bay_id, 'bay');
  const poolId = asOptionalInt(payload.pool_id, 'pool');
  const vdevId = resolveVdevId(poolId, payload.vdev_id, existing);
  let areaId: number | null = null;
  if (bayId == null) {
    const rawArea = payload.area_id !== undefined ? payload.area_id : existing?.area_id;
    areaId = asOptionalInt(rawArea, 'area');
    if (areaId != null) ownedArea(userId, areaId);
  }
  let baySite: number | null = null;
  if (bayId != null) baySite = bayLocation(userId, bayId).site_id;
  let poolSite: number | null = null;
  if (poolId != null) {
    const pool = ownedPool(userId, poolId);
    poolSite = deviceSite(userId, pool.owner_device_id);
  }
  if (poolId != null) {
    const preservingMissing =
      existing != null && existing.pool_id === poolId && existing.bay_id == null && bayId == null;
    if (bayId == null && !preservingMissing) {
      throw new CommandError('Pool members must be installed in a bay. Pull a drive to mark it missing while keeping pool membership.');
    }
    if (bayId != null && baySite != null && poolSite != null && baySite !== poolSite) {
      throw new CommandError("Pool members must be on the same site as the pool's owner device");
    }
  }
  const serial = asStr(payload.serial ?? '', 'serial', 120);
  if (serial) {
    const dupe = get<{ id: number }>('SELECT id FROM drives WHERE user_id = ? AND serial = ? AND id <> ?', [
      userId,
      serial,
      existing?.id ?? 0
    ]);
    if (dupe) throw new CommandError(`A drive with serial "${serial}" already exists`);
  }
  return {
    bay_id: bayId,
    area_id: areaId,
    pool_id: poolId,
    vdev_id: vdevId,
    label: asStr(payload.label ?? '', 'label', 120),
    make: asStr(payload.make ?? '', 'make', 120),
    model: asStr(payload.model ?? '', 'model', 120),
    serial,
    capacity_gb: asInt(payload.capacity_gb ?? 0, 'capacity', 0, 1_000_000),
    media: asEnum(payload.media ?? 'hdd', 'media', DRIVE_MEDIA),
    interface: asStr(payload.interface ?? '', 'interface', 60),
    form_factor: asStr(payload.form_factor ?? '', 'form factor', 40),
    status: asEnum(payload.status ?? 'healthy', 'status', DRIVE_STATUSES),
    filesystem: asStr(payload.filesystem ?? '', 'filesystem', 60),
    role: asStr(payload.role ?? '', 'role', 200),
    notes: asStr(payload.notes ?? '', 'notes', 5000)
  };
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

function nextSortOrder(table: 'sites' | 'racks' | 'areas', userId: number, column?: 'site_id', value?: number): number {
  const sql =
    column === 'site_id'
      ? `SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM ${table} WHERE user_id = ? AND site_id = ?`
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

    // --- Areas ---
    case 'area.create': {
      const user = requireUser(ctx);
      const siteId = asInt(payload.site_id, 'site');
      ownedSite(user.id, siteId);
      const name = asRequiredStr(payload.name, 'Name', 120);
      const kind = asEnum(payload.kind ?? 'zone', 'area kind', AREA_KINDS);
      const color = asStr(payload.color ?? '', 'color', 40);
      const notes = asStr(payload.notes ?? '', 'notes', 2000);
      const duplicate = get<{ id: number }>(
        'SELECT id FROM areas WHERE site_id = ? AND user_id = ? AND lower(name) = lower(?)',
        [siteId, user.id, name]
      );
      if (duplicate) throw new CommandError(`An area named "${name}" already exists at this site`);
      const count = get<{ n: number }>('SELECT COUNT(*) AS n FROM areas WHERE site_id = ?', [siteId])?.n ?? 0;
      const id = run(
        `INSERT INTO areas(user_id, site_id, name, kind, color, notes, sort_order, x, y, w, h)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, 320, 220)`,
        [
          user.id,
          siteId,
          name,
          kind,
          color,
          notes,
          nextSortOrder('areas', user.id, 'site_id', siteId),
          24 + (count % 3) * 352,
          24 + Math.floor(count / 3) * 252
        ]
      ).id;
      return { data: { id } };
    }
    case 'area.update': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'area id');
      const area = ownedArea(user.id, id);
      const name = asRequiredStr(payload.name ?? area.name, 'Name', 120);
      const kind = asEnum(payload.kind ?? area.kind, 'area kind', AREA_KINDS);
      const color = asStr(payload.color ?? area.color, 'color', 40);
      const notes = asStr(payload.notes ?? area.notes, 'notes', 2000);
      const duplicate = get<{ id: number }>(
        'SELECT id FROM areas WHERE site_id = ? AND user_id = ? AND lower(name) = lower(?) AND id <> ?',
        [area.site_id, user.id, name, id]
      );
      if (duplicate) throw new CommandError(`An area named "${name}" already exists at this site`);
      run('UPDATE areas SET name = ?, kind = ?, color = ?, notes = ? WHERE id = ? AND user_id = ?', [
        name,
        kind,
        color,
        notes,
        id,
        user.id
      ]);
      return { data: { id } };
    }
    case 'area.layout': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'area id');
      ownedArea(user.id, id);
      const num = (value: unknown, name: string, min: number, max: number) => {
        const n = Number(value);
        if (!Number.isFinite(n) || n < min || n > max) throw new CommandError(`Invalid area ${name}`);
        return Math.round(n);
      };
      const x = num(payload.x, 'x', 0, 10000);
      const y = num(payload.y, 'y', 0, 10000);
      const w = num(payload.w, 'width', 220, 2000);
      const h = num(payload.h, 'height', 140, 2000);
      run('UPDATE areas SET x = ?, y = ?, w = ?, h = ? WHERE id = ? AND user_id = ?', [x, y, w, h, id, user.id]);
      return { data: { id } };
    }
    case 'area.delete': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'area id');
      ownedArea(user.id, id);
      tx(() => {
        run('UPDATE racks SET area_id = NULL WHERE area_id = ? AND user_id = ?', [id, user.id]);
        run('UPDATE devices SET area_id = NULL WHERE area_id = ? AND user_id = ?', [id, user.id]);
        run('UPDATE drives SET area_id = NULL WHERE area_id = ? AND user_id = ?', [id, user.id]);
        run('DELETE FROM areas WHERE id = ? AND user_id = ?', [id, user.id]);
      });
      return { data: { id } };
    }
    case 'rack.setArea': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'rack id');
      const rack = ownedRack(user.id, id);
      const areaId = asOptionalInt(payload.area_id, 'area');
      if (areaId != null) {
        const area = ownedArea(user.id, areaId);
        if (area.site_id !== rack.site_id) throw new CommandError('Area belongs to a different site');
      }
      run('UPDATE racks SET area_id = ? WHERE id = ? AND user_id = ?', [areaId, id, user.id]);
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
      const areaId = asOptionalInt(payload.area_id, 'area');
      if (areaId != null && ownedArea(user.id, areaId).site_id !== siteId) {
        throw new CommandError('Area belongs to a different site');
      }
      const id = run(
        'INSERT INTO racks(user_id, site_id, area_id, name, u_height, notes, sort_order) VALUES(?, ?, ?, ?, ?, ?, ?)',
        [user.id, siteId, areaId, name, uHeight, notes, nextSortOrder('racks', user.id, 'site_id', siteId)]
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
      let areaId = rack.area_id;
      if (payload.area_id !== undefined) {
        areaId = asOptionalInt(payload.area_id, 'area');
        if (areaId != null && ownedArea(user.id, areaId).site_id !== rack.site_id) {
          throw new CommandError('Area belongs to a different site');
        }
      }
      const top = get<{ top: number | null }>(
        'SELECT MAX(u_start + u_height - 1) AS top FROM devices WHERE rack_id = ? AND user_id = ?',
        [rack.id, user.id]
      )?.top;
      if (top && uHeight < top) {
        throw new CommandError(`Cannot shrink below U${top}: devices are mounted up to that height`);
      }
      run('UPDATE racks SET area_id = ?, name = ?, u_height = ?, notes = ? WHERE id = ? AND user_id = ?', [
        areaId,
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
      let areaId: number | null = null;
      if (rackId == null) {
        areaId = asOptionalInt(payload.area_id, 'area');
        if (areaId != null && ownedArea(user.id, areaId).site_id !== siteId) {
          throw new CommandError('Area belongs to a different site');
        }
      }
      let uStart: number | null = null;
      if (rackId != null) {
        uStart = asInt(payload.u_start ?? 1, 'U position', 1, 60);
        const rack = ownedRack(user.id, rackId);
        assertPlacement(user.id, { id: 0, u_height: uHeight, mount_face: mountFace }, rack, uStart);
      }
      const id = run(
        `INSERT INTO devices(user_id, site_id, rack_id, area_id, u_start, u_height, mount_face, name, role, category, make, model, status, notes)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [user.id, siteId, rackId, areaId, uStart, uHeight, mountFace, name, role, category, make, model, status, notes]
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
      let areaId: number | null = device.rack_id == null ? device.area_id : null;
      if (device.rack_id == null && payload.area_id !== undefined) {
        areaId = asOptionalInt(payload.area_id, 'area');
        if (areaId != null && ownedArea(user.id, areaId).site_id !== device.site_id) {
          throw new CommandError('Area belongs to a different site');
        }
      }
      if (device.rack_id != null && device.u_start != null) {
        const rack = ownedRack(user.id, device.rack_id);
        assertPlacement(user.id, { id, u_height: uHeight, mount_face: mountFace }, rack, device.u_start);
      }
      run(
        `UPDATE devices SET name = ?, role = ?, category = ?, make = ?, model = ?, u_height = ?,
         mount_face = ?, status = ?, notes = ?, area_id = ? WHERE id = ? AND user_id = ?`,
        [name, role, category, make, model, uHeight, mountFace, status, notes, areaId, id, user.id]
      );
      return { data: { id } };
    }
    case 'device.setArea': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'device id');
      const device = ownedDevice(user.id, id);
      if (device.rack_id != null) throw new CommandError('Unrack the device before assigning it to an area');
      const areaId = asOptionalInt(payload.area_id, 'area');
      if (areaId != null && ownedArea(user.id, areaId).site_id !== device.site_id) {
        throw new CommandError('Area belongs to a different site');
      }
      run('UPDATE devices SET area_id = ? WHERE id = ? AND user_id = ?', [areaId, id, user.id]);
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
      run('UPDATE devices SET rack_id = ?, u_start = ?, site_id = ?, area_id = NULL WHERE id = ? AND user_id = ?', [
        rackId,
        uStart,
        rack.site_id,
        id,
        user.id
      ]);
      return { data: { id } };
    }
    case 'device.placeCascade': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'device id');
      const device = ownedDevice(user.id, id);
      const rackId = asInt(payload.rack_id, 'rack');
      const rack = ownedRack(user.id, rackId);
      const uStart = asInt(payload.u_start, 'U position', 1, 60);
      const devices = all<Device>('SELECT * FROM devices WHERE user_id = ? AND rack_id = ?', [user.id, rackId]);
      const result = computeCascadePlacement(devices, rackId, device, uStart, rack.u_height);
      if (!result.ok) throw new CommandError(result.reason);
      tx(() => {
        for (const move of result.moves) {
          run('UPDATE devices SET u_start = ? WHERE id = ? AND rack_id = ? AND user_id = ?', [
            move.u_start,
            move.id,
            rackId,
            user.id
          ]);
        }
        run('UPDATE devices SET rack_id = ?, u_start = ?, site_id = ?, area_id = NULL WHERE id = ? AND user_id = ?', [
          rackId,
          uStart,
          rack.site_id,
          id,
          user.id
        ]);
      });
      return { data: { id, moved: result.moves } };
    }
    case 'device.unplace': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'device id');
      const device = ownedDevice(user.id, id);
      let areaId = device.area_id;
      if (device.rack_id != null) {
        const rack = ownedRack(user.id, device.rack_id);
        areaId = rack.area_id;
      }
      run(
        'UPDATE devices SET rack_id = NULL, u_start = NULL, area_id = ? WHERE id = ? AND user_id = ?',
        [areaId, id, user.id]
      );
      return { data: { id } };
    }
    case 'spacer.create': {
      const user = requireUser(ctx);
      const rackId = asInt(payload.rack_id, 'rack');
      const rack = ownedRack(user.id, rackId);
      const uHeight = asInt(payload.u_height ?? 1, 'height', 1, 60);
      const mountFace = asEnum(payload.mount_face ?? 'front', 'mount face', MOUNT_FACES);
      if (uHeight > rack.u_height) {
        throw new CommandError(`A ${uHeight}U blank cannot fit in a ${rack.u_height}U rack`);
      }
      const name = asStr(payload.name ?? '', 'name', 120) || 'Blank';
      const notes = asStr(payload.notes ?? '', 'notes', 5000);
      const result = tx(() => {
        const devices = all<Device>('SELECT * FROM devices WHERE user_id = ? AND rack_id = ?', [user.id, rackId]);
        const uStart = findFreeU(devices, rackId, uHeight, mountFace, rack.u_height);
        if (uStart == null) {
          throw new CommandError(`No free ${mountFace}-face space for a ${uHeight}U blank in ${rack.name}`);
        }
        const id = run(
          `INSERT INTO devices(user_id, site_id, rack_id, u_start, u_height, mount_face, name, role, category, make, model, status, notes)
           VALUES(?, ?, ?, ?, ?, ?, ?, '', 'spacer', '', '', 'installed', ?)`,
          [user.id, rack.site_id, rackId, uStart, uHeight, mountFace, name, notes]
        ).id;
        return { id, u_start: uStart };
      });
      return { data: result };
    }
    case 'device.duplicate': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'device id');
      const device = ownedDevice(user.id, id);
      const newId = tx(() => {
        const newDeviceId = run(
          `INSERT INTO devices(user_id, site_id, rack_id, area_id, u_start, u_height, mount_face, name, role, category, make, model, status, notes)
           VALUES(?, ?, NULL, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            user.id,
            device.site_id,
            device.rack_id == null ? device.area_id : null,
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
        const interfaces = all<NetInterface>(
          'SELECT * FROM interfaces WHERE device_id = ? ORDER BY sort_order, id',
          [id]
        );
        const ifaceMap = new Map<number, number>();
        for (const i of interfaces) {
          const newIfaceId = run(
            `INSERT INTO interfaces(device_id, label, medium, kind, group_name, speed, face, position, address, notes, sort_order)
             VALUES(?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?)`,
            [newDeviceId, i.label, i.medium, i.kind, i.group_name, i.speed, i.face, i.position, i.notes, i.sort_order]
          ).id;
          ifaceMap.set(i.id, newIfaceId);
        }
        for (const i of interfaces) {
          if (i.pair_id != null) {
            const newPairId = ifaceMap.get(i.pair_id);
            const newSelfId = ifaceMap.get(i.id);
            if (newPairId != null && newSelfId != null) {
              run('UPDATE interfaces SET pair_id = ? WHERE id = ?', [newPairId, newSelfId]);
            }
          }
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
      const targetDevice = ownedDevice(user.id, deviceId);
      if (targetDevice.category === 'spacer') throw new CommandError('Blank faceplates have no ports');
      const label = asRequiredStr(payload.label, 'label', 60);
      assertUniqueLabel(deviceId, label);
      const medium = asEnum(payload.medium ?? 'physical', 'medium', ['physical', 'virtual'] as const);
      const passthrough = readPassthroughPair(payload);
      if (passthrough && medium !== 'physical') {
        throw new CommandError('Passthrough ports must be physical');
      }
      const kind = asRequiredStr(payload.kind ?? (medium === 'virtual' ? 'wireguard' : 'rj45'), 'kind', 40);
      const groupName = asStr(payload.group_name ?? '', 'group', 80);
      const speed = asStr(payload.speed ?? '', 'speed', 40);
      const face = medium === 'physical' ? asEnum(payload.face ?? 'front', 'face', ['front', 'rear'] as const) : 'front';
      const position = medium === 'physical' ? asInt(payload.position ?? 0, 'position', 0, 999) : 0;
      const address = asStr(payload.address ?? '', 'address', 120);
      const notes = asStr(payload.notes ?? '', 'notes', 2000);
      const maxOrder = get<{ m: number | null }>('SELECT MAX(sort_order) AS m FROM interfaces WHERE device_id = ?', [deviceId])?.m ?? 0;
      if (passthrough) {
        const ids = tx(() => {
          const frontId = run(
            `INSERT INTO interfaces(device_id, label, medium, kind, group_name, speed, face, position, address, notes, sort_order)
             VALUES(?, ?, 'physical', ?, ?, ?, 'front', ?, '', ?, ?)`,
            [deviceId, label, kind, groupName, speed, position, notes, maxOrder + 1]
          ).id;
          const rearId = run(
            `INSERT INTO interfaces(device_id, label, medium, kind, group_name, speed, face, position, address, notes, sort_order)
             VALUES(?, ?, 'physical', ?, ?, ?, 'rear', ?, '', ?, ?)`,
            [deviceId, label, kind, groupName, speed, position, notes, maxOrder + 2]
          ).id;
          run('UPDATE interfaces SET pair_id = ? WHERE id = ?', [rearId, frontId]);
          run('UPDATE interfaces SET pair_id = ? WHERE id = ?', [frontId, rearId]);
          return { frontId, rearId };
        });
        return { data: { id: ids.frontId, pair_id: ids.rearId } };
      }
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
      const targetDevice = ownedDevice(user.id, deviceId);
      if (targetDevice.category === 'spacer') throw new CommandError('Blank faceplates have no ports');
      const prefix = asStr(payload.prefix ?? '', 'prefix', 40);
      const start = asInt(payload.start ?? 1, 'start number', 0, 9999);
      const count = asInt(payload.count ?? 1, 'count', 1, 48);
      const kind = asRequiredStr(payload.kind ?? 'rj45', 'port kind', 40);
      const speed = asStr(payload.speed ?? '', 'speed', 40);
      const face = asEnum(payload.face ?? 'front', 'face', ['front', 'rear'] as const);
      const groupName = asStr(payload.group_name ?? '', 'group', 80);
      const passthrough = readPassthroughPair(payload);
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
        let order = maxOrder;
        labels.forEach((label, i) => {
          const position = Math.min(999, start + i);
          if (passthrough) {
            order += 1;
            const frontId = run(
              `INSERT INTO interfaces(device_id, label, medium, kind, group_name, speed, face, position, address, notes, sort_order)
               VALUES(?, ?, 'physical', ?, ?, ?, 'front', ?, '', '', ?)`,
              [deviceId, label, kind, groupName, speed, position, order]
            ).id;
            order += 1;
            const rearId = run(
              `INSERT INTO interfaces(device_id, label, medium, kind, group_name, speed, face, position, address, notes, sort_order)
               VALUES(?, ?, 'physical', ?, ?, ?, 'rear', ?, '', '', ?)`,
              [deviceId, label, kind, groupName, speed, position, order]
            ).id;
            run('UPDATE interfaces SET pair_id = ? WHERE id = ?', [rearId, frontId]);
            run('UPDATE interfaces SET pair_id = ? WHERE id = ?', [frontId, rearId]);
          } else {
            order += 1;
            run(
              `INSERT INTO interfaces(device_id, label, medium, kind, group_name, speed, face, position, address, notes, sort_order)
               VALUES(?, ?, 'physical', ?, ?, ?, ?, ?, '', '', ?)`,
              [deviceId, label, kind, groupName, speed, face, position, order]
            );
          }
        });
      });
      return { data: { count, passthrough } };
    }
    case 'interface.update': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'interface id');
      const iface = ownedInterface(user.id, id);
      const pairTwin = iface.pair_id != null ? ownedInterface(user.id, iface.pair_id) : null;
      const label = asRequiredStr(payload.label, 'label', 60);
      assertUniqueLabel(iface.device_id, label, [id, ...(iface.pair_id != null ? [iface.pair_id] : [])]);
      const kind = asRequiredStr(payload.kind ?? iface.kind, 'kind', 40);
      const groupName = asStr(payload.group_name ?? '', 'group', 80);
      const speed = asStr(payload.speed ?? '', 'speed', 40);
      const address = asStr(payload.address ?? '', 'address', 120);
      const notes = asStr(payload.notes ?? '', 'notes', 2000);
      const face =
        iface.medium === 'physical' && !pairTwin
          ? asEnum(payload.face ?? iface.face, 'face', ['front', 'rear'] as const)
          : iface.face;
      const position =
        iface.medium === 'physical' ? asInt(payload.position ?? iface.position, 'position', 0, 999) : 0;
      tx(() => {
        run(
          `UPDATE interfaces SET label = ?, kind = ?, group_name = ?, speed = ?, face = ?, position = ?,
           address = ?, notes = ? WHERE id = ?`,
          [label, kind, groupName, speed, face, position, address, notes, id]
        );
        if (pairTwin) {
          run(
            `UPDATE interfaces SET label = ?, kind = ?, group_name = ?, speed = ?, position = ?,
             address = ?, notes = ? WHERE id = ?`,
            [label, kind, groupName, speed, position, address, notes, pairTwin.id]
          );
        }
      });
      return { data: { id } };
    }
    case 'interface.delete': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'interface id');
      const iface = ownedInterface(user.id, id);
      const ids = [...new Set([id, ...(iface.pair_id != null ? [iface.pair_id] : [])])];
      run(`DELETE FROM interfaces WHERE id IN (${ids.map(() => '?').join(',')})`, ids);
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

    // --- Storage ---
    case 'baySection.create': {
      const user = requireUser(ctx);
      const deviceId = asInt(payload.device_id, 'device');
      const targetDevice = ownedDevice(user.id, deviceId);
      if (targetDevice.category === 'spacer') throw new CommandError('Blank faceplates have no drive bays');
      const name = asRequiredStr(payload.name, 'section name', 80);
      const face = asEnum(payload.face ?? 'front', 'face', ['front', 'rear'] as const);
      const columns = asInt(payload.columns ?? 4, 'columns', 1, 48);
      const count = asInt(payload.count ?? 4, 'bay count', 1, 48);
      const prefix = asStr(payload.prefix ?? 'Bay ', 'label prefix', 40);
      const start = asInt(payload.start ?? 1, 'start number', 0, 999);
      const formFactor = asStr(payload.form_factor ?? '3.5"', 'form factor', 40);
      const maxOrder =
        get<{ m: number | null }>('SELECT MAX(sort_order) AS m FROM bay_sections WHERE device_id = ?', [deviceId])?.m ?? 0;
      const id = tx(() => {
        const sectionId = run(
          'INSERT INTO bay_sections(device_id, name, face, columns, sort_order, form_factor) VALUES(?, ?, ?, ?, ?, ?)',
          [deviceId, name, face, columns, maxOrder + 1, formFactor]
        ).id;
        for (let i = 0; i < count; i++) {
          run('INSERT INTO bays(section_id, label, position, form_factor) VALUES(?, ?, ?, ?)', [
            sectionId,
            `${prefix}${start + i}`,
            i,
            formFactor
          ]);
        }
        return sectionId;
      });
      return { data: { id } };
    }
    case 'baySection.update': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'section id');
      const section = ownedBaySection(user.id, id);
      const name = asRequiredStr(payload.name, 'section name', 80);
      const face = asEnum(payload.face ?? section.face, 'face', ['front', 'rear'] as const);
      const columns = asInt(payload.columns ?? section.columns, 'columns', 1, 48);
      run('UPDATE bay_sections SET name = ?, face = ?, columns = ? WHERE id = ?', [name, face, columns, id]);
      return { data: { id } };
    }
    case 'baySection.delete': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'section id');
      ownedBaySection(user.id, id);
      run('DELETE FROM bay_sections WHERE id = ?', [id]);
      return { data: { id } };
    }
    case 'pool.create': {
      const user = requireUser(ctx);
      const ownerDeviceId = asInt(payload.owner_device_id, 'owner device');
      ownedDevice(user.id, ownerDeviceId);
      const name = asRequiredStr(payload.name, 'name', 120);
      const kind = asEnum(payload.kind ?? 'zfs', 'pool kind', POOL_KINDS);
      const usable = asInt(payload.usable_capacity_gb ?? 0, 'usable capacity', 0, 10_000_000);
      const health = asEnum(payload.health ?? 'healthy', 'health', POOL_HEALTH);
      const notes = asStr(payload.notes ?? '', 'notes', 5000);
      const vdevs = readVdevInputs(payload.vdevs);
      const id = tx(() => {
        const poolId = run(
          `INSERT INTO pools(user_id, owner_device_id, name, kind, usable_capacity_gb, health, notes)
           VALUES(?, ?, ?, ?, ?, ?, ?)`,
          [user.id, ownerDeviceId, name, kind, usable, health, notes]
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
      return { data: { id } };
    }
    case 'pool.update': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'pool id');
      const pool = ownedPool(user.id, id);
      const name = asRequiredStr(payload.name, 'name', 120);
      const kind = asEnum(payload.kind ?? pool.kind, 'pool kind', POOL_KINDS);
      const usable = asInt(payload.usable_capacity_gb ?? 0, 'usable capacity', 0, 10_000_000);
      const health = asEnum(payload.health ?? pool.health, 'health', POOL_HEALTH);
      const notes = asStr(payload.notes ?? '', 'notes', 5000);
      const vdevInputs = payload.vdevs === undefined ? null : readVdevInputs(payload.vdevs);
      tx(() => {
        run(
          'UPDATE pools SET name = ?, kind = ?, usable_capacity_gb = ?, health = ?, notes = ? WHERE id = ? AND user_id = ?',
          [name, kind, usable, health, notes, id, user.id]
        );
        if (vdevInputs) {
          const existing = all<PoolVdev>('SELECT * FROM pool_vdevs WHERE pool_id = ? ORDER BY sort_order, id', [id]);
          const existingIds = new Set(existing.map((v) => v.id));
          for (const v of vdevInputs) {
            if (v.id != null && !existingIds.has(v.id)) throw new CommandError('Vdev not found on this pool');
          }
          const keepIds = new Set(vdevInputs.filter((v) => v.id != null).map((v) => v.id as number));
          for (const old of existing) {
            if (!keepIds.has(old.id)) {
              const used = get<{ n: number }>('SELECT COUNT(*) AS n FROM drives WHERE vdev_id = ?', [old.id])?.n ?? 0;
              if (used > 0) {
                throw new CommandError(`Move drives out of vdev "${old.name}" before removing it`);
              }
              run('DELETE FROM pool_vdevs WHERE id = ? AND pool_id = ?', [old.id, id]);
            }
          }
          vdevInputs.forEach((v, i) => {
            if (v.id != null) {
              run('UPDATE pool_vdevs SET name = ?, layout = ?, sort_order = ? WHERE id = ? AND pool_id = ?', [
                v.name,
                v.layout,
                i + 1,
                v.id,
                id
              ]);
            } else {
              run('INSERT INTO pool_vdevs(pool_id, name, layout, sort_order) VALUES(?, ?, ?, ?)', [
                id,
                v.name,
                v.layout,
                i + 1
              ]);
            }
          });
        }
      });
      return { data: { id } };
    }
    case 'pool.delete': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'pool id');
      ownedPool(user.id, id);
      tx(() => {
        run('UPDATE drives SET pool_id = NULL, vdev_id = NULL WHERE pool_id = ? AND user_id = ?', [id, user.id]);
        run('DELETE FROM pools WHERE id = ? AND user_id = ?', [id, user.id]);
      });
      return { data: { id } };
    }
    case 'drive.create': {
      const user = requireUser(ctx);
      const input = readDriveInput(user.id, payload, null);
      const id = run(
        `INSERT INTO drives(user_id, bay_id, area_id, pool_id, vdev_id, label, make, model, serial, capacity_gb, media, interface,
         form_factor, status, filesystem, role, notes)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          user.id,
          input.bay_id,
          input.area_id,
          input.pool_id,
          input.vdev_id,
          input.label,
          input.make,
          input.model,
          input.serial,
          input.capacity_gb,
          input.media,
          input.interface,
          input.form_factor,
          input.status,
          input.filesystem,
          input.role,
          input.notes
        ]
      ).id;
      return { data: { id } };
    }
    case 'drive.update': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'drive id');
      const existing = ownedDrive(user.id, id);
      const input = readDriveInput(user.id, payload, existing);
      run(
        `UPDATE drives SET bay_id = ?, area_id = ?, pool_id = ?, vdev_id = ?, label = ?, make = ?, model = ?, serial = ?, capacity_gb = ?,
         media = ?, interface = ?, form_factor = ?, status = ?, filesystem = ?, role = ?, notes = ?
         WHERE id = ? AND user_id = ?`,
        [
          input.bay_id,
          input.area_id,
          input.pool_id,
          input.vdev_id,
          input.label,
          input.make,
          input.model,
          input.serial,
          input.capacity_gb,
          input.media,
          input.interface,
          input.form_factor,
          input.status,
          input.filesystem,
          input.role,
          input.notes,
          id,
          user.id
        ]
      );
      return { data: { id } };
    }
    case 'drive.pull': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'drive id');
      ownedDrive(user.id, id);
      run('UPDATE drives SET bay_id = NULL WHERE id = ? AND user_id = ?', [id, user.id]);
      return { data: { id } };
    }
    case 'drive.setArea': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'drive id');
      const drive = ownedDrive(user.id, id);
      if (drive.bay_id != null) {
        throw new CommandError('Pull this drive from its bay before storing it in an area');
      }
      const areaId = asOptionalInt(payload.area_id, 'area');
      if (areaId != null) ownedArea(user.id, areaId);
      run('UPDATE drives SET area_id = ? WHERE id = ? AND user_id = ?', [areaId, id, user.id]);
      return { data: { id } };
    }
    case 'drive.delete': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'drive id');
      const drive = ownedDrive(user.id, id);
      if (drive.pool_id != null) {
        throw new CommandError('Remove this drive from its pool before deleting it');
      }
      run('DELETE FROM drives WHERE id = ? AND user_id = ?', [id, user.id]);
      return { data: { id } };
    }

    // --- Templates ---
    case 'template.create': {
      const user = requireUser(ctx);
      const kind = asEnum(payload.kind, 'template kind', ['device', 'rack', 'bay_section', 'pool'] as const);
      const sourceId = asInt(payload.source_id, 'source id');
      const captured = captureTemplate(user.id, kind, sourceId);
      const name = asStr(payload.name ?? '', 'name', 120) || captured.name;
      const description = asStr(payload.description ?? '', 'description', 1000);
      const id = run(
        'INSERT INTO templates(user_id, kind, name, description, payload) VALUES(?, ?, ?, ?, ?)',
        [user.id, captured.kind, name, description, JSON.stringify(captured.payload)]
      ).id;
      return { data: { id } };
    }
    case 'template.update': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'template id');
      ownedTemplate(user.id, id);
      const name = asRequiredStr(payload.name, 'name', 120);
      const description = asStr(payload.description ?? '', 'description', 1000);
      run("UPDATE templates SET name = ?, description = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND user_id = ?", [
        name,
        description,
        id,
        user.id
      ]);
      return { data: { id } };
    }
    case 'template.delete': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'template id');
      ownedTemplate(user.id, id);
      tx(() => {
        removeShares('template', id);
        run('DELETE FROM templates WHERE id = ? AND user_id = ?', [id, user.id]);
      });
      return { data: { id } };
    }
    case 'template.instantiate': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'template id');
      const tpl = ownedTemplate(user.id, id);
      const result = instantiateTemplate(user.id, tpl, {
        site_id: payload.site_id,
        device_id: payload.device_id,
        owner_device_id: payload.owner_device_id,
        name: payload.name
      });
      return { data: result };
    }
    case 'template.export': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'template id');
      const tpl = ownedTemplate(user.id, id);
      return {
        data: {
          format: 'raktrak-template',
          version: 1,
          exported_at: new Date().toISOString(),
          kind: tpl.kind,
          name: tpl.name,
          description: tpl.description,
          payload: tpl.payload
        }
      };
    }
    case 'template.import': {
      const user = requireUser(ctx);
      const raw = payload.data;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new CommandError('Invalid template file');
      }
      const data = raw as Record<string, unknown>;
      if (data.format !== 'raktrak-template' || Number(data.version) !== 1) {
        throw new CommandError('Unsupported template file. Expected a RakTrak template version 1.');
      }
      const kind = asEnum(data.kind, 'template kind', ['device', 'rack', 'bay_section', 'pool'] as const);
      const name = asRequiredStr(data.name, 'name', 120);
      const description = asStr(data.description ?? '', 'description', 1000);
      if (!data.payload || typeof data.payload !== 'object' || Array.isArray(data.payload)) {
        throw new CommandError('Invalid template payload');
      }
      const payloadJson = JSON.stringify(data.payload);
      if (payloadJson.length > 2_000_000) throw new CommandError('Template payload is too large');
      const id = run('INSERT INTO templates(user_id, kind, name, description, payload) VALUES(?, ?, ?, ?, ?)', [
        user.id,
        kind,
        name,
        description,
        payloadJson
      ]).id;
      return { data: { id } };
    }

    // --- Device config transfer ---
    case 'config.export': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'device id');
      ownedDevice(user.id, id);
      return { data: exportDeviceConfig(user.id, id) };
    }
    case 'config.import': {
      const user = requireUser(ctx);
      const summary = importDeviceConfig(user.id, payload.data, {
        device_id: payload.device_id,
        site_id: payload.site_id,
        replace_interfaces: payload.replace_interfaces,
        replace_bays: payload.replace_bays,
        clear_serial_conflicts: payload.clear_serial_conflicts
      });
      return { data: summary };
    }

    // --- Public shares ---
    case 'share.create': {
      const user = requireUser(ctx);
      const resourceType = asEnum(payload.resource_type, 'resource type', ['site', 'rack', 'device', 'template'] as const);
      const resourceId = asInt(payload.resource_id, 'resource');
      assertShareResource(user.id, resourceType, resourceId);
      const showNotes = asBool(payload.show_notes);
      const showSerials = asBool(payload.show_serials);
      const expiresAt = normalizeExpiry(payload.expires_at);
      const label = asStr(payload.label ?? '', 'label', 120);
      const token = newShareToken();
      const id = run(
        `INSERT INTO shares(user_id, resource_type, resource_id, token, show_notes, show_serials, expires_at, label)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
        [user.id, resourceType, resourceId, token, showNotes ? 1 : 0, showSerials ? 1 : 0, expiresAt, label]
      ).id;
      return { data: { id, token } };
    }
    case 'share.update': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'share id');
      const share = ownedShare(user.id, id);
      const showNotes = Object.prototype.hasOwnProperty.call(payload, 'show_notes')
        ? asBool(payload.show_notes)
        : !!share.show_notes;
      const showSerials = Object.prototype.hasOwnProperty.call(payload, 'show_serials')
        ? asBool(payload.show_serials)
        : !!share.show_serials;
      const expiresAt = Object.prototype.hasOwnProperty.call(payload, 'expires_at')
        ? normalizeExpiry(payload.expires_at)
        : share.expires_at;
      const label = Object.prototype.hasOwnProperty.call(payload, 'label')
        ? asStr(payload.label ?? '', 'label', 120)
        : share.label;
      run(
        'UPDATE shares SET show_notes = ?, show_serials = ?, expires_at = ?, label = ? WHERE id = ? AND user_id = ?',
        [showNotes ? 1 : 0, showSerials ? 1 : 0, expiresAt, label, id, user.id]
      );
      return { data: { id } };
    }
    case 'share.regenerate': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'share id');
      ownedShare(user.id, id);
      const token = newShareToken();
      run('UPDATE shares SET token = ? WHERE id = ? AND user_id = ?', [token, id, user.id]);
      return { data: { id, token } };
    }
    case 'share.revoke': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'share id');
      ownedShare(user.id, id);
      const revoked = asBool(payload.revoked);
      run('UPDATE shares SET revoked_at = ? WHERE id = ? AND user_id = ?', [
        revoked ? new Date().toISOString() : null,
        id,
        user.id
      ]);
      return { data: { id, revoked } };
    }
    case 'share.delete': {
      const user = requireUser(ctx);
      const id = asInt(payload.id, 'share id');
      ownedShare(user.id, id);
      run('DELETE FROM shares WHERE id = ? AND user_id = ?', [id, user.id]);
      return { data: { id } };
    }

    // --- Backup / sample ---
    case 'backup.import': {
      const user = requireUser(ctx);
      if (!payload.data || typeof payload.data !== 'object' || Array.isArray(payload.data)) {
        throw new CommandError('Invalid backup payload');
      }
      const summary = importBackup(user.id, payload.data);
      return { data: { summary } };
    }
    case 'sample.load': {
      const user = requireUser(ctx);
      return { data: loadSample(user.id) };
    }
    default:
      throw new CommandError(`Unknown action: ${action}`, 404);
  }
}
