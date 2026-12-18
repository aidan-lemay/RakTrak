export interface User {
  id: number;
  email: string;
  is_admin: boolean;
}

export interface Site {
  id: number;
  user_id: number;
  name: string;
  kind: string;
  notes: string;
  sort_order: number;
  created_at: string;
}

export interface Area {
  id: number;
  user_id: number;
  site_id: number;
  name: string;
  kind: string;
  color: string;
  notes: string;
  x: number;
  y: number;
  w: number;
  h: number;
  sort_order: number;
  created_at: string;
}

export interface Rack {
  id: number;
  user_id: number;
  site_id: number;
  area_id: number | null;
  name: string;
  u_height: number;
  notes: string;
  sort_order: number;
  created_at: string;
}

export interface Device {
  id: number;
  user_id: number;
  site_id: number;
  rack_id: number | null;
  area_id: number | null;
  u_start: number | null;
  u_height: number;
  mount_face: 'front' | 'rear' | 'both';
  name: string;
  role: string;
  category: string;
  make: string;
  model: string;
  status: string;
  notes: string;
  created_at: string;
}

export interface NetInterface {
  id: number;
  device_id: number;
  pair_id: number | null;
  label: string;
  medium: 'physical' | 'virtual';
  kind: string;
  group_name: string;
  speed: string;
  face: 'front' | 'rear';
  position: number;
  address: string;
  notes: string;
  sort_order: number;
}

export interface Connection {
  id: number;
  user_id: number;
  a_interface_id: number;
  b_interface_id: number | null;
  external_label: string;
  link_kind: 'cable' | 'virtual';
  protocol: string;
  cable_type: string;
  color: string;
  length_m: number | null;
  label: string;
  notes: string;
  created_at: string;
}

export interface BaySection {
  id: number;
  device_id: number;
  name: string;
  face: 'front' | 'rear';
  columns: number;
  sort_order: number;
  form_factor: string;
}

export interface Bay {
  id: number;
  section_id: number;
  label: string;
  position: number;
  form_factor: string;
}

export interface PoolVdev {
  id: number;
  pool_id: number;
  name: string;
  layout: string;
  sort_order: number;
}

export interface Drive {
  id: number;
  user_id: number;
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
  created_at: string;
}

export interface Pool {
  id: number;
  user_id: number;
  owner_device_id: number;
  name: string;
  kind: string;
  usable_capacity_gb: number;
  health: string;
  notes: string;
  created_at: string;
}

export interface Template {
  id: number;
  user_id: number;
  kind: 'device' | 'rack' | 'bay_section' | 'pool';
  name: string;
  description: string;
  payload: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface Share {
  id: number;
  user_id: number;
  resource_type: 'site' | 'rack' | 'device' | 'template';
  resource_id: number;
  token: string;
  show_notes: number;
  show_serials: number;
  expires_at: string | null;
  revoked_at: string | null;
  created_at: string;
  label: string;
}

export interface Workspace {
  sites: Site[];
  areas: Area[];
  racks: Rack[];
  devices: Device[];
  interfaces: NetInterface[];
  connections: Connection[];
  bay_sections: BaySection[];
  bays: Bay[];
  drives: Drive[];
  pools: Pool[];
  pool_vdevs: PoolVdev[];
  templates: Template[];
  shares: Share[];
  allow_signup: boolean;
}

export interface DeviceWithChildren extends Device {
  interfaces?: NetInterface[];
  bay_sections?: (BaySection & { bays?: Bay[] })[];
}

export const SITE_KINDS = ['home', 'remote', 'cloud', 'colo', 'other'] as const;
export const AREA_KINDS = ['zone', 'room', 'floor', 'shelf', 'drawer', 'other'] as const;
export const DEVICE_CATEGORIES = [
  'server',
  'network',
  'access point',
  'storage',
  'power',
  'patch panel',
  'shelf',
  'desktop',
  'virtual',
  'spacer',
  'kvm drawer',
  'ip-kvm',
  'other'
] as const;
export const MOUNT_FACES = ['front', 'rear', 'both'] as const;
export const DEVICE_STATUSES = ['installed', 'planned', 'spare', 'pulled', 'retired'] as const;
export const PORT_KINDS = [
  'rj45',
  'sfp',
  'sfp+',
  'sfp28',
  'qsfp',
  'qsfp28',
  'usb-a',
  'usb-c',
  'hdmi',
  'displayport',
  'vga',
  'dvi',
  'ps2',
  'kvm',
  'console',
  'power',
  'rca',
  'audio',
  'other'
] as const;
export const VIRTUAL_KINDS = [
  'wireguard',
  'tailscale',
  'zerotier',
  'ipsec',
  'vxlan',
  'bridge',
  'veth',
  'ssh',
  'docker',
  'vlan',
  'other'
] as const;
export const LINK_KINDS = ['cable', 'virtual'] as const;
export const BAY_FACES = ['front', 'rear'] as const;
export const DRIVE_MEDIA = ['hdd', 'ssd', 'nvme', 'other'] as const;
export const DRIVE_STATUSES = ['healthy', 'degraded', 'failed', 'spare', 'unknown'] as const;
export const POOL_KINDS = ['zfs', 'mdadm', 'btrfs', 'unraid', 'hardware raid', 'single', 'other'] as const;
export const POOL_HEALTH = ['healthy', 'degraded', 'faulted', 'unknown'] as const;
export const POOL_LAYOUTS = [
  'single',
  'stripe',
  'mirror',
  'raidz1',
  'raidz2',
  'raidz3',
  'raid5',
  'raid6',
  'raid10',
  'jbod',
  'other'
] as const;
export const POOL_LAYOUT_MIN_DRIVES: Record<string, number> = {
  single: 1,
  stripe: 2,
  mirror: 2,
  raidz1: 3,
  raidz2: 4,
  raidz3: 5,
  raid5: 3,
  raid6: 4,
  raid10: 4,
  jbod: 1,
  other: 0
};
export const BAY_TEMPLATES = [
  { key: '4x35', label: '4 × 3.5"', name: '3.5" bays', face: 'front', columns: 4, count: 4, prefix: 'Bay ', form_factor: '3.5"' },
  { key: '8x35', label: '8 × 3.5"', name: '3.5" bays', face: 'front', columns: 4, count: 8, prefix: 'Bay ', form_factor: '3.5"' },
  { key: '12x35', label: '12 × 3.5"', name: '3.5" bays', face: 'front', columns: 4, count: 12, prefix: 'Bay ', form_factor: '3.5"' },
  { key: '24x25', label: '24 × 2.5"', name: '2.5" bays', face: 'front', columns: 6, count: 24, prefix: 'Bay ', form_factor: '2.5"' },
  { key: '2xm2', label: '2 × M.2', name: 'M.2 slots', face: 'front', columns: 2, count: 2, prefix: 'M.2 ', form_factor: 'M.2' }
] as const;
