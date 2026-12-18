import { get, run, tx } from './db';
import { CommandError } from './errors';

interface SampleDeviceFields {
  name: string;
  role?: string;
  category?: string;
  make?: string;
  model?: string;
  u_height?: number;
  mount_face?: string;
  status?: string;
  notes?: string;
}

interface SampleInterfaceFields {
  label: string;
  medium?: string;
  kind?: string;
  group?: string;
  speed?: string;
  face?: string;
  position?: number;
  address?: string;
  notes?: string;
  sort?: number;
}

export function loadSample(userId: number): { siteId: number; rackId: number } {
  if (get<{ id: number }>('SELECT id FROM sites WHERE user_id = ? AND name = ?', [userId, 'Sample Homelab'])) {
    throw new CommandError('Sample data is already loaded (delete the "Sample Homelab" site to retry)');
  }

  return tx(() => {
    const homeId = run('INSERT INTO sites(user_id, name, kind, notes, sort_order) VALUES(?, ?, ?, ?, ?)', [
      userId,
      'Sample Homelab',
      'home',
      'Sample data: a 12U rack, storage, cabling, and a cloud VPS linked by WireGuard. Edit or delete anytime.',
      99
    ]).id;
    const cloudId = run('INSERT INTO sites(user_id, name, kind, notes, sort_order) VALUES(?, ?, ?, ?, ?)', [
      userId,
      'Cloud VPS (sample)',
      'cloud',
      'Sample off-site site: a single VPS joined to home over a virtual link.',
      100
    ]).id;
    const basementAreaId = run(
      `INSERT INTO areas(user_id, site_id, name, kind, color, notes, sort_order, x, y, w, h)
       VALUES(?, ?, 'Basement', 'room', '', 'Sample rack area.', 99, 24, 24, 320, 260)`,
      [userId, homeId]
    ).id;
    const cloudAreaId = run(
      `INSERT INTO areas(user_id, site_id, name, kind, color, notes, sort_order, x, y, w, h)
       VALUES(?, ?, 'Cloud provider', 'zone', '', 'Sample off-site area.', 99, 24, 24, 320, 220)`,
      [userId, cloudId]
    ).id;
    const spareShelfId = run(
      `INSERT INTO areas(user_id, site_id, name, kind, color, notes, sort_order, x, y, w, h)
       VALUES(?, ?, 'Spare shelf', 'shelf', '', 'Sample storage shelf for loose drives.', 100, 368, 24, 260, 200)`,
      [userId, homeId]
    ).id;
    const rackId = run(
      'INSERT INTO racks(user_id, site_id, area_id, name, u_height, notes, sort_order) VALUES(?, ?, ?, ?, ?, ?, ?)',
      [userId, homeId, basementAreaId, 'Main Rack', 12, 'Sample 12U rack.', 99]
    ).id;

    function addDevice(siteId: number, rack: { u_start: number } | null, fields: SampleDeviceFields): number {
      return run(
        `INSERT INTO devices(user_id, site_id, rack_id, u_start, u_height, mount_face, name, role, category, make, model, status, notes)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          userId,
          siteId,
          rack ? rackId : null,
          rack ? rack.u_start : null,
          fields.u_height ?? 1,
          fields.mount_face ?? 'front',
          fields.name,
          fields.role ?? '',
          fields.category ?? 'server',
          fields.make ?? '',
          fields.model ?? '',
          fields.status ?? 'installed',
          fields.notes ?? ''
        ]
      ).id;
    }

    function addInterface(deviceId: number, fields: SampleInterfaceFields): number {
      return run(
        `INSERT INTO interfaces(device_id, label, medium, kind, group_name, speed, face, position, address, notes, sort_order)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          deviceId,
          fields.label,
          fields.medium ?? 'physical',
          fields.kind ?? 'rj45',
          fields.group ?? '',
          fields.speed ?? '',
          fields.face ?? 'front',
          fields.position ?? 0,
          fields.address ?? '',
          fields.notes ?? '',
          fields.sort ?? 0
        ]
      ).id;
    }

    function addBays(deviceId: number, name: string, columns: number, count: number, formFactor: string): number[] {
      const sectionId = run(
        'INSERT INTO bay_sections(device_id, name, face, columns, sort_order, form_factor) VALUES(?, ?, ?, ?, ?, ?)',
        [deviceId, name, 'front', columns, 0, formFactor]
      ).id;
      const ids: number[] = [];
      for (let i = 0; i < count; i++) {
        ids.push(
          run('INSERT INTO bays(section_id, label, position, form_factor) VALUES(?, ?, ?, ?)', [
            sectionId,
            `Bay ${i + 1}`,
            i,
            formFactor
          ]).id
        );
      }
      return ids;
    }

    // --- Home rack ---
    addDevice(homeId, { u_start: 1 }, {
      name: 'ups-01',
      role: 'UPS for the rack',
      category: 'power',
      make: 'APC',
      model: 'Smart-UPS 1500',
      u_height: 2,
      mount_face: 'front',
      notes: 'Sample device.'
    });

    const nasId = addDevice(homeId, { u_start: 4 }, {
      name: 'truenas-01',
      role: 'NAS · media and backups',
      category: 'storage',
      make: 'DIY',
      model: 'TrueNAS',
      u_height: 3,
      mount_face: 'both'
    });

    const pveId = addDevice(homeId, { u_start: 7 }, {
      name: 'pve-01',
      role: 'Proxmox node',
      category: 'server',
      make: 'Supermicro',
      model: 'X10',
      u_height: 2,
      mount_face: 'both'
    });

    const switchId = addDevice(homeId, { u_start: 10 }, {
      name: 'core-switch',
      role: 'Core switch',
      category: 'network',
      make: 'Ubiquiti',
      model: 'USW-24',
      u_height: 1,
      mount_face: 'front'
    });

    const patchId = addDevice(homeId, { u_start: 11 }, {
      name: 'patch-panel',
      role: 'Patch panel',
      category: 'patch panel',
      make: 'Generic',
      model: '24-port',
      u_height: 1,
      mount_face: 'rear'
    });

    const routerId = addDevice(homeId, { u_start: 12 }, {
      name: 'edge-router',
      role: 'Edge router / WireGuard hub',
      category: 'network',
      make: 'OPNsense',
      model: 'mini appliance',
      u_height: 1,
      mount_face: 'rear'
    });

    addInterface(pveId, { label: 'eth0', kind: 'rj45', speed: '1GbE', face: 'rear', position: 1, group: 'NIC' });
    addInterface(pveId, { label: 'eth1', kind: 'rj45', speed: '1GbE', face: 'rear', position: 2, group: 'NIC' });
    addInterface(pveId, { label: 'vmbr0', medium: 'virtual', kind: 'bridge', address: '192.168.1.10/24', notes: 'LAN bridge' });

    addInterface(nasId, { label: 'eth0', kind: 'rj45', speed: '1GbE', face: 'rear', position: 1, group: 'NIC' });
    addInterface(nasId, { label: 'eth1', kind: 'rj45', speed: '1GbE', face: 'rear', position: 2, group: 'NIC' });

    for (let i = 1; i <= 8; i++) {
      addInterface(switchId, {
        label: `eth${i}`,
        kind: 'rj45',
        speed: '1GbE',
        face: 'front',
        position: i,
        group: 'Access'
      });
    }
    addInterface(switchId, { label: 'sfp1', kind: 'sfp+', speed: '10GbE', face: 'front', position: 9, group: 'Uplink' });

    for (let i = 1; i <= 4; i++) {
      addInterface(patchId, { label: `p${i}`, kind: 'rj45', face: 'front', position: i, group: 'Ports' });
    }

    addInterface(routerId, { label: 'WAN', kind: 'rj45', speed: '2.5GbE', face: 'rear', position: 1, group: 'WAN' });
    for (let i = 1; i <= 4; i++) {
      addInterface(routerId, { label: `LAN${i}`, kind: 'rj45', speed: '1GbE', face: 'rear', position: i + 1, group: 'LAN' });
    }
    addInterface(routerId, {
      label: 'wg0',
      medium: 'virtual',
      kind: 'wireguard',
      address: '10.8.0.1/24',
      notes: 'WireGuard hub'
    });

    const bayIds = addBays(nasId, '3.5" bays', 4, 8, '3.5"');
    const poolId = run(
      `INSERT INTO pools(user_id, owner_device_id, name, kind, usable_capacity_gb, health, notes)
       VALUES(?, ?, ?, ?, ?, ?, ?)`,
      [userId, nasId, 'tank', 'zfs', 0, 'healthy', 'Sample ZFS raidz2 pool: auto capacity from 4 × 16 TB drives.']
    ).id;
    const vdevId = run(
      "INSERT INTO pool_vdevs(pool_id, name, layout, sort_order) VALUES(?, 'raidz2-0', 'raidz2', 1)",
      [poolId]
    ).id;

    for (let i = 0; i < 4; i++) {
      run(
        `INSERT INTO drives(user_id, bay_id, pool_id, vdev_id, label, make, model, serial, capacity_gb, media, interface,
         form_factor, status, filesystem, role, notes) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          userId,
          bayIds[i],
          poolId,
          vdevId,
          `tank-${i + 1}`,
          'Seagate',
          'Exos X16',
          `SAMPLE-TANK-0${i + 1}`,
          16000,
          'hdd',
          'SATA',
          '3.5"',
          'healthy',
          'ZFS',
          'ZFS tank — media and backups',
          ''
        ]
      );
    }
    run(
      `INSERT INTO drives(user_id, bay_id, area_id, pool_id, label, make, model, serial, capacity_gb, media, interface,
       form_factor, status, filesystem, role, notes) VALUES(?, NULL, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        userId,
        spareShelfId,
        'cold-spare',
        'Seagate',
        'Exos X16',
        'SAMPLE-SPARE-01',
        16000,
        'hdd',
        'SATA',
        '3.5"',
        'spare',
        '',
        'Warm spare',
        'Loose drive kept on the shelf.'
      ]
    );

    // --- Cloud site ---
    const vpsId = addDevice(cloudId, null, {
      name: 'vps-1',
      role: 'VPS · WireGuard hub',
      category: 'server',
      make: 'Hetzner',
      model: 'CX22',
      u_height: 1,
      mount_face: 'both',
      notes: 'Unplaced off-site host.'
    });
    run('UPDATE devices SET area_id = ? WHERE id = ?', [cloudAreaId, vpsId]);
    addInterface(vpsId, {
      label: 'wg0',
      medium: 'virtual',
      kind: 'wireguard',
      address: '10.8.0.2/24',
      notes: 'WireGuard peer'
    });

    function ifaceId(deviceId: number, label: string): number {
      const row = get<{ id: number }>('SELECT id FROM interfaces WHERE device_id = ? AND label = ?', [deviceId, label]);
      if (!row) throw new Error(`Sample interface missing: ${label}`);
      return row.id;
    }

    function connect(
      aId: number,
      aLabel: string,
      bId: number,
      bLabel: string,
      cable: string,
      color: string,
      length: number | null
    ): void {
      run(
        `INSERT INTO connections(user_id, a_interface_id, b_interface_id, external_label, link_kind, protocol,
         cable_type, color, length_m, label, notes) VALUES(?, ?, ?, '', 'cable', '', ?, ?, ?, '', '')`,
        [userId, ifaceId(aId, aLabel), ifaceId(bId, bLabel), cable, color, length]
      );
    }

    connect(switchId, 'eth1', patchId, 'p1', 'Cat6', '#3b82f6', 1);
    connect(switchId, 'eth2', routerId, 'LAN1', 'Cat6', '#6b7280', 0.5);
    connect(switchId, 'eth3', pveId, 'eth0', 'Cat6a', '#3b82f6', 2);
    connect(switchId, 'eth4', nasId, 'eth0', 'Cat6a', '#22c55e', 2);

    run(
      `INSERT INTO connections(user_id, a_interface_id, b_interface_id, external_label, link_kind, protocol,
       cable_type, color, length_m, label, notes) VALUES(?, ?, NULL, ?, 'cable', '', ?, ?, ?, '', '')`,
      [userId, ifaceId(routerId, 'WAN'), 'ISP', 'Cat6a', '#111827', null]
    );

    run(
      `INSERT INTO connections(user_id, a_interface_id, b_interface_id, external_label, link_kind, protocol,
       cable_type, color, length_m, label, notes) VALUES(?, ?, ?, '', 'virtual', ?, '', '', NULL, ?, ?)`,
      [
        userId,
        ifaceId(routerId, 'wg0'),
        ifaceId(vpsId, 'wg0'),
        'WireGuard',
        'Site-to-cloud tunnel',
        'Sample overlay link between the home router and the cloud VPS.'
      ]
    );

    return { siteId: homeId, rackId };
  });
}
