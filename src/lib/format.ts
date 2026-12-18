export function formatGb(gb: number | null | undefined): string {
  const n = Number(gb || 0);
  if (!n) return '—';
  if (n >= 1000) {
    const tb = n / 1000;
    return `${tb >= 100 ? tb.toFixed(0) : tb.toFixed(1).replace(/\.0$/, '')} TB`;
  }
  return `${n} GB`;
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso.replace(' ', 'T') + (iso.includes('Z') ? '' : 'Z'));
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function areaKindLabel(kind: string): string {
  const map: Record<string, string> = {
    zone: 'Zone',
    room: 'Room',
    floor: 'Floor',
    shelf: 'Shelf',
    drawer: 'Drawer',
    other: 'Other'
  };
  return map[kind] || kind;
}

export function siteKindLabel(kind: string): string {
  const map: Record<string, string> = {
    home: 'Home',
    remote: 'Off-site',
    cloud: 'Cloud',
    colo: 'Colo',
    other: 'Other'
  };
  return map[kind] || kind;
}

export function shareResourceLabel(type: string): string {
  const map: Record<string, string> = {
    site: 'Site',
    rack: 'Rack',
    device: 'Device',
    template: 'Template'
  };
  return map[type] || type;
}

export function driveState(drive: { bay_id: number | null; pool_id: number | null }): {
  key: 'installed' | 'missing' | 'unassigned';
  label: string;
} {
  if (!drive.bay_id && drive.pool_id) return { key: 'missing', label: 'Missing' };
  if (!drive.bay_id) return { key: 'unassigned', label: 'Unassigned' };
  return { key: 'installed', label: 'Installed' };
}

export function poolHealthBadge(health: string): string {
  if (health === 'healthy') return 'ok';
  if (health === 'degraded') return 'warn';
  if (health === 'faulted') return 'err';
  return '';
}
