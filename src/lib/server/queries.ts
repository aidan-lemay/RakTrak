import { all } from './db';
import { allowSignup } from './auth';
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
  Share,
  Site,
  Template,
  Workspace
} from '$lib/types';

function parsePayload(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fall through
  }
  return {};
}

export function getWorkspace(userId: number): Workspace {
  const sites = all<Site>('SELECT * FROM sites WHERE user_id = ? ORDER BY sort_order, id', [userId]);
  const areas = all<Area>('SELECT * FROM areas WHERE user_id = ? ORDER BY sort_order, id', [userId]);
  const racks = all<Rack>('SELECT * FROM racks WHERE user_id = ? ORDER BY sort_order, id', [userId]);
  const devices = all<Device>('SELECT * FROM devices WHERE user_id = ? ORDER BY id', [userId]);
  const interfaces = all<NetInterface>(
    `SELECT i.* FROM interfaces i JOIN devices d ON d.id = i.device_id
     WHERE d.user_id = ? ORDER BY i.sort_order, i.position, i.id`,
    [userId]
  );
  const connections = all<Connection>(
    'SELECT * FROM connections WHERE user_id = ? ORDER BY id',
    [userId]
  );
  const baySections = all<BaySection>(
    `SELECT bs.* FROM bay_sections bs JOIN devices d ON d.id = bs.device_id
     WHERE d.user_id = ? ORDER BY bs.sort_order, bs.id`,
    [userId]
  );
  const bays = all<Bay>(
    `SELECT b.* FROM bays b
     JOIN bay_sections bs ON bs.id = b.section_id
     JOIN devices d ON d.id = bs.device_id
     WHERE d.user_id = ? ORDER BY b.position, b.id`,
    [userId]
  );
  const pools = all<Pool>('SELECT * FROM pools WHERE user_id = ? ORDER BY id', [userId]);
  const poolVdevs = all<PoolVdev>(
    `SELECT v.* FROM pool_vdevs v JOIN pools p ON p.id = v.pool_id
     WHERE p.user_id = ? ORDER BY v.pool_id, v.sort_order, v.id`,
    [userId]
  );
  const drives = all<Drive>('SELECT * FROM drives WHERE user_id = ? ORDER BY id', [userId]);
  const templates = all<Template & { payload: string }>(
    'SELECT * FROM templates WHERE user_id = ? ORDER BY kind, name COLLATE NOCASE, id',
    [userId]
  ).map((t) => ({ ...t, payload: parsePayload(t.payload) }));
  const shares = all<Share>('SELECT * FROM shares WHERE user_id = ? ORDER BY id DESC', [userId]);

  return {
    sites,
    areas,
    racks,
    devices,
    interfaces,
    connections,
    bay_sections: baySections,
    bays,
    drives,
    pools,
    pool_vdevs: poolVdevs,
    templates,
    shares,
    allow_signup: allowSignup()
  };
}
