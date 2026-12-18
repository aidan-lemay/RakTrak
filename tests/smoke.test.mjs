#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (!fs.existsSync(path.join(ROOT, 'build'))) {
  console.error('build/ is missing. Run "npm run build" first.');
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, label, timeoutMs = 12000, interval = 120) {
  const start = Date.now();
  let lastErr;
  while (Date.now() - start < timeoutMs) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastErr = err;
    }
    await sleep(interval);
  }
  throw new Error(`Timed out waiting for ${label}${lastErr ? `: ${lastErr.message}` : ''}`);
}

function startServer({ dataDir, env = {} }) {
  const port = 41000 + Math.floor(Math.random() * 15000);
  const origin = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['build'], {
    cwd: ROOT,
    env: { ...process.env, DATA_DIR: dataDir, PORT: String(port), ORIGIN: origin, ...env },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let logs = '';
  child.stdout.on('data', (d) => (logs += String(d)));
  child.stderr.on('data', (d) => (logs += String(d)));
  return { child, port, origin, logs: () => logs };
}

async function stopServer(server) {
  if (!server?.child || server.child.exitCode !== null) return;
  const exited = new Promise((resolve) => server.child.once('exit', resolve));
  server.child.kill('SIGTERM');
  const done = await Promise.race([exited.then(() => true), sleep(3000).then(() => false)]);
  if (!done) server.child.kill('SIGKILL');
}

class Client {
  constructor(base) {
    this.base = base;
    this.cookies = new Map();
  }

  async raw(method, pathname, { body, headers = {}, origin } = {}) {
    const h = { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers };
    if (origin !== false && !('origin' in h)) h.origin = typeof origin === 'string' ? origin : this.base;
    const cookieHeader = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    if (cookieHeader) h.cookie = cookieHeader;
    const res = await fetch(this.base + pathname, {
      method,
      headers: h,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      redirect: 'manual'
    });
    const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const sc of setCookies) {
      const pair = sc.split(';')[0];
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1);
      if (!value) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return res;
  }

  async cmd(action, payload = {}) {
    const res = await this.raw('POST', '/api/command', { body: { action, ...payload } });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json || !json.ok) {
      const err = new Error(json?.error || `command ${action} failed with HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return json.data;
  }

  async cmdFail(action, payload, expectedStatus) {
    let caught = null;
    try {
      await this.cmd(action, payload);
    } catch (err) {
      caught = err;
    }
    assert.ok(caught, `expected ${action} to fail`);
    if (expectedStatus) assert.equal(caught.status, expectedStatus, `${action}: ${caught.message}`);
    return caught;
  }

  async page(pathname) {
    const res = await this.raw('GET', pathname);
    const body = await res.text();
    return { status: res.status, body, location: res.headers.get('location') };
  }

  async exportData() {
    const res = await this.raw('GET', '/api/export');
    assert.equal(res.status, 200);
    return res.json();
  }
}

async function health(base) {
  const res = await fetch(`${base}/api/health`);
  return res.ok;
}

async function main() {
  const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'raktrak-a-'));
  let server;
  try {
    server = startServer({ dataDir: dirA });
    const base = server.origin;
    await waitFor(() => health(base), 'server health');

    const token = await waitFor(() => {
      const m = server.logs().match(/Setup token:\s*([a-f0-9]+)/);
      return m ? m[1] : null;
    }, 'setup token in logs');
    assert.ok(token.length >= 24);

    const anon = new Client(base);
    const home = await anon.page('/');
    assert.equal(home.status, 302);
    assert.ok(home.location.includes('/setup'));
    const racksAnon = await anon.page('/racks');
    assert.equal(racksAnon.status, 302);
    assert.ok(racksAnon.location.includes('/setup'));
    await anon.cmdFail('site.create', { name: 'nope' }, 401);
    const exportAnon = await anon.raw('GET', '/api/export');
    assert.equal(exportAnon.status, 401);
    const evil = await anon.raw('POST', '/api/command', { body: { action: 'auth.login' }, origin: 'http://evil.example' });
    assert.equal(evil.status, 403);

    // Signup is closed before setup.
    const early = await anon.cmdFail('auth.signup', { email: 'x@example.test', password: 'password123' }, 403);
    assert.match(early.message, /Setup/i);

    const admin = new Client(base);
    await admin.cmdFail('setup.complete', { token: 'wrong', email: 'admin@example.test', password: 'adminpass123' }, 400);
    const bootstrap = await admin.cmd('setup.complete', {
      token,
      email: 'Admin@Example.test',
      password: 'adminpass123'
    });
    assert.equal(bootstrap.user.email, 'admin@example.test');
    assert.equal(bootstrap.user.is_admin, true);
    const racksPage = await admin.page('/racks');
    assert.equal(racksPage.status, 200);
    assert.ok(racksPage.body.includes('Racks'));
    const racksAnonAfterSetup = await anon.page('/racks');
    assert.equal(racksAnonAfterSetup.status, 302);
    assert.ok(racksAnonAfterSetup.location.includes('/login'));
    const homeAnonAfterSetup = await anon.page('/');
    assert.equal(homeAnonAfterSetup.status, 302);
    assert.ok(homeAnonAfterSetup.location.includes('/login'));

    // Second account and isolation.
    const bob = new Client(base);
    const bobSignup = await bob.cmd('auth.signup', { email: 'bob@example.test', password: 'bobpass123' });
    assert.equal(bobSignup.user.is_admin, false);
    await bob.cmdFail('settings.allowSignup', { allow: false }, 403);

    // Sites, racks, devices, collision rules.
    const homeSite = await admin.cmd('site.create', { name: 'Home', kind: 'home', notes: 'Primary' });
    const cloudSite = await admin.cmd('site.create', { name: 'Cloud', kind: 'cloud' });
    const atticArea = await admin.cmd('area.create', { site_id: homeSite.id, name: 'Attic', kind: 'room' });
    const secondArea = await admin.cmd('area.create', {
      site_id: homeSite.id,
      name: 'Second floor',
      kind: 'floor',
      color: '#3b82f6'
    });
    const cloudArea = await admin.cmd('area.create', { site_id: cloudSite.id, name: 'Cloud provider' });
    await admin.cmdFail('area.create', { site_id: homeSite.id, name: 'attic', kind: 'room' }, 400);
    await admin.cmd('area.update', { id: secondArea.id, name: 'Second floor', kind: 'floor', color: '#2563eb', notes: 'APs' });
    const layoutAreas = await admin.exportData();
    assert.equal(layoutAreas.areas.find((a) => a.id === secondArea.id).color, '#2563eb');
    await admin.cmd('area.layout', { id: secondArea.id, x: 120, y: 80, w: 360, h: 260 });
    const laidOut = await admin.exportData();
    assert.deepEqual(
      (({ x, y, w, h }) => ({ x, y, w, h }))(laidOut.areas.find((a) => a.id === secondArea.id)),
      { x: 120, y: 80, w: 360, h: 260 }
    );
    await admin.cmdFail('area.layout', { id: secondArea.id, x: 1, y: 1, w: 10, h: 10 }, 400);
    const rackMain = await admin.cmd('rack.create', { site_id: homeSite.id, name: 'Main Rack', u_height: 12 });
    const rackTiny = await admin.cmd('rack.create', { site_id: homeSite.id, name: 'Tiny', u_height: 4 });
    assert.ok(rackMain.id && rackTiny.id);
    await admin.cmdFail('rack.setArea', { id: rackMain.id, area_id: cloudArea.id }, 400);

    const switchDev = await admin.cmd('device.create', {
      site_id: homeSite.id,
      name: 'core-switch',
      role: 'Core switch',
      category: 'network',
      u_height: 1,
      mount_face: 'front',
      rack_id: rackMain.id,
      u_start: 10,
      notes: 'SECRET-NOTE'
    });
    const serverDev = await admin.cmd('device.create', {
      site_id: homeSite.id,
      name: 'server-1',
      role: 'Proxmox node',
      category: 'server',
      u_height: 2,
      mount_face: 'both',
      rack_id: rackMain.id,
      u_start: 8,
      notes: 'SERVER-NOTE'
    });
    // Front/rear face awareness: rear device can share U10.
    const rearDev = await admin.cmd('device.create', {
      site_id: homeSite.id,
      name: 'rear-pdu',
      category: 'power',
      u_height: 1,
      mount_face: 'rear',
      rack_id: rackMain.id,
      u_start: 10
    });
    const frontConflict = await admin.cmdFail(
      'device.create',
      { site_id: homeSite.id, name: 'front-extra', u_height: 1, mount_face: 'front', rack_id: rackMain.id, u_start: 10 },
      400
    );
    assert.match(frontConflict.message, /Overlaps/);
    await admin.cmdFail('device.create', { site_id: homeSite.id, name: 'too-tall', u_height: 3, rack_id: rackMain.id, u_start: 11 }, 400);
    await admin.cmdFail(
      'device.update',
      { id: switchDev.id, name: 'core-switch', mount_face: 'both', u_height: 1, category: 'network' },
      400
    );
    await admin.cmd('device.unplace', { id: rearDev.id });
    await admin.cmd('device.update', {
      id: switchDev.id,
      name: 'core-switch',
      role: 'Core switch',
      category: 'network',
      make: 'Ubi',
      model: 'USW',
      u_height: 1,
      mount_face: 'both',
      status: 'installed',
      notes: 'SECRET-NOTE'
    });
    const unplaced = await admin.cmd('device.create', {
      site_id: homeSite.id,
      name: 'extra-peer',
      category: 'server',
      area_id: atticArea.id,
      u_height: 1,
      mount_face: 'both',
      notes: 'OUT-OF-SCOPE-NOTE'
    });
    await admin.cmdFail('device.setArea', { id: unplaced.id, area_id: cloudArea.id }, 400);
    const cloudDev = await admin.cmd('device.create', {
      site_id: cloudSite.id,
      name: 'vps-1',
      category: 'server',
      area_id: cloudArea.id,
      u_height: 1,
      notes: 'cloud'
    });
    await admin.cmdFail('device.place', { id: serverDev.id, rack_id: rackTiny.id, u_start: 4 }, 400);

    // Area assignment: editable while unracked, cleared when racked, inherited from rack on unplace.
    const locDev = await admin.cmd('device.create', {
      site_id: homeSite.id,
      name: 'attic-switch',
      category: 'network',
      area_id: atticArea.id
    });
    let locWs = await admin.exportData();
    assert.equal(locWs.devices.find((d) => d.id === locDev.id).area_id, atticArea.id);
    await admin.cmd('device.update', {
      id: locDev.id,
      name: 'attic-switch',
      category: 'network',
      area_id: secondArea.id
    });
    locWs = await admin.exportData();
    assert.equal(locWs.devices.find((d) => d.id === locDev.id).area_id, secondArea.id);
    await admin.cmd('rack.setArea', { id: rackTiny.id, area_id: atticArea.id });
    await admin.cmd('device.place', { id: locDev.id, rack_id: rackTiny.id, u_start: 1 });
    locWs = await admin.exportData();
    const placedLoc = locWs.devices.find((d) => d.id === locDev.id);
    assert.equal(placedLoc.rack_id, rackTiny.id);
    assert.equal(placedLoc.area_id, null);
    await admin.cmd('device.unplace', { id: locDev.id });
    locWs = await admin.exportData();
    assert.equal(locWs.devices.find((d) => d.id === locDev.id).area_id, atticArea.id);
    await admin.cmd('rack.setArea', { id: rackTiny.id, area_id: null });
    await admin.cmd('device.delete', { id: locDev.id });
    const tempArea = await admin.cmd('area.create', { site_id: homeSite.id, name: 'Temp area' });
    await admin.cmd('area.delete', { id: tempArea.id });
    const afterAreaDelete = await admin.exportData();
    assert.ok(!afterAreaDelete.areas.some((a) => a.id === tempArea.id));

    // Cascade placement: dragged device takes slot and pushes same-face devices down.
    const rackCascade = await admin.cmd('rack.create', { site_id: homeSite.id, name: 'Cascade Rack', u_height: 6 });
    const cascadeMover = await admin.cmd('device.create', {
      site_id: homeSite.id,
      name: 'cascade-mover',
      u_height: 1,
      mount_face: 'front'
    });
    const cascadeTop = await admin.cmd('device.create', {
      site_id: homeSite.id,
      name: 'cascade-top',
      u_height: 1,
      mount_face: 'front',
      rack_id: rackCascade.id,
      u_start: 3
    });
    const cascadeBottom = await admin.cmd('device.create', {
      site_id: homeSite.id,
      name: 'cascade-bottom',
      u_height: 1,
      mount_face: 'front',
      rack_id: rackCascade.id,
      u_start: 2
    });
    const cascadeRear = await admin.cmd('device.create', {
      site_id: homeSite.id,
      name: 'cascade-rear',
      u_height: 1,
      mount_face: 'rear',
      rack_id: rackCascade.id,
      u_start: 3
    });
    const cascadeRes = await admin.cmd('device.placeCascade', {
      id: cascadeMover.id,
      rack_id: rackCascade.id,
      u_start: 3
    });
    assert.equal(cascadeRes.moved.length, 2);
    let cascadeWs = await admin.exportData();
    assert.equal(cascadeWs.devices.find((d) => d.id === cascadeMover.id).u_start, 3);
    assert.equal(cascadeWs.devices.find((d) => d.id === cascadeTop.id).u_start, 2);
    assert.equal(cascadeWs.devices.find((d) => d.id === cascadeBottom.id).u_start, 1);
    assert.equal(cascadeWs.devices.find((d) => d.id === cascadeRear.id).u_start, 3);
    const cascadeFail = await admin.cmdFail(
      'device.placeCascade',
      { id: cascadeMover.id, rack_id: rackCascade.id, u_start: 1 },
      400
    );
    assert.match(cascadeFail.message, /No space below/);
    cascadeWs = await admin.exportData();
    assert.equal(cascadeWs.devices.find((d) => d.id === cascadeMover.id).u_start, 3);
    await admin.cmd('device.unplace', { id: cascadeMover.id });
    await admin.cmd('device.unplace', { id: cascadeTop.id });
    await admin.cmd('device.unplace', { id: cascadeBottom.id });
    await admin.cmd('device.unplace', { id: cascadeRear.id });

    // KVM drawer and IP-KVM device categories with KVM/console port kinds.
    const kvmDrawer = await admin.cmd('device.create', {
      site_id: homeSite.id,
      name: 'kvm-drawer',
      category: 'kvm drawer',
      u_height: 1
    });
    await admin.cmd('interface.create', {
      device_id: kvmDrawer.id,
      label: 'console',
      kind: 'console',
      face: 'front'
    });
    const ipKvm = await admin.cmd('device.create', {
      site_id: homeSite.id,
      name: 'ip-kvm',
      category: 'ip-kvm',
      u_height: 1
    });
    await admin.cmd('interface.bulkCreate', {
      device_id: ipKvm.id,
      prefix: 'KVM',
      start: 1,
      count: 4,
      kind: 'kvm',
      face: 'front',
      group_name: 'Targets'
    });
    const kvmWs = await admin.exportData();
    assert.equal(kvmWs.devices.find((d) => d.id === kvmDrawer.id).category, 'kvm drawer');
    assert.equal(kvmWs.devices.find((d) => d.id === ipKvm.id).category, 'ip-kvm');
    assert.equal(kvmWs.interfaces.filter((i) => i.device_id === ipKvm.id && i.kind === 'kvm').length, 4);

    // Blank faceplates occupy space and reject ports/bays.
    const blank = await admin.cmd('spacer.create', {
      rack_id: rackCascade.id,
      name: 'Blank 1U',
      u_height: 1,
      mount_face: 'front'
    });
    assert.equal(blank.u_start, 1);
    const blankWs = await admin.exportData();
    assert.equal(blankWs.devices.find((d) => d.id === blank.id).category, 'spacer');
    await admin.cmdFail('interface.create', { device_id: blank.id, label: 'eth0', kind: 'rj45' }, 400);
    await admin.cmdFail('baySection.create', { device_id: blank.id, name: 'bays', columns: 2, count: 2 }, 400);
    await admin.cmd('device.delete', { id: blank.id });

    // Interfaces + connections.
    await admin.cmd('interface.bulkCreate', {
      device_id: switchDev.id,
      prefix: 'eth',
      start: 1,
      count: 8,
      kind: 'rj45',
      speed: '1GbE',
      face: 'front',
      group_name: 'Access'
    });
    const dupBulk = await admin.cmdFail(
      'interface.bulkCreate',
      { device_id: switchDev.id, prefix: 'eth', start: 8, count: 2, kind: 'rj45', face: 'front' },
      400
    );
    assert.match(dupBulk.message, /already exists/);
    await admin.cmd('interface.bulkCreate', {
      device_id: serverDev.id,
      prefix: 'eth',
      start: 1,
      count: 3,
      kind: 'rj45',
      speed: '1GbE',
      face: 'rear'
    });
    await admin.cmd('interface.create', {
      device_id: serverDev.id,
      label: 'wg0',
      medium: 'virtual',
      kind: 'wireguard',
      address: '10.99.0.2/24',
      notes: 'server overlay'
    });
    await admin.cmd('interface.bulkCreate', {
      device_id: unplaced.id,
      prefix: 'eth',
      start: 1,
      count: 1,
      kind: 'rj45',
      face: 'front'
    });
    const wgSwitch = await admin.cmd('interface.create', {
      device_id: switchDev.id,
      label: 'wg0',
      medium: 'virtual',
      kind: 'wireguard',
      address: '10.9.9.1/24',
      notes: 'tunnel'
    });
    const wgCloud = await admin.cmd('interface.create', {
      device_id: cloudDev.id,
      label: 'wg0',
      medium: 'virtual',
      kind: 'wireguard',
      address: '10.9.9.2/24'
    });

    const patchDev = await admin.cmd('device.create', {
      site_id: homeSite.id,
      name: 'patch-1',
      category: 'patch panel',
      u_height: 1
    });
    const patchRes = await admin.cmd('interface.bulkCreate', {
      device_id: patchDev.id,
      prefix: 'P',
      start: 1,
      count: 2,
      kind: 'rj45',
      face: 'front',
      group_name: 'Keystones',
      passthrough: true
    });
    assert.equal(patchRes.passthrough, true);
    await admin.cmdFail(
      'interface.create',
      { device_id: patchDev.id, label: 'P1', kind: 'rj45', face: 'front' },
      400
    );
    const ws0 = await admin.exportData();
    const iface = (devId, label) => ws0.interfaces.find((i) => i.device_id === devId && i.label === label).id;
    const patchIfaces = ws0.interfaces.filter((i) => i.device_id === patchDev.id);
    assert.equal(patchIfaces.length, 4);
    const p1Front = patchIfaces.find((i) => i.label === 'P1' && i.face === 'front');
    const p1Rear = patchIfaces.find((i) => i.label === 'P1' && i.face === 'rear');
    assert.ok(p1Front && p1Rear);
    assert.equal(p1Front.pair_id, p1Rear.id);
    assert.equal(p1Rear.pair_id, p1Front.id);
    await admin.cmd('connection.create', {
      a_interface_id: p1Rear.id,
      b_interface_id: iface(switchDev.id, 'eth2'),
      link_kind: 'cable',
      cable_type: 'Cat6',
      label: 'P1 rear'
    });
    await admin.cmd('connection.create', {
      a_interface_id: p1Front.id,
      b_interface_id: iface(serverDev.id, 'eth2'),
      link_kind: 'cable',
      cable_type: 'Cat6',
      label: 'P1 front'
    });
    const p1Blocked = await admin.cmdFail(
      'connection.create',
      { a_interface_id: p1Front.id, external_label: 'Another', link_kind: 'cable' },
      400
    );
    assert.match(p1Blocked.message, /already connected/);
    await admin.cmd('interface.update', {
      id: p1Front.id,
      label: 'P1-patched',
      kind: 'rj45',
      group_name: 'Keystones',
      speed: '',
      position: 1,
      notes: 'both sides sync'
    });
    const ws0Pair = await admin.exportData();
    assert.equal(ws0Pair.interfaces.filter((i) => i.id === p1Front.id || i.id === p1Rear.id).every((i) => i.label === 'P1-patched'), true);

    const cable1 = await admin.cmd('connection.create', {
      a_interface_id: iface(switchDev.id, 'eth1'),
      b_interface_id: iface(serverDev.id, 'eth1'),
      link_kind: 'cable',
      cable_type: 'Cat6',
      color: '#3b82f6',
      length_m: 1.5,
      label: 'server uplink'
    });
    const blocked = await admin.cmdFail(
      'connection.create',
      {
        a_interface_id: iface(switchDev.id, 'eth1'),
        b_interface_id: iface(serverDev.id, 'eth2'),
        link_kind: 'cable'
      },
      400
    );
    assert.match(blocked.message, /already connected/);
    const virtualLink = await admin.cmd('connection.create', {
      a_interface_id: wgSwitch.id,
      b_interface_id: wgCloud.id,
      link_kind: 'virtual',
      protocol: 'WireGuard',
      label: 'tunnel over WAN'
    });
    // Virtual interface fan-out: second link allowed.
    const wg2 = await admin.cmd('interface.create', {
      device_id: switchDev.id,
      label: 'wg1',
      medium: 'virtual',
      kind: 'wireguard'
    });
    await admin.cmd('connection.create', {
      a_interface_id: wgSwitch.id,
      b_interface_id: wg2.id,
      link_kind: 'virtual',
      protocol: 'WireGuard'
    });
    // Cable to a virtual interface is rejected.
    const badCable = await admin.cmdFail(
      'connection.create',
      { a_interface_id: wgSwitch.id, external_label: 'Nope', link_kind: 'cable' },
      400
    );
    assert.match(badCable.message, /physical ports/);
    // Cross-account access is blocked.
    await bob.cmdFail('connection.create', {
      a_interface_id: iface(switchDev.id, 'eth2'),
      external_label: 'hack',
      link_kind: 'cable'
    }, 404);
    await bob.cmdFail('device.update', { id: switchDev.id, name: 'hacked' }, 404);
    // Out-of-scope peer connection for share tests.
    const secretPeerLink = await admin.cmd('connection.create', {
      a_interface_id: iface(switchDev.id, 'eth5'),
      b_interface_id: iface(unplaced.id, 'eth1'),
      link_kind: 'cable',
      cable_type: 'Cat6',
      label: 'SECRET-LINK-LABEL'
    });
    void secretPeerLink;
    await admin.cmd('connection.create', {
      a_interface_id: iface(serverDev.id, 'eth3'),
      external_label: 'MyISP',
      link_kind: 'cable'
    });

    // Storage.
    const baysSection = await admin.cmd('baySection.create', {
      device_id: serverDev.id,
      name: '3.5" bays',
      face: 'front',
      columns: 4,
      count: 8,
      prefix: 'Bay ',
      start: 1,
      form_factor: '3.5"'
    });
    const tank = await admin.cmd('pool.create', {
      owner_device_id: serverDev.id,
      name: 'tank',
      kind: 'zfs',
      usable_capacity_gb: 36000,
      health: 'healthy',
      notes: 'POOL-NOTE'
    });
    const ws1 = await admin.exportData();
    const bayIds = ws1.bays.filter((b) => b.section_id === baysSection.id).sort((a, b) => a.position - b.position).map((b) => b.id);
    const drive1 = await admin.cmd('drive.create', {
      bay_id: bayIds[0],
      pool_id: tank.id,
      label: 'disk-1',
      make: 'Seagate',
      model: 'Exos',
      serial: 'SN-001',
      capacity_gb: 16000,
      media: 'hdd',
      interface: 'SATA',
      form_factor: '3.5"',
      status: 'healthy',
      filesystem: 'ZFS',
      role: 'tank member'
    });
    await admin.cmdFail('drive.create', {
      bay_id: bayIds[1],
      pool_id: tank.id,
      serial: 'SN-001',
      capacity_gb: 16000
    }, 400);
    const drive2 = await admin.cmd('drive.create', {
      bay_id: bayIds[1],
      pool_id: tank.id,
      label: 'disk-2',
      serial: 'SN-002',
      capacity_gb: 16000,
      media: 'hdd'
    });
    const looseDrive = await admin.cmd('drive.create', { label: 'spare-1', serial: 'SN-003', capacity_gb: 8000, media: 'ssd' });
    const drawerArea = await admin.cmd('area.create', { site_id: homeSite.id, name: 'Spare drawer', kind: 'drawer' });
    const storedDrive = await admin.cmd('drive.create', {
      area_id: drawerArea.id,
      label: 'cold-spare',
      serial: 'SN-SPARE',
      capacity_gb: 4000,
      media: 'ssd',
      status: 'spare'
    });
    let wsStored = await admin.exportData();
    assert.equal(wsStored.drives.find((d) => d.id === storedDrive.id).area_id, drawerArea.id);
    assert.equal(wsStored.drives.find((d) => d.id === storedDrive.id).bay_id, null);
    await admin.cmd('drive.setArea', { id: looseDrive.id, area_id: drawerArea.id });
    wsStored = await admin.exportData();
    assert.equal(wsStored.drives.find((d) => d.id === looseDrive.id).area_id, drawerArea.id);
    await admin.cmd('drive.setArea', { id: looseDrive.id, area_id: null });
    await admin.cmdFail('drive.setArea', { id: drive1.id, area_id: drawerArea.id }, 400);
    const tempDriveArea = await admin.cmd('area.create', { site_id: homeSite.id, name: 'Temp drive area', kind: 'drawer' });
    const tempStored = await admin.cmd('drive.create', { area_id: tempDriveArea.id, label: 'temp-stored', serial: 'SN-TEMP-ST' });
    await admin.cmd('area.delete', { id: tempDriveArea.id });
    const afterStoredAreaDelete = await admin.exportData();
    assert.equal(afterStoredAreaDelete.drives.find((d) => d.id === tempStored.id).area_id, null);
    await admin.cmdFail('drive.update', { id: looseDrive.id, bay_id: null, pool_id: tank.id, label: 'spare-1', serial: 'SN-003', capacity_gb: 8000, media: 'ssd' }, 400);
    await admin.cmdFail('drive.delete', { id: drive1.id }, 400);
    await admin.cmd('drive.pull', { id: drive1.id });
    await admin.cmd('drive.setArea', { id: drive1.id, area_id: drawerArea.id });
    let ws2 = await admin.exportData();
    let pulled = ws2.drives.find((d) => d.id === drive1.id);
    assert.equal(pulled.bay_id, null);
    assert.equal(pulled.pool_id, tank.id);
    assert.equal(pulled.area_id, drawerArea.id);
    const reinstallPayload = {
      id: drive1.id,
      bay_id: bayIds[0],
      pool_id: tank.id,
      label: pulled.label,
      make: pulled.make,
      model: pulled.model,
      serial: pulled.serial,
      capacity_gb: pulled.capacity_gb,
      media: pulled.media,
      interface: pulled.interface,
      form_factor: pulled.form_factor,
      status: pulled.status,
      filesystem: pulled.filesystem,
      role: pulled.role,
      notes: pulled.notes
    };
    await admin.cmd('drive.update', reinstallPayload);
    ws2 = await admin.exportData();
    const reinstalled = ws2.drives.find((d) => d.id === drive1.id);
    assert.equal(reinstalled.bay_id, bayIds[0]);
    assert.equal(reinstalled.area_id, null);
    // Cross-site pool member rejected.
    const cloudBays = await admin.cmd('baySection.create', {
      device_id: cloudDev.id,
      name: 'Cloud bays',
      face: 'front',
      columns: 1,
      count: 1,
      prefix: 'Bay ',
      start: 1,
      form_factor: '2.5"'
    });
    ws2 = await admin.exportData();
    const cloudBayId = ws2.bays.find((b) => b.section_id === cloudBays.id).id;
    const crossSite = await admin.cmdFail('drive.update', { ...reinstallPayload, bay_id: cloudBayId }, 400);
    assert.match(crossSite.message, /same site/);
    const bayDrive = await admin.cmd('drive.create', {
      bay_id: cloudBayId,
      area_id: drawerArea.id,
      label: 'cloud-installed',
      serial: 'SN-CLOUD-INSTALLED',
      capacity_gb: 1000
    });
    const afterBayDrive = await admin.exportData();
    const installedCloud = afterBayDrive.drives.find((d) => d.id === bayDrive.id);
    assert.equal(installedCloud.bay_id, cloudBayId);
    assert.equal(installedCloud.area_id, null);

    // Pool vdevs and RAID layouts.
    const mediaPool = await admin.cmd('pool.create', {
      owner_device_id: serverDev.id,
      name: 'media',
      kind: 'zfs',
      usable_capacity_gb: 0,
      health: 'healthy',
      vdevs: [
        { name: 'mirror-0', layout: 'mirror' },
        { name: 'raidz2-0', layout: 'raidz2' }
      ]
    });
    ws2 = await admin.exportData();
    const mediaVdevs = ws2.pool_vdevs.filter((v) => v.pool_id === mediaPool.id);
    assert.equal(mediaVdevs.length, 2);
    const mirrorVdev = mediaVdevs.find((v) => v.name === 'mirror-0');
    const raidzVdev = mediaVdevs.find((v) => v.name === 'raidz2-0');
    assert.equal(mirrorVdev.layout, 'mirror');
    assert.equal(raidzVdev.layout, 'raidz2');
    for (let i = 0; i < 6; i++) {
      await admin.cmd('drive.create', {
        bay_id: bayIds[i + 2],
        pool_id: mediaPool.id,
        vdev_id: i < 2 ? mirrorVdev.id : raidzVdev.id,
        label: `md-${i + 1}`,
        serial: `MD-00${i + 1}`,
        capacity_gb: 4000,
        media: 'ssd'
      });
    }
    ws2 = await admin.exportData();
    assert.equal(ws2.drives.filter((d) => d.vdev_id === mirrorVdev.id).length, 2);
    assert.equal(ws2.drives.filter((d) => d.vdev_id === raidzVdev.id).length, 4);
    const wrongVdev = await admin.cmdFail(
      'drive.update',
      { ...reinstallPayload, vdev_id: mirrorVdev.id },
      400
    );
    assert.match(wrongVdev.message, /Vdev does not belong/);
    const removeUsedVdev = await admin.cmdFail(
      'pool.update',
      {
        id: mediaPool.id,
        name: 'media',
        kind: 'zfs',
        usable_capacity_gb: 0,
        health: 'healthy',
        notes: '',
        vdevs: [{ id: raidzVdev.id, name: 'raidz2-0', layout: 'raidz2' }]
      },
      400
    );
    assert.match(removeUsedVdev.message, /Move drives out/);
    await admin.cmdFail(
      'pool.update',
      {
        id: mediaPool.id,
        name: 'media',
        kind: 'zfs',
        usable_capacity_gb: 0,
        health: 'healthy',
        notes: '',
        vdevs: [{ id: mirrorVdev.id, name: 'mirror-0', layout: 'raidz9' }]
      },
      400
    );
    const mediaStoragePage = await admin.page('/storage');
    assert.equal(mediaStoragePage.status, 200);
    assert.ok(mediaStoragePage.body.includes('12 TB'));
    assert.ok(mediaStoragePage.body.includes('24 TB'));
    assert.ok(mediaStoragePage.body.includes('raidz2-0'));

    // Templates.
    const devTpl = await admin.cmd('template.create', { kind: 'device', source_id: serverDev.id });
    const clone = await admin.cmd('template.instantiate', { id: devTpl.id, site_id: homeSite.id, name: 'server-clone' });
    ws2 = await admin.exportData();
    const cloned = ws2.devices.find((d) => d.id === clone.id);
    assert.equal(cloned.name, 'server-clone');
    assert.equal(cloned.rack_id, null);
    assert.equal(cloned.status, 'spare');
    const cloneIfaces = ws2.interfaces.filter((i) => i.device_id === clone.id);
    assert.equal(cloneIfaces.length, 4);
    assert.ok(cloneIfaces.some((i) => i.label === 'wg0' && i.address === ''));
    const cloneSections = ws2.bay_sections.filter((s) => s.device_id === clone.id);
    assert.equal(cloneSections.length, 1);
    assert.equal(ws2.bays.filter((b) => b.section_id === cloneSections[0].id).length, 8);

    const patchTpl = await admin.cmd('template.create', { kind: 'device', source_id: patchDev.id });
    const patchClone = await admin.cmd('template.instantiate', { id: patchTpl.id, site_id: homeSite.id, name: 'patch-clone' });
    ws2 = await admin.exportData();
    const patchCloneIfaces = ws2.interfaces.filter((i) => i.device_id === patchClone.id);
    assert.equal(patchCloneIfaces.length, 4);
    const clonedP1 = patchCloneIfaces.filter((i) => i.label === 'P1-patched');
    assert.equal(clonedP1.length, 2);
    assert.equal(clonedP1[0].pair_id, clonedP1[1].id);
    assert.equal(clonedP1[1].pair_id, clonedP1[0].id);

    const rackTpl = await admin.cmd('template.create', { kind: 'rack', source_id: rackMain.id });
    const rackCopy = await admin.cmd('template.instantiate', { id: rackTpl.id, site_id: cloudSite.id, name: 'Copied Rack' });
    ws2 = await admin.exportData();
    assert.ok(ws2.racks.some((r) => r.id === rackCopy.id && r.site_id === cloudSite.id));
    const copiedDevices = ws2.devices.filter((d) => d.rack_id === rackCopy.id);
    assert.equal(copiedDevices.length, 2); // switch and server (rear-pdu was unplaced)
    const copiedConns = ws2.connections.filter((c) => {
      const a = ws2.interfaces.find((i) => i.id === c.a_interface_id);
      return a && copiedDevices.some((d) => d.id === a.device_id);
    });
    assert.equal(copiedConns.length, 2); // internal cable + local virtual link; external and out-of-scope links excluded

    const sectionTpl = await admin.cmd('template.create', { kind: 'bay_section', source_id: baysSection.id });
    const clone2 = await admin.cmd('template.instantiate', { id: devTpl.id, site_id: homeSite.id, name: 'server-clone-2' });
    await admin.cmd('template.instantiate', { id: sectionTpl.id, device_id: clone2.id });
    ws2 = await admin.exportData();
    const clone2Sections = ws2.bay_sections.filter((s) => s.device_id === clone2.id);
    assert.equal(clone2Sections.length, 2);
    assert.equal(ws2.bays.filter((b) => b.section_id === clone2Sections[1].id).length, 8);

    const poolTpl = await admin.cmd('template.create', { kind: 'pool', source_id: tank.id });
    await admin.cmd('template.instantiate', { id: poolTpl.id, owner_device_id: clone2.id, name: 'clone-pool' });
    ws2 = await admin.exportData();
    const clonedPool = ws2.pools.find((p) => p.name === 'clone-pool');
    assert.equal(clonedPool.owner_device_id, clone2.id);
    assert.equal(clonedPool.usable_capacity_gb, 0);
    assert.equal(clonedPool.health, 'unknown');
    assert.equal(ws2.pool_vdevs.filter((v) => v.pool_id === clonedPool.id).length, 1);
    const mediaTpl = await admin.cmd('template.create', { kind: 'pool', source_id: mediaPool.id });
    const mediaClone = await admin.cmd('template.instantiate', {
      id: mediaTpl.id,
      owner_device_id: clone2.id,
      name: 'media-clone'
    });
    ws2 = await admin.exportData();
    const mediaCloneVdevs = ws2.pool_vdevs.filter((v) => v.pool_id === mediaClone.id);
    assert.equal(mediaCloneVdevs.length, 2);
    assert.ok(mediaCloneVdevs.some((v) => v.layout === 'mirror'));
    assert.ok(mediaCloneVdevs.some((v) => v.layout === 'raidz2'));

    // Public sharing (read-only, scoped, redacted).
    const shareRack = await admin.cmd('share.create', { resource_type: 'rack', resource_id: rackMain.id });
    assert.ok(shareRack.token.length >= 20);
    const shareRackNotes = await admin.cmd('share.create', {
      resource_type: 'rack',
      resource_id: rackMain.id,
      show_notes: true,
      show_serials: true
    });
    const pub = new Client(base);
    const pubDefault = await pub.page(`/s/${shareRack.token}`);
    assert.equal(pubDefault.status, 200);
    assert.ok(pubDefault.body.includes('Main Rack'));
    assert.ok(pubDefault.body.includes('core-switch'));
    assert.ok(pubDefault.body.includes('MyISP'));
    for (const secret of ['SECRET-NOTE', 'SN-001', '10.9.9.1', 'SECRET-LINK-LABEL', 'extra-peer', 'OUT-OF-SCOPE-NOTE', 'POOL-NOTE']) {
      assert.ok(!pubDefault.body.includes(secret), `public page leaked ${secret}`);
    }
    assert.ok(pubDefault.body.includes('External'));
    const pubFull = await pub.page(`/s/${shareRackNotes.token}`);
    assert.equal(pubFull.status, 200);
    assert.ok(pubFull.body.includes('SECRET-NOTE'));
    assert.ok(pubFull.body.includes('SN-001'));
    assert.ok(pubFull.body.includes('10.9.9.1'));

    // Share lifecycle: revoke, restore, rotate.
    await admin.cmd('share.revoke', { id: shareRack.id, revoked: true });
    assert.equal((await pub.page(`/s/${shareRack.token}`)).status, 404);
    await admin.cmd('share.revoke', { id: shareRack.id, revoked: false });
    assert.equal((await pub.page(`/s/${shareRack.token}`)).status, 200);
    const rotated = await admin.cmd('share.regenerate', { id: shareRack.id });
    assert.notEqual(rotated.token, shareRack.token);
    assert.equal((await pub.page(`/s/${shareRack.token}`)).status, 404);
    assert.equal((await pub.page(`/s/${rotated.token}`)).status, 200);
    await admin.cmd('share.update', { id: shareRack.id, show_notes: true });
    const pubUpdated = await pub.page(`/s/${rotated.token}`);
    assert.ok(pubUpdated.body.includes('SECRET-NOTE'));
    const pastDate = await admin.cmdFail('share.create', {
      resource_type: 'site',
      resource_id: homeSite.id,
      expires_at: '2020-01-01'
    }, 400);
    assert.match(pastDate.message, /future/);

    const shareDevice = await admin.cmd('share.create', { resource_type: 'device', resource_id: serverDev.id });
    const pubDevice = await pub.page(`/s/${shareDevice.token}`);
    assert.equal(pubDevice.status, 200);
    assert.ok(pubDevice.body.includes('server-1'));
    assert.ok(pubDevice.body.includes('disk-1'));
    assert.ok(!pubDevice.body.includes('SN-001'));
    assert.ok(!pubDevice.body.includes('SECRET-LINK-LABEL'));

    const shareSite = await admin.cmd('share.create', { resource_type: 'site', resource_id: homeSite.id });
    const pubSite = await pub.page(`/s/${shareSite.token}`);
    assert.equal(pubSite.status, 200);
    assert.ok(pubSite.body.includes('Home'));
    assert.ok(pubSite.body.includes('Attic')); // unracked devices grouped by area
    assert.ok(pubSite.body.includes('Spare drawer'));
    assert.ok(pubSite.body.includes('cold-spare'));
    assert.ok(!pubSite.body.includes('vps-1')); // belongs to another site
    const drawerRack = await admin.cmd('rack.create', {
      site_id: homeSite.id,
      area_id: drawerArea.id,
      name: 'Drawer Rack',
      u_height: 4
    });
    const shareDrawerRack = await admin.cmd('share.create', { resource_type: 'rack', resource_id: drawerRack.id });
    const pubDrawerRack = await pub.page(`/s/${shareDrawerRack.token}`);
    assert.equal(pubDrawerRack.status, 200);
    assert.ok(pubDrawerRack.body.includes('Drawer Rack'));
    assert.ok(!pubDrawerRack.body.includes('cold-spare'));

    const shareTpl = await admin.cmd('share.create', { resource_type: 'template', resource_id: rackTpl.id });
    const pubTpl = await pub.page(`/s/${shareTpl.token}`);
    assert.equal(pubTpl.status, 200);
    assert.ok(pubTpl.body.includes('Main Rack'));

    // SSR pages render for all app routes.
    for (const route of ['/', '/racks', '/areas', '/connections', '/storage', '/templates', '/shares', '/settings']) {
      const page = await admin.page(route);
      assert.equal(page.status, 200, `${route} returned ${page.status}`);
    }
    const dashboardPage = await admin.page('/');
    assert.ok(dashboardPage.body.includes('Dashboard'));
    assert.ok(dashboardPage.body.includes('All devices'));
    assert.ok(dashboardPage.body.includes('Main Rack'));
    assert.ok(dashboardPage.body.includes('server-1'));
    const connectionsPage = await admin.page('/connections');
    assert.ok(connectionsPage.body.includes('server uplink'));
    assert.ok(connectionsPage.body.includes('extra-peer (Attic)'));
    assert.ok((await admin.page('/storage')).body.includes('disk-1'));
    const racksPageWithLocation = await admin.page('/racks');
    assert.ok(racksPageWithLocation.body.includes('Unracked'));
    assert.ok(racksPageWithLocation.body.includes('Attic'));
    const areasPage = await admin.page('/areas');
    assert.ok(areasPage.body.includes('Attic'));
    assert.ok(areasPage.body.includes('Second floor'));
    assert.ok((await admin.page('/templates')).body.includes('Main Rack'));
    assert.ok((await admin.page('/shares')).body.includes(rotated.token));

    // Backup export/import round-trip after sharing.
    const backup = await admin.exportData();
    assert.equal(backup.format, 'raktrak-backup');
    assert.equal(backup.version, 5);
    const before = {
      sites: backup.sites.length,
      areas: backup.areas.length,
      racks: backup.racks.length,
      devices: backup.devices.length,
      interfaces: backup.interfaces.length,
      connections: backup.connections.length,
      drives: backup.drives.length,
      pools: backup.pools.length,
      pool_vdevs: backup.pool_vdevs.length,
      templates: backup.templates.length
    };
    await admin.cmd('site.create', { name: 'Temp to be replaced' });
    const imported = await admin.cmd('backup.import', { data: backup });
    assert.equal(imported.summary.sites, before.sites);
    const restored = await admin.exportData();
    for (const key of Object.keys(before)) assert.equal(restored[key].length, before[key], `count mismatch for ${key}`);
    const restoredDrive = restored.drives.find((d) => d.serial === 'SN-001');
    assert.ok(restoredDrive);
    assert.ok(restoredDrive.bay_id != null);
    assert.ok(restoredDrive.pool_id != null);
    assert.ok(restoredDrive.vdev_id != null);
    assert.equal(restored.pool_vdevs.find((v) => v.id === restoredDrive.vdev_id).pool_id, restoredDrive.pool_id);
    assert.ok(restored.interfaces.some((i) => i.address === '10.9.9.1/24'));
    const restoredPatch = restored.devices.find((d) => d.name === 'patch-1');
    const restoredPatchIfaces = restored.interfaces.filter((i) => i.device_id === restoredPatch.id);
    assert.equal(restoredPatchIfaces.filter((i) => i.label === 'P1-patched').length, 2);
    assert.equal(restoredPatchIfaces.find((i) => i.id === restoredPatchIfaces[0].pair_id).pair_id, restoredPatchIfaces[0].id);
    const restoredHome = restored.sites.find((s) => s.name === 'Home');
    const restoredAttic = restored.areas.find((a) => a.name === 'Attic' && a.site_id === restoredHome.id);
    assert.ok(restoredAttic);
    assert.equal(restored.devices.find((d) => d.name === 'extra-peer').area_id, restoredAttic.id);
    assert.equal(restored.devices.find((d) => d.name === 'vps-1').area_id, restored.areas.find((a) => a.name === 'Cloud provider').id);
    const restoredDrawer = restored.areas.find((a) => a.name === 'Spare drawer');
    assert.ok(restoredDrawer);
    assert.equal(restored.drives.find((d) => d.label === 'cold-spare').area_id, restoredDrawer.id);
    assert.equal((await admin.page('/shares')).body.includes('No public links yet.'), true);
    await admin.cmdFail('backup.import', { data: { format: 'nope' } }, 400);
    await admin.cmdFail('backup.import', { data: { format: 'raktrak-backup', version: 1 } }, 400);
    const stillRestored = await admin.exportData();
    assert.equal(stillRestored.sites.length, before.sites);
    const unplacedRestored = restored.devices.find((d) => d.rack_id == null);
    assert.ok(unplacedRestored, 'expected an unplaced device in the restored workspace');
    const unplacedShare = await admin.cmd('share.create', {
      resource_type: 'device',
      resource_id: unplacedRestored.id
    });
    const pubUnplaced = await pub.page(`/s/${unplacedShare.token}`);
    assert.equal(pubUnplaced.status, 200);
    assert.ok(pubUnplaced.body.includes(unplacedRestored.name));
    // Second user inventory untouched by admin's replacement.
    const bobExport = await bob.exportData();
    assert.equal(bobExport.sites.length, 0);

    // Device config export/import (merge, serial conflicts, clear conflicts).
    const homeRestored = restored.sites.find((s) => s.name === 'Home');
    const serverRestored = restored.devices.find((d) => d.name === 'server-1');
    const cfg = await admin.cmd('config.export', { id: serverRestored.id });
    assert.equal(cfg.format, 'raktrak-device-config');
    assert.equal(cfg.version, 1);
    assert.equal(cfg.device.name, 'server-1');
    assert.equal(cfg.interfaces.length, 4);
    assert.equal(cfg.bay_sections.length, 1);
    assert.equal(cfg.drives.length, 8);
    assert.equal(cfg.pools.length, 2);
    const cfgP1 = cfg.interfaces.find((i) => i.label === 'eth1');
    assert.ok(cfgP1);
    assert.ok(!('user_id' in cfg.drives[0]));
    const cfgCreate = await admin.cmd('config.import', { data: cfg, site_id: homeRestored.id });
    assert.equal(cfgCreate.created_device, true);
    assert.equal(cfgCreate.interfaces_created, 4);
    assert.equal(cfgCreate.sections_created, 1);
    assert.equal(cfgCreate.bays_created, 8);
    assert.equal(cfgCreate.pools_created, 2);
    assert.equal(cfgCreate.vdevs_created, 3);
    assert.equal(cfgCreate.drives_created, 0);
    assert.equal(cfgCreate.serial_conflicts, 8);
    assert.equal(cfgCreate.drives_skipped, 8);
    const cfgRetry = await admin.cmd('config.import', {
      data: cfg,
      device_id: cfgCreate.device_id,
      clear_serial_conflicts: true
    });
    assert.equal(cfgRetry.interfaces_skipped, 4);
    assert.equal(cfgRetry.sections_created, 0);
    assert.equal(cfgRetry.bays_created, 0);
    assert.equal(cfgRetry.pools_created, 0);
    assert.equal(cfgRetry.vdevs_created, 0);
    assert.equal(cfgRetry.drives_created, 8);
    assert.equal(cfgRetry.serial_conflicts, 8);
    const cfgWs = await admin.exportData();
    const cfgDrives = cfgWs.drives.filter(
      (d) => d.bay_id != null && cfgWs.bays.some((b) => b.id === d.bay_id && cfgWs.bay_sections.some((s) => s.id === b.section_id && s.device_id === cfgCreate.device_id))
    );
    assert.equal(cfgDrives.length, 8);
    assert.ok(cfgDrives.every((d) => d.serial === ''));
    assert.ok(cfgDrives.every((d) => d.vdev_id != null && cfgWs.pool_vdevs.some((v) => v.id === d.vdev_id && v.pool_id === d.pool_id)));
    await admin.cmdFail('config.import', { data: { format: 'nope' }, site_id: homeRestored.id }, 400);
    await admin.cmdFail('config.export', { id: 999999 }, 404);
    // Template files round-trip.
    const rackTemplate = restored.templates.find((t) => t.kind === 'rack');
    const tplFile = await admin.cmd('template.export', { id: rackTemplate.id });
    assert.equal(tplFile.format, 'raktrak-template');
    assert.equal(tplFile.kind, 'rack');
    const importedTpl = await admin.cmd('template.import', { data: tplFile });
    assert.ok(importedTpl.id);
    await admin.cmdFail('template.import', { data: { format: 'raktrak-template', version: 1, kind: 'nope', name: 'x', payload: {} } }, 400);
    await admin.cmdFail('template.import', { data: { format: 'nope' } }, 400);
    // Backup v1 compatibility: restores with default vdevs and drive memberships.
    const v1Backup = { ...backup, version: 1 };
    delete v1Backup.pool_vdevs;
    const v1Imported = await admin.cmd('backup.import', { data: v1Backup });
    assert.equal(v1Imported.summary.pool_vdevs, backup.pools.length);
    const v1Ws = await admin.exportData();
    assert.equal(v1Ws.pool_vdevs.length, backup.pools.length);
    const v1PoolDrives = v1Ws.drives.filter((d) => d.pool_id != null);
    assert.ok(v1PoolDrives.length > 0);
    assert.ok(v1PoolDrives.every((d) => d.vdev_id != null));
    // Backup v2 compatibility: accepts file but ignores the newer area fields.
    const v2Backup = { ...backup, version: 2 };
    const v2Imported = await admin.cmd('backup.import', { data: v2Backup });
    assert.equal(v2Imported.summary.devices, backup.devices.length);
    const v2Ws = await admin.exportData();
    assert.equal(v2Ws.devices.find((d) => d.name === 'extra-peer').area_id, null);
    // Backup v3 compatibility: converts legacy device location strings into areas.
    const v3Backup = { ...backup, version: 3 };
    delete v3Backup.areas;
    v3Backup.devices = backup.devices.map((d) => {
      const { area_id, ...rest } = d;
      return d.name === 'extra-peer' ? { ...rest, location: 'Attic' } : { ...rest, location: '' };
    });
    const v3Imported = await admin.cmd('backup.import', { data: v3Backup });
    assert.equal(v3Imported.summary.devices, backup.devices.length);
    const v3Ws = await admin.exportData();
    const v3Peer = v3Ws.devices.find((d) => d.name === 'extra-peer');
    assert.ok(v3Peer.area_id != null);
    assert.equal(v3Ws.areas.find((a) => a.id === v3Peer.area_id).name, 'Attic');
    // Backup v4 compatibility: accepts the file but ignores stored drive areas.
    const v4Imported = await admin.cmd('backup.import', { data: { ...backup, version: 4 } });
    assert.equal(v4Imported.summary.drives, backup.drives.length);
    const v4Ws = await admin.exportData();
    assert.ok(v4Ws.drives.every((d) => d.area_id == null));

    // Sample data.
    const sample = await admin.cmd('sample.load');
    assert.ok(sample.siteId);
    await admin.cmdFail('sample.load', {}, 400);
    const withSample = await admin.exportData();
    assert.ok(withSample.sites.some((s) => s.name === 'Sample Homelab' && s.kind === 'home'));
    assert.ok(withSample.sites.some((s) => s.kind === 'cloud'));
    assert.ok(withSample.racks.some((r) => r.name === 'Main Rack' && r.u_height === 12));
    assert.ok(withSample.devices.some((d) => d.name === 'truenas-01' && d.u_height === 3));
    assert.ok(withSample.drives.some((d) => d.pool_id != null && d.bay_id != null));
    const sampleShelf = withSample.areas.find((a) => a.name === 'Spare shelf' && a.kind === 'shelf');
    assert.ok(sampleShelf);
    assert.equal(withSample.drives.find((d) => d.serial === 'SAMPLE-SPARE-01').area_id, sampleShelf.id);
    assert.ok(
      withSample.connections.some((c) => c.link_kind === 'virtual' && c.protocol === 'WireGuard'),
      'sample virtual link missing'
    );
    const sampleRackPage = await admin.page('/racks');
    assert.equal(sampleRackPage.status, 200);

    // Signup toggle, password change, session invalidation, CLI reset.
    await admin.cmd('settings.allowSignup', { allow: false });
    await anon.cmdFail('auth.signup', { email: 'carol@example.test', password: 'carolpass123' }, 403);
    await admin.cmd('settings.allowSignup', { allow: true });
    const carol = new Client(base);
    await carol.cmd('auth.signup', { email: 'carol@example.test', password: 'carolpass123' });

    const adminSecond = new Client(base);
    await adminSecond.cmd('auth.login', { email: 'admin@example.test', password: 'adminpass123' });
    await adminSecond.cmdFail('auth.changePassword', { current: 'wrong', next: 'newadminpass' }, 400);
    await admin.cmd('auth.changePassword', { current: 'adminpass123', next: 'newadminpass' });
    await adminSecond.cmdFail('site.create', { name: 'should fail' }, 401);
    assert.equal((await admin.page('/racks')).status, 200);
    await anon.cmdFail('auth.login', { email: 'admin@example.test', password: 'adminpass123' }, 401);
    const adminNew = new Client(base);
    await adminNew.cmd('auth.login', { email: 'admin@example.test', password: 'newadminpass' });

    // CLI reset while server is running (idle WAL DB).
    execFileSync(process.execPath, ['scripts/reset-password.mjs', 'admin@example.test', 'cliresetpass'], {
      cwd: ROOT,
      env: { ...process.env, DATA_DIR: dirA },
      stdio: 'pipe'
    });
    const adminCli = new Client(base);
    await adminCli.cmd('auth.login', { email: 'admin@example.test', password: 'cliresetpass' });
    assert.equal((await adminCli.page('/racks')).status, 200);

    await adminCli.cmd('auth.logout');
    const afterLogout = await adminCli.page('/racks');
    assert.equal(afterLogout.status, 302);

    console.log('smoke test passed');
  } finally {
    await stopServer(server);
    fs.rmSync(dirA, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
