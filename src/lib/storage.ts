import type { Drive, Pool, PoolVdev } from '$lib/types';

export const POOL_LAYOUT_INFO: Record<string, { label: string; description: string }> = {
  single: { label: 'Single drive', description: '1 drive, no redundancy' },
  stripe: { label: 'Stripe / RAID0', description: '2+ drives, no redundancy' },
  mirror: { label: 'Mirror / RAID1', description: '2+ drives, full copy of smallest drive' },
  raidz1: { label: 'RAIDZ1', description: '3+ drives, tolerates 1 failure' },
  raidz2: { label: 'RAIDZ2', description: '4+ drives, tolerates 2 failures' },
  raidz3: { label: 'RAIDZ3', description: '5+ drives, tolerates 3 failures' },
  raid5: { label: 'RAID5', description: '3+ drives, 1 parity' },
  raid6: { label: 'RAID6', description: '4+ drives, 2 parity' },
  raid10: { label: 'RAID10', description: '4+ drives, mirrored stripes' },
  jbod: { label: 'JBOD', description: '1+ drives, sum of capacities' },
  other: { label: 'Other / unknown', description: 'No automatic capacity estimate' }
};

export interface VdevCapacity {
  vdev: PoolVdev;
  raw_gb: number;
  usable_gb: number | null;
  drive_count: number;
}

export interface PoolCapacity {
  raw_gb: number;
  auto_usable_gb: number | null;
  effective_usable_gb: number;
  manual_override: boolean;
  vdevs: VdevCapacity[];
}

function layoutUsable(layout: string, capacities: number[]): number | null {
  if (capacities.length === 0) return 0;
  const sum = capacities.reduce((s, n) => s + n, 0);
  const min = Math.min(...capacities);
  const n = capacities.length;
  switch (layout) {
    case 'single':
      return min;
    case 'stripe':
    case 'jbod':
      return sum;
    case 'mirror':
      return min;
    case 'raidz1':
    case 'raid5':
      return Math.max(0, n - 1) * min;
    case 'raidz2':
    case 'raid6':
      return Math.max(0, n - 2) * min;
    case 'raidz3':
      return Math.max(0, n - 3) * min;
    case 'raid10':
      return Math.floor(n / 2) * min;
    default:
      return null;
  }
}

export function calculatePoolCapacity(
  pool: Pool,
  vdevs: PoolVdev[],
  drives: Drive[]
): PoolCapacity {
  const members = drives.filter((d) => d.pool_id === pool.id);
  const raw = members.reduce((sum, d) => sum + Number(d.capacity_gb || 0), 0);
  const poolVdevs = vdevs.filter((v) => v.pool_id === pool.id).sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
  const vdevResults: VdevCapacity[] = poolVdevs.map((v) => {
    const vDrives = members.filter((d) => d.vdev_id === v.id);
    const capacities = vDrives.map((d) => Number(d.capacity_gb || 0));
    return {
      vdev: v,
      raw_gb: capacities.reduce((s, n) => s + n, 0),
      usable_gb: layoutUsable(v.layout, capacities),
      drive_count: vDrives.length
    };
  });
  const unassigned = members.filter((d) => d.vdev_id == null);
  let auto: number | null = 0;
  for (const vr of vdevResults) {
    if (vr.usable_gb == null) {
      auto = null;
      break;
    }
    auto += vr.usable_gb;
  }
  if (unassigned.length > 0) auto = null;
  const manual = Number(pool.usable_capacity_gb || 0) > 0;
  return {
    raw_gb: raw,
    auto_usable_gb: auto,
    effective_usable_gb: manual ? Number(pool.usable_capacity_gb) : (auto ?? 0),
    manual_override: manual,
    vdevs: vdevResults
  };
}
