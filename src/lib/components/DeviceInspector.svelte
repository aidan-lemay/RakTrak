<script>
  import { command } from '$lib/api';
  import Modal from '$lib/components/Modal.svelte';
  import ConnectionForm from '$lib/components/ConnectionForm.svelte';
  import DriveEditor from '$lib/components/DriveEditor.svelte';
  import { driveState, formatGb, poolHealthBadge } from '$lib/format';
  import { calculatePoolCapacity } from '$lib/storage';
  import { downloadJson, safeFilename } from '$lib/download';
  import {
    BAY_TEMPLATES,
    DEVICE_CATEGORIES,
    DEVICE_STATUSES,
    MOUNT_FACES,
    PORT_KINDS,
    VIRTUAL_KINDS
  } from '$lib/types';

  let { device, ws, onnotify = () => {}, ondelete = () => {}, onselect = () => {} } = $props();

  function fieldsOf(d) {
    return {
      name: d.name ?? '',
      role: d.role ?? '',
      category: d.category ?? '',
      area_id: d.area_id != null ? String(d.area_id) : '',
      make: d.make ?? '',
      model: d.model ?? '',
      u_height: Number(d.u_height) || 1,
      mount_face: d.mount_face ?? 'both',
      status: d.status ?? '',
      notes: d.notes ?? ''
    };
  }

  let isSpacer = $derived(device.category === 'spacer');
  let isKvmDrawer = $derived(device.category === 'kvm drawer');
  let isIpKvm = $derived(device.category === 'ip-kvm');
  let tabs = $derived([
    { key: 'overview', label: 'Overview' },
    ...(isSpacer
      ? []
      : [
          { key: 'interfaces', label: 'Interfaces' },
          { key: 'storage', label: 'Bays & disks' }
        ])
  ]);
  let tab = $state('overview');
  let draft = $state(fieldsOf(device));
  let baseline = $state(fieldsOf(device));
  let placeRackId = $state('');
  let placeU = $state(1);
  let busy = $state(false);
  let isMaximized = $state(false);
  let showClosePrompt = $state(false);
  let lastDeviceSnap = '';

  let showBulk = $state(false);
  let bulk = $state({
    prefix: 'eth',
    start: 1,
    count: 8,
    kind: 'rj45',
    speed: '1GbE',
    face: 'front',
    group_name: '',
    passthrough: false
  });
  let showVirtual = $state(false);
  let virtualForm = $state({ label: '', kind: 'wireguard', address: '', notes: '' });
  let editingIface = $state(null);
  let ifaceForm = $state({});
  let connectPreset = $state(null);
  let editConnection = $state(null);
  let showBayForm = $state(false);
  let bayForm = $state({ name: '3.5" bays', face: 'front', columns: 4, count: 4, prefix: 'Bay ', start: 1, form_factor: '3.5"' });
  let driveModal = $state(null);
  let showImportConfig = $state(false);
  let importConfig = $state({
    data: null,
    filename: '',
    replace_interfaces: false,
    replace_bays: false,
    clear_serial_conflicts: false
  });
  let configError = $state('');
  let configBusy = $state(false);

  $effect(() => {
    const fields = fieldsOf(device);
    const snap = JSON.stringify({ ...fields, rack_id: device.rack_id ?? null, u_start: device.u_start ?? null });
    if (snap === lastDeviceSnap) return;
    lastDeviceSnap = snap;
    baseline = fields;
    draft = { ...fields };
    placeRackId = device.rack_id ?? '';
    placeU = device.u_start ?? 1;
  });

  let dirty = $derived(JSON.stringify(fieldsOf(draft)) !== JSON.stringify(fieldsOf(baseline)));

  let site = $derived(ws.sites.find((s) => s.id === device.site_id) || null);
  let siteAreas = $derived(ws.areas.filter((a) => a.site_id === device.site_id));
  let deviceArea = $derived(ws.areas.find((a) => a.id === device.area_id) || null);
  let siteRacks = $derived(ws.racks.filter((r) => r.site_id === device.site_id));
  let currentRack = $derived(ws.racks.find((r) => r.id === device.rack_id) || null);
  let unplaced = $derived(device.rack_id == null);

  let deviceIfaces = $derived(ws.interfaces.filter((i) => i.device_id === device.id));
  let physicalIfaces = $derived(
    deviceIfaces
      .filter((i) => i.medium === 'physical')
      .sort(
        (a, b) =>
          (a.face === b.face ? 0 : a.face === 'front' ? -1 : 1) ||
          (a.position || 9999) - (b.position || 9999) ||
          a.sort_order - b.sort_order ||
          a.id - b.id
      )
  );
  let unpairedPhysical = $derived(physicalIfaces.filter((i) => i.pair_id == null));
  let pairedPorts = $derived.by(() => {
    const groups = new Map();
    for (const i of physicalIfaces) {
      if (i.pair_id == null) continue;
      const key = Math.min(i.id, i.pair_id);
      if (!groups.has(key)) groups.set(key, { key, front: null, rear: null });
      groups.get(key)[i.face] = i;
    }
    return [...groups.values()]
      .map((g) => {
        const primary = g.front || g.rear;
        return {
          key: g.key,
          front: g.front,
          rear: g.rear,
          primary,
          label: primary?.label || 'Port',
          kind: primary?.kind || '',
          speed: primary?.speed || '',
          group_name: primary?.group_name || '',
          position: primary?.position || 0
        };
      })
      .sort((a, b) => (a.position || 9999) - (b.position || 9999) || a.key - b.key);
  });
  let virtualIfaces = $derived(deviceIfaces.filter((i) => i.medium === 'virtual').sort((a, b) => a.sort_order - b.sort_order || a.id - b.id));
  let ifaceById = $derived(new Map(ws.interfaces.map((i) => [i.id, i])));
  let deviceById = $derived(new Map(ws.devices.map((d) => [d.id, d])));

  let deviceSections = $derived.by(() => {
    const driveByBay = new Map();
    for (const d of ws.drives) if (d.bay_id != null) driveByBay.set(d.bay_id, d);
    const baysBySection = new Map();
    for (const b of ws.bays) {
      if (!baysBySection.has(b.section_id)) baysBySection.set(b.section_id, []);
      baysBySection.get(b.section_id).push(b);
    }
    for (const list of baysBySection.values()) list.sort((a, b) => a.position - b.position || a.id - b.id);
    return ws.bay_sections
      .filter((s) => s.device_id === device.id)
      .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id)
      .map((s) => ({
        ...s,
        bayList: (baysBySection.get(s.id) || []).map((b) => ({ ...b, drive: driveByBay.get(b.id) || null }))
      }));
  });
  let deviceDrives = $derived(
    deviceSections.flatMap((s) =>
      s.bayList
        .filter((b) => b.drive)
        .map((b) => ({ bay: b, bayLabel: b.label, sectionName: s.name, drive: b.drive }))
    )
  );
  let poolsOwned = $derived(ws.pools.filter((p) => p.owner_device_id === device.id));
  let poolById = $derived(new Map(ws.pools.map((p) => [p.id, p])));

  async function run(fn, okMessage) {
    busy = true;
    try {
      await fn();
      if (okMessage) onnotify(okMessage);
      return true;
    } catch (err) {
      onnotify(err.message || 'Something went wrong', 'error');
      return false;
    } finally {
      busy = false;
    }
  }

  async function save() {
    if (busy) return false;
    const ok = await run(
      () =>
        command('device.update', {
          id: device.id,
          ...draft,
          area_id: draft.area_id === '' ? null : Number(draft.area_id),
          u_height: Number(draft.u_height)
        }),
      'Device saved'
    );
    if (ok) {
      const saved = fieldsOf(draft);
      baseline = saved;
      draft = { ...saved };
    }
    return ok;
  }

  function requestClose() {
    if (busy) return;
    if (dirty) {
      showClosePrompt = true;
      return;
    }
    isMaximized = false;
  }

  function discardAndClose() {
    draft = { ...baseline };
    showClosePrompt = false;
    isMaximized = false;
  }

  async function saveAndClose() {
    const ok = await save();
    if (!ok) return;
    showClosePrompt = false;
    isMaximized = false;
  }

  function place() {
    if (!placeRackId) {
      onnotify('Pick a rack first', 'error');
      return;
    }
    run(
      () =>
        command('device.place', {
          id: device.id,
          rack_id: Number(placeRackId),
          u_start: Number(placeU)
        }),
      `Placed in ${ws.racks.find((r) => r.id === Number(placeRackId))?.name || 'rack'} at U${placeU}`
    );
  }

  function unplace() {
    run(() => command('device.unplace', { id: device.id }), 'Moved to unracked devices');
  }

  async function duplicate() {
    await run(async () => {
      const res = await command('device.duplicate', { id: device.id });
      onselect(res.id);
    }, 'Device duplicated (unplaced)');
  }

  async function saveDeviceTemplate() {
    await run(() => command('template.create', { kind: 'device', source_id: device.id }), 'Saved as device template');
  }

  async function exportConfig() {
    configBusy = true;
    try {
      const res = await command('config.export', { id: device.id });
      downloadJson(`${safeFilename(device.name)}-config.json`, res);
      onnotify('Device config exported');
    } catch (err) {
      onnotify(err.message || 'Could not export config', 'error');
    } finally {
      configBusy = false;
    }
  }

  function openImportConfig() {
    configError = '';
    importConfig = {
      data: null,
      filename: '',
      replace_interfaces: false,
      replace_bays: false,
      clear_serial_conflicts: false
    };
    showImportConfig = true;
  }

  async function readConfigFile(e) {
    const file = e.currentTarget.files?.[0];
    if (!file) return;
    configError = '';
    try {
      const parsed = JSON.parse(await file.text());
      importConfig = { ...importConfig, data: parsed, filename: file.name };
    } catch {
      importConfig = { ...importConfig, data: null, filename: file.name };
      configError = 'That file is not valid JSON';
    }
  }

  async function submitImportConfig(e) {
    e.preventDefault();
    if (!importConfig.data) {
      configError = 'Choose a JSON config file first';
      return;
    }
    configBusy = true;
    configError = '';
    try {
      const res = await command('config.import', {
        data: importConfig.data,
        device_id: device.id,
        replace_interfaces: importConfig.replace_interfaces,
        replace_bays: importConfig.replace_bays,
        clear_serial_conflicts: importConfig.clear_serial_conflicts
      });
      onnotify(
        `Imported ${res.interfaces_created} interfaces, ${res.drives_created} drives, ${res.pools_created} pools; ${res.drives_skipped} drives skipped`
      );
      showImportConfig = false;
    } catch (err) {
      configError = err.message || 'Import failed';
    } finally {
      configBusy = false;
    }
  }

  async function saveSectionTemplate(section) {
    await run(
      () => command('template.create', { kind: 'bay_section', source_id: section.id }),
      'Saved bay section template'
    );
  }

  async function remove() {
    if (!confirm(`Delete "${device.name}"? Its drives stay in inventory as unassigned.`)) return;
    busy = true;
    try {
      await command('device.delete', { id: device.id });
      ondelete();
      onnotify('Device deleted');
    } catch (err) {
      onnotify(err.message || 'Delete failed', 'error');
    } finally {
      busy = false;
    }
  }

  function setTab(next) {
    tab = next;
  }

  function connectionsFor(ifaceId) {
    return ws.connections.filter((c) => c.a_interface_id === ifaceId || c.b_interface_id === ifaceId);
  }

  function peerText(c, ifaceId) {
    const otherId = c.a_interface_id === ifaceId ? c.b_interface_id : c.a_interface_id;
    if (!otherId) return c.external_label || 'External';
    const other = ifaceById.get(otherId);
    const dev = other ? deviceById.get(other.device_id) : null;
    return `${dev?.name || 'Device'} · ${other?.label || 'port'}${other?.pair_id != null ? ` (${other.face})` : ''}`;
  }

  async function addBulkPorts(e) {
    e.preventDefault();
    await run(
      () =>
        command('interface.bulkCreate', {
          device_id: device.id,
          ...bulk,
          start: Number(bulk.start),
          count: Number(bulk.count)
        }),
      bulk.passthrough ? `${bulk.count} pass-through ports added` : `${bulk.count} ports added`
    );
    showBulk = false;
  }

  async function addVirtual(e) {
    e.preventDefault();
    await run(
      () =>
        command('interface.create', {
          device_id: device.id,
          ...virtualForm,
          medium: 'virtual'
        }),
      'Virtual interface added'
    );
    virtualForm = { label: '', kind: 'wireguard', address: '', notes: '' };
    showVirtual = false;
  }

  function openEditIface(iface) {
    ifaceForm = {
      id: iface.id,
      medium: iface.medium,
      pair_id: iface.pair_id,
      label: iface.label,
      kind: iface.kind,
      group_name: iface.group_name,
      speed: iface.speed,
      face: iface.face,
      position: iface.position,
      address: iface.address,
      notes: iface.notes
    };
    editingIface = iface;
  }

  async function saveIface(e) {
    e.preventDefault();
    await run(
      () =>
        command('interface.update', {
          id: ifaceForm.id,
          label: ifaceForm.label,
          kind: ifaceForm.kind,
          group_name: ifaceForm.group_name,
          speed: ifaceForm.speed,
          face: ifaceForm.face,
          position: Number(ifaceForm.position),
          address: ifaceForm.address,
          notes: ifaceForm.notes
        }),
      'Interface saved'
    );
    editingIface = null;
  }

  async function deleteIface(iface) {
    const paired = iface.pair_id != null;
    if (
      !confirm(
        `${paired ? `Delete pass-through port "${iface.label}" (both front and rear)` : `Delete interface "${iface.label}"`}? Any connection on it is removed.`
      )
    ) {
      return;
    }
    await run(
      () => command('interface.delete', { id: iface.id }),
      paired ? 'Pass-through port deleted' : 'Interface deleted'
    );
  }

  async function disconnect(conn) {
    if (!confirm('Remove this connection?')) return;
    await run(() => command('connection.delete', { id: conn.id }), 'Connection removed');
  }

  function isMobileViewport() {
    return typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches;
  }

  function openDriveModal(bay, drive = null) {
    if (isMobileViewport()) return;
    driveModal = { bayId: bay?.id ?? null, drive };
  }

  async function addBayPreset(preset) {
    await run(
      () =>
        command('baySection.create', {
          device_id: device.id,
          name: preset.name,
          face: preset.face,
          columns: preset.columns,
          count: preset.count,
          prefix: preset.prefix,
          start: 1,
          form_factor: preset.form_factor
        }),
      `${preset.label} added`
    );
  }

  async function addBaySection(e) {
    e.preventDefault();
    await run(
      () =>
        command('baySection.create', {
          device_id: device.id,
          ...bayForm,
          columns: Number(bayForm.columns),
          count: Number(bayForm.count),
          start: Number(bayForm.start)
        }),
      'Bay section added'
    );
    showBayForm = false;
  }

  async function addKvmPreset() {
    if (isKvmDrawer) {
      await run(
        () =>
          command('interface.create', {
            device_id: device.id,
            label: 'console',
            medium: 'physical',
            kind: 'console',
            group_name: 'Local console',
            face: 'front',
            position: 1
          }),
        'Local console port added'
      );
      return;
    }
    if (isIpKvm) {
      await run(
        () =>
          command('interface.bulkCreate', {
            device_id: device.id,
            prefix: 'KVM',
            start: 1,
            count: 4,
            kind: 'kvm',
            face: 'front',
            group_name: 'Targets'
          }),
        '4 KVM target ports added'
      );
    }
  }

  async function deleteBaySection(section) {
    if (!confirm(`Delete "${section.name}"? Drives in these bays leave the bays (pool members become missing).`)) return;
    await run(() => command('baySection.delete', { id: section.id }), 'Bay section deleted');
  }
</script>

{#snippet placementSub()}
  {#if currentRack}
    {currentRack.name} · U{device.u_start}–U{(device.u_start ?? 1) + device.u_height - 1}
  {:else}
    Unracked · {site?.name || 'Site'}{' · '}{deviceArea?.name || 'Unassigned'}
  {/if}
{/snippet}

{#snippet editorBody()}
  {#if !isMaximized}
    <div class="insp-header">
      <div>
        <div class="insp-title">{device.name}</div>
        <div class="insp-sub">{@render placementSub()}</div>
      </div>
      <div class="row tight">
        {#if !unplaced}<span class="badge">{device.u_height}U</span>{/if}
        <button
          class="btn ghost sm edit-only"
          type="button"
          onclick={() => (isMaximized = true)}
          title="Open the editor in a large window"
          aria-label="Maximize editor"
        >
          Maximize
        </button>
      </div>
    </div>
  {:else}
    <div class="insp-sub insp-sub-max">{@render placementSub()}</div>
  {/if}

  <div class="tabs">
    {#each tabs as t (t.key)}
      <button class="tab" class:active={tab === t.key} onclick={() => setTab(t.key)}>{t.label}</button>
    {/each}
  </div>

  {#if tab === 'overview'}
    <div class="stack">
      <div class="grid-2">
        <label class="field">
          <span>Name</span>
          <input class="input" bind:value={draft.name} disabled={busy} />
        </label>
        <label class="field">
          <span>Role</span>
          <input class="input" bind:value={draft.role} placeholder="e.g. Proxmox node" disabled={busy} />
        </label>
      </div>
      <div class="grid-2">
        <label class="field">
          <span>Category</span>
          <select class="input" bind:value={draft.category} disabled={busy}>
            {#each DEVICE_CATEGORIES as c (c)}<option value={c}>{c}</option>{/each}
          </select>
        </label>
        <label class="field">
          <span>Status</span>
          <select class="input" bind:value={draft.status} disabled={busy}>
            {#each DEVICE_STATUSES as s (s)}<option value={s}>{s}</option>{/each}
          </select>
        </label>
      </div>
      <div class="grid-2">
        <label class="field">
          <span>Make</span>
          <input class="input" bind:value={draft.make} disabled={busy} />
        </label>
        <label class="field">
          <span>Model</span>
          <input class="input" bind:value={draft.model} disabled={busy} />
        </label>
      </div>
      {#if unplaced}
        <label class="field">
          <span>Area</span>
          <select class="input" bind:value={draft.area_id} disabled={busy}>
            <option value="">Unassigned</option>
            {#each siteAreas as a (a.id)}
              <option value={String(a.id)}>{a.name}</option>
            {/each}
          </select>
          <span class="small muted">Area where this non-racked device lives. Create or edit areas on the Areas page.</span>
        </label>
      {:else}
        <div class="grid-2">
          <label class="field">
            <span>Height (U)</span>
            <input class="input" type="number" min="1" max="60" bind:value={draft.u_height} disabled={busy} />
          </label>
          <label class="field">
            <span>Mount face</span>
            <select class="input" bind:value={draft.mount_face} disabled={busy}>
              {#each MOUNT_FACES as f (f)}<option value={f}>{f}</option>{/each}
            </select>
          </label>
        </div>
      {/if}
      <label class="field">
        <span>Notes</span>
        <textarea class="input" rows="3" bind:value={draft.notes} disabled={busy}></textarea>
      </label>
      {#if isSpacer}
        <p class="small muted">Blank faceplates occupy rack space only; they have no ports or bays.</p>
      {/if}
      <div class="row edit-only">
        {#if !isMaximized}
          <button class="btn primary" onclick={save} disabled={busy}>Save changes</button>
        {/if}
        <span class="spacer"></span>
        <button class="btn ghost sm" onclick={duplicate} disabled={busy}>Duplicate</button>
        <button class="btn ghost sm" onclick={saveDeviceTemplate} disabled={busy}>Save as template</button>
        <button class="btn danger sm" onclick={remove} disabled={busy}>Delete</button>
      </div>
      <div class="row edit-only">
        <button class="btn ghost sm" onclick={exportConfig} disabled={busy || configBusy}>Export config</button>
        <button class="btn ghost sm" onclick={openImportConfig} disabled={busy || configBusy}>Import config</button>
      </div>

      <hr class="hr" />

      <div class="stack-sm edit-only">
        <span class="section-title">Rack placement</span>
        {#if siteRacks.length === 0}
          <p class="small muted">Add a rack to this site before placing the device.</p>
        {:else}
          <div class="place-row">
            <select class="input sm" bind:value={placeRackId} disabled={busy} aria-label="Rack">
              <option value="">Unracked</option>
              {#each siteRacks as r (r.id)}
                <option value={r.id}>{r.name} ({r.u_height}U)</option>
              {/each}
            </select>
            <input class="input sm u-input" type="number" min="1" max="60" bind:value={placeU} disabled={busy} aria-label="U position" />
            <button class="btn sm primary" onclick={place} disabled={busy}>Place</button>
            {#if !unplaced}
              <button class="btn sm" onclick={unplace} disabled={busy}>Unrack</button>
            {/if}
          </div>
          <p class="small muted">Or drag the device in the rack elevation.</p>
        {/if}
      </div>

      <div class="kv">
        <dt>Site</dt>
        <dd>{site?.name || '—'}</dd>
        {#if unplaced}
          <dt>Area</dt>
          <dd>{deviceArea?.name || 'Unassigned'}</dd>
        {/if}
        <dt>Device ID</dt>
        <dd class="mono">#{device.id}</dd>
      </div>
    </div>
  {/if}

  {#if tab === 'storage'}
    <div class="stack">
      <div class="row between">
        <span class="section-title">Drive bays</span>
        <button class="btn ghost sm edit-only" onclick={() => (showBayForm = !showBayForm)} disabled={busy}>Add section</button>
      </div>

      {#if showBayForm}
        <div class="subform stack-sm edit-only">
          <span class="small muted">Starter layouts</span>
          <div class="row tight">
            {#each BAY_TEMPLATES as p (p.key)}
              <button class="btn sm" type="button" onclick={() => addBayPreset(p)} disabled={busy}>{p.label}</button>
            {/each}
          </div>
          <form class="stack-sm" onsubmit={addBaySection}>
            <div class="grid-2">
              <label class="field">
                <span>Section name</span>
                <input class="input sm" bind:value={bayForm.name} required maxlength="80" />
              </label>
              <label class="field">
                <span>Face</span>
                <select class="input sm" bind:value={bayForm.face}>
                  <option value="front">front</option>
                  <option value="rear">rear</option>
                </select>
              </label>
            </div>
            <div class="grid-3">
              <label class="field">
                <span>Columns</span>
                <input class="input sm" type="number" min="1" max="48" bind:value={bayForm.columns} />
              </label>
              <label class="field">
                <span>Bays</span>
                <input class="input sm" type="number" min="1" max="48" bind:value={bayForm.count} />
              </label>
              <label class="field">
                <span>Label prefix</span>
                <input class="input sm" bind:value={bayForm.prefix} maxlength="40" />
              </label>
            </div>
            <div class="grid-2">
              <label class="field">
                <span>Form factor</span>
                <input class="input sm" bind:value={bayForm.form_factor} placeholder="3.5&quot;" maxlength="40" />
              </label>
              <label class="field">
                <span>First label number</span>
                <input class="input sm" type="number" min="0" max="999" bind:value={bayForm.start} />
              </label>
            </div>
            <div class="row">
              <button class="btn primary sm" type="submit" disabled={busy}>Add bay section</button>
              <button class="btn ghost sm" type="button" onclick={() => (showBayForm = false)}>Cancel</button>
            </div>
          </form>
        </div>
      {/if}

      {#if deviceSections.length === 0}
        <div class="empty small">No drive bays yet. Add a section, then click a bay to install a drive.</div>
      {:else}
        {#each deviceSections as s (s.id)}
          <div class="stack-sm">
            <div class="row between">
              <div class="row tight">
                <span class="iface-label">{s.name}</span>
                <span class="small muted">{s.face} · {s.form_factor}</span>
              </div>
              <span class="row tight edit-only">
                <button class="btn ghost sm" type="button" onclick={() => saveSectionTemplate(s)} disabled={busy}>Save as template</button>
                <button class="btn ghost sm danger" type="button" onclick={() => deleteBaySection(s)} disabled={busy}>Remove section</button>
              </span>
            </div>
            <div class="bay-map" style="grid-template-columns: repeat({s.columns}, minmax(0, 1fr))">
              {#each s.bayList as b (b.id)}
                {@const st = b.drive ? driveState(b.drive) : null}
                <button
                  type="button"
                  class="bay-slot"
                  class:filled={b.drive}
                  class:bad={b.drive && (b.drive.status === 'failed' || b.drive.status === 'degraded')}
                  onclick={() => openDriveModal(b, b.drive)}
                  title={b.drive ? `${b.label}: ${b.drive.label || b.drive.model || 'drive'}` : `${b.label}: empty`}
                >
                  <span class="bay-slot-label">{b.label}</span>
                  {#if b.drive}
                    <span class="bay-slot-main">{b.drive.label || b.drive.model || 'Drive'}</span>
                    <span class="bay-slot-meta">{formatGb(b.drive.capacity_gb)} · {b.drive.media}</span>
                    {#if b.drive.pool_id}<span class="bay-slot-pool">{poolById.get(b.drive.pool_id)?.name || 'pool'}</span>{/if}
                    {#if st && st.key !== 'installed'}<span class="bay-slot-meta">{st.label}</span>{/if}
                  {:else}
                    <span class="bay-slot-empty">Empty</span>
                  {/if}
                </button>
              {/each}
            </div>
          </div>
        {/each}
      {/if}

      <hr class="hr" />

      <div class="stack-sm">
        <span class="section-title">Drives in this device</span>
        {#if deviceDrives.length === 0}
          <div class="small muted">No drives installed in these bays.</div>
        {:else}
          {#each deviceDrives as { bay, bayLabel, drive } (drive.id)}
            <div class="iface-row">
              <div class="iface-main">
                <span class="iface-label">{drive.label || drive.model || 'Drive'}</span>
                <span class="small muted">
                  {bayLabel} · {formatGb(drive.capacity_gb)} {drive.media}{drive.role ? ` · ${drive.role}` : ''}{drive.filesystem ? ` · ${drive.filesystem}` : ''}
                </span>
              </div>
              {#if drive.pool_id}<span class="badge accent">{poolById.get(drive.pool_id)?.name || 'pool'}</span>{/if}
              {#if drive.status !== 'healthy'}<span class="badge warn">{drive.status}</span>{/if}
              <button class="btn ghost sm edit-only" onclick={() => openDriveModal(bay, drive)} disabled={busy}>Edit</button>
            </div>
          {/each}
        {/if}
        {#if poolsOwned.length > 0}
          <span class="section-title" style="margin-top:8px;">Pools owned by this device</span>
          {#each poolsOwned as p (p.id)}
            <div class="row">
              <span class="badge">{p.kind}</span>
              <span class="badge" class:ok={poolHealthBadge(p.health) === 'ok'} class:warn={poolHealthBadge(p.health) === 'warn'} class:err={poolHealthBadge(p.health) === 'err'}>{p.health}</span>
              <span>{p.name}</span>
              <span class="small muted">{formatGb(calculatePoolCapacity(p, ws.pool_vdevs, ws.drives).effective_usable_gb)} usable</span>
            </div>
          {/each}
        {/if}
      </div>
    </div>
  {/if}

  {#if tab === 'interfaces'}
    <div class="stack">
      <div class="row between">
        <span class="section-title">Physical ports</span>
        <button class="btn ghost sm edit-only" onclick={() => (showBulk = !showBulk)} disabled={busy}>Add ports</button>
      </div>

      {#if isKvmDrawer || isIpKvm}
        <div class="subform stack-sm edit-only">
          <span class="small muted">
            {isKvmDrawer
              ? 'KVM drawer: add a local console port, then cable it to the KVM switch console port.'
              : 'IP-KVM: add target ports (KVM1..KVM4), then connect each target to a server KVM/console port.'}
          </span>
          <div class="row">
            <button class="btn sm" type="button" onclick={addKvmPreset} disabled={busy}>
              {isKvmDrawer ? 'Add local console port' : 'Add 4 KVM target ports'}
            </button>
          </div>
        </div>
      {/if}

      {#if showBulk}
        <form class="subform stack-sm edit-only" onsubmit={addBulkPorts}>
          <div class="grid-3">
            <label class="field">
              <span>Prefix</span>
              <input class="input sm" bind:value={bulk.prefix} maxlength="40" placeholder="eth" />
            </label>
            <label class="field">
              <span>First number</span>
              <input class="input sm" type="number" min="0" max="9999" bind:value={bulk.start} />
            </label>
            <label class="field">
              <span>Count</span>
              <input class="input sm" type="number" min="1" max="96" bind:value={bulk.count} />
            </label>
          </div>
          <div class="grid-2">
            <label class="field">
              <span>Port kind</span>
              <input class="input sm" bind:value={bulk.kind} list="port-kinds" />
            </label>
            <label class="field">
              <span>Speed</span>
              <input class="input sm" bind:value={bulk.speed} placeholder="1GbE" />
            </label>
          </div>
          <div class="grid-2">
             <label class="field">
               <span>Face</span>
               <select class="input sm" bind:value={bulk.face} disabled={bulk.passthrough}>
                 <option value="front">front</option>
                 <option value="rear">rear</option>
               </select>
             </label>
             <label class="field">
               <span>Group</span>
               <input class="input sm" bind:value={bulk.group_name} placeholder="Optional" />
             </label>
           </div>
           <label class="check">
             <input type="checkbox" bind:checked={bulk.passthrough} />
             Pass-through (front + rear pair)
           </label>
           {#if bulk.passthrough}
             <span class="small muted">Each port gets a front and rear side; cable each side separately (patch panels).</span>
           {/if}
           <div class="row">
             <button class="btn primary sm" type="submit" disabled={busy}>
               {bulk.passthrough ? `Add ${bulk.count} pass-through ports` : `Add ${bulk.count} ports`}
             </button>
            <button class="btn ghost sm" type="button" onclick={() => (showBulk = false)}>Cancel</button>
          </div>
        </form>
      {/if}

       {#if unpairedPhysical.length === 0 && pairedPorts.length === 0}
         <div class="empty small">No physical ports yet.</div>
       {:else}
         {#each ['front', 'rear'] as f (f)}
           {@const list = unpairedPhysical.filter((i) => i.face === f)}
          {#if list.length > 0}
            <div class="stack-sm">
              <span class="small muted">{f} face</span>
              {#each list as i (i.id)}
                <div class="iface-row">
                  <div class="iface-main">
                    <span class="mono iface-label">{i.label}</span>
                    <span class="small muted">
                      {i.kind}{i.speed ? ` · ${i.speed}` : ''}{i.group_name ? ` · ${i.group_name}` : ''}{i.position ? ` · pos ${i.position}` : ''}
                    </span>
                  </div>
                  <div class="iface-links">
                    {#each connectionsFor(i.id) as c (c.id)}
                      <span class="badge accent" title={`${c.link_kind}${c.protocol ? ` · ${c.protocol}` : ''}${c.label ? ` · ${c.label}` : ''}`}>
                        → {peerText(c, i.id)}
                      </span>
                      <span class="row tight edit-only">
                        <button class="btn ghost sm" onclick={() => (editConnection = c)} disabled={busy}>Edit link</button>
                        <button class="btn ghost sm danger" onclick={() => disconnect(c)} disabled={busy}>Unlink</button>
                      </span>
                    {/each}
                    {#if connectionsFor(i.id).length === 0}
                      <button class="btn ghost sm edit-only" onclick={() => (connectPreset = { a_interface_id: i.id })} disabled={busy}>Connect</button>
                    {/if}
                  </div>
                  <div class="row tight edit-only">
                    <button class="btn ghost sm" onclick={() => openEditIface(i)} disabled={busy}>Edit</button>
                    <button class="btn ghost sm danger" onclick={() => deleteIface(i)} disabled={busy}>Delete</button>
                  </div>
                </div>
              {/each}
            </div>
          {/if}
         {/each}
       {/if}

       {#if pairedPorts.length > 0}
         <div class="stack-sm">
           <span class="small muted">Pass-through ports</span>
           {#each pairedPorts as p (p.key)}
             <div class="iface-row">
               <div class="iface-main">
                 <span class="mono iface-label">{p.label}</span>
                 <span class="small muted">
                   {p.kind}{p.speed ? ` · ${p.speed}` : ''}{p.group_name ? ` · ${p.group_name}` : ''}{p.position ? ` · pos ${p.position}` : ''} · front + rear
                 </span>
               </div>
               <div class="iface-links">
                 {#each ['front', 'rear'] as side (side)}
                   {@const sideIface = p[side]}
                   <span class="pair-side">
                     <span class="small muted">{side}:</span>
                     {#if sideIface}
                       {#each connectionsFor(sideIface.id) as c (c.id)}
                         <span class="badge accent" title={`${c.link_kind}${c.label ? ` · ${c.label}` : ''}`}>
                           → {peerText(c, sideIface.id)}
                         </span>
                         <span class="row tight edit-only">
                           <button class="btn ghost sm" onclick={() => (editConnection = c)} disabled={busy}>Edit link</button>
                           <button class="btn ghost sm danger" onclick={() => disconnect(c)} disabled={busy}>Unlink</button>
                         </span>
                       {/each}
                       {#if connectionsFor(sideIface.id).length === 0}
                         <button
                           class="btn ghost sm edit-only"
                           onclick={() => (connectPreset = { a_interface_id: sideIface.id })}
                           disabled={busy}
                         >
                           Connect
                         </button>
                       {/if}
                     {:else}
                       <span class="small muted">—</span>
                     {/if}
                   </span>
                 {/each}
               </div>
               <div class="row tight edit-only">
                 {#if p.primary}
                   <button class="btn ghost sm" onclick={() => openEditIface(p.primary)} disabled={busy}>Edit</button>
                   <button class="btn ghost sm danger" onclick={() => deleteIface(p.primary)} disabled={busy}>Delete</button>
                 {/if}
               </div>
             </div>
           {/each}
         </div>
       {/if}

       <hr class="hr" />

       <div class="row between">
         <span class="section-title">Virtual interfaces</span>
        <button class="btn ghost sm edit-only" onclick={() => (showVirtual = !showVirtual)} disabled={busy}>Add virtual</button>
      </div>

      {#if showVirtual}
        <form class="subform stack-sm edit-only" onsubmit={addVirtual}>
          <div class="grid-2">
            <label class="field">
              <span>Label</span>
              <input class="input sm" bind:value={virtualForm.label} placeholder="wg0, tailscale0, vmbr0" required maxlength="60" />
            </label>
            <label class="field">
              <span>Kind</span>
              <select class="input sm" bind:value={virtualForm.kind}>
                {#each VIRTUAL_KINDS as k (k)}<option value={k}>{k}</option>{/each}
              </select>
            </label>
          </div>
          <div class="grid-2">
            <label class="field">
              <span>Address / CIDR</span>
              <input class="input sm" bind:value={virtualForm.address} placeholder="10.8.0.2/24" maxlength="120" />
            </label>
            <label class="field">
              <span>Notes</span>
              <input class="input sm" bind:value={virtualForm.notes} maxlength="2000" />
            </label>
          </div>
          <div class="row">
            <button class="btn primary sm" type="submit" disabled={busy}>Add virtual interface</button>
            <button class="btn ghost sm" type="button" onclick={() => (showVirtual = false)}>Cancel</button>
          </div>
        </form>
      {/if}

      {#if virtualIfaces.length === 0}
        <div class="empty small">No virtual interfaces yet. Add WireGuard, Tailscale, bridge, veth, and similar endpoints here.</div>
      {:else}
        {#each virtualIfaces as i (i.id)}
          <div class="iface-row">
            <div class="iface-main">
              <span class="mono iface-label">{i.label}</span>
              <span class="small muted">
                {i.kind}{i.address ? ` · ${i.address}` : ''}{i.notes ? ` · ${i.notes}` : ''}
              </span>
            </div>
            <div class="iface-links">
              {#each connectionsFor(i.id) as c (c.id)}
                <span class="badge accent" title={`${c.link_kind}${c.protocol ? ` · ${c.protocol}` : ''}`}>
                  → {peerText(c, i.id)}
                </span>
                <span class="row tight edit-only">
                  <button class="btn ghost sm" onclick={() => (editConnection = c)} disabled={busy}>Edit link</button>
                  <button class="btn ghost sm danger" onclick={() => disconnect(c)} disabled={busy}>Unlink</button>
                </span>
              {/each}
              <button class="btn ghost sm edit-only" onclick={() => (connectPreset = { a_interface_id: i.id })} disabled={busy}>Connect</button>
            </div>
            <div class="row tight edit-only">
              <button class="btn ghost sm" onclick={() => openEditIface(i)} disabled={busy}>Edit</button>
              <button class="btn ghost sm danger" onclick={() => deleteIface(i)} disabled={busy}>Delete</button>
            </div>
          </div>
        {/each}
      {/if}
    </div>
  {/if}
  {#if isMaximized}
    <div class="max-foot">
      <div class="row tight">
        <button class="btn ghost sm" type="button" onclick={requestClose} disabled={busy}>Cancel</button>
        <button class="btn ghost sm" type="button" onclick={requestClose} disabled={busy}>Close</button>
      </div>
      <div class="row tight">
        {#if dirty}<span class="small muted">Unsaved changes</span>{/if}
        <button class="btn" type="button" onclick={save} disabled={busy || !dirty}>Save</button>
        <button class="btn primary" type="button" onclick={saveAndClose} disabled={busy || !dirty}>
          Save and close
        </button>
      </div>
    </div>
  {/if}
{/snippet}

{#if isMaximized}
  <Modal title={device.name} xl onclose={requestClose}>
    <div class="inspector inspector-modal">{@render editorBody()}</div>
  </Modal>
{:else}
  <div class="inspector card">{@render editorBody()}</div>
{/if}

{#if showClosePrompt}
  <Modal title="Unsaved changes" onclose={() => (showClosePrompt = false)}>
    <div class="stack">
      <p class="small muted">
        You have unsaved changes to {device.name}. Do you want to save them before closing?
      </p>
      <div class="modal-foot">
        <button class="btn" type="button" onclick={() => (showClosePrompt = false)}>Keep editing</button>
        <button class="btn danger" type="button" onclick={discardAndClose} disabled={busy}>Discard</button>
        <button class="btn primary" type="button" onclick={saveAndClose} disabled={busy}>Save</button>
      </div>
    </div>
  </Modal>
{/if}

<datalist id="port-kinds">
  {#each PORT_KINDS as k (k)}<option value={k}></option>{/each}
</datalist>

{#if editingIface}
  <Modal title={`Edit ${editingIface.label}`} onclose={() => (editingIface = null)}>
    <form class="stack" onsubmit={saveIface}>
      <div class="grid-2">
        <label class="field">
          <span>Label</span>
          <input class="input" bind:value={ifaceForm.label} required maxlength="60" />
        </label>
        <label class="field">
          <span>Kind</span>
          <input class="input" bind:value={ifaceForm.kind} list={ifaceForm.medium === 'virtual' ? 'virtual-kinds' : 'port-kinds'} required maxlength="40" />
        </label>
      </div>
      {#if ifaceForm.medium === 'physical'}
        <div class="grid-2">
          <label class="field">
            <span>Face</span>
            {#if ifaceForm.pair_id != null}
              <input class="input" value="front + rear pair" disabled />
            {:else}
              <select class="input" bind:value={ifaceForm.face}>
                <option value="front">front</option>
                <option value="rear">rear</option>
              </select>
            {/if}
          </label>
          <label class="field">
            <span>Position</span>
            <input class="input" type="number" min="0" max="999" bind:value={ifaceForm.position} />
          </label>
        </div>
        <div class="grid-2">
          <label class="field">
            <span>Speed</span>
            <input class="input" bind:value={ifaceForm.speed} maxlength="40" />
          </label>
          <label class="field">
            <span>Group</span>
            <input class="input" bind:value={ifaceForm.group_name} maxlength="80" />
          </label>
        </div>
      {/if}
      <label class="field">
        <span>Address / CIDR</span>
        <input class="input" bind:value={ifaceForm.address} maxlength="120" />
      </label>
      <label class="field">
        <span>Notes</span>
        <textarea class="input" rows="2" bind:value={ifaceForm.notes} maxlength="2000"></textarea>
      </label>
      <div class="modal-foot">
        <button class="btn" type="button" onclick={() => (editingIface = null)}>Cancel</button>
        <button class="btn primary" type="submit" disabled={busy}>Save interface</button>
      </div>
    </form>
  </Modal>
{/if}

<datalist id="virtual-kinds">
  {#each VIRTUAL_KINDS as k (k)}<option value={k}></option>{/each}
</datalist>

{#if connectPreset}
  <Modal title="Connect interface" onclose={() => (connectPreset = null)}>
    <ConnectionForm {ws} preset={connectPreset} onnotify={onnotify} onclose={() => (connectPreset = null)} />
  </Modal>
{/if}

{#if editConnection}
  {#key editConnection.id}
    <Modal title="Edit connection" onclose={() => (editConnection = null)}>
      <ConnectionForm {ws} connection={editConnection} onnotify={onnotify} onclose={() => (editConnection = null)} />
    </Modal>
  {/key}
{/if}

{#if driveModal}
  <Modal
    title={driveModal.drive ? `Edit ${driveModal.drive.label || 'drive'}` : 'Add drive to bay'}
    onclose={() => (driveModal = null)}
  >
    {#key driveModal.drive?.id ?? driveModal.bayId ?? 'new'}
      <DriveEditor
        {ws}
        drive={driveModal.drive}
        bayId={driveModal.bayId}
        onnotify={onnotify}
        onclose={() => (driveModal = null)}
      />
    {/key}
  </Modal>
{/if}

{#if showImportConfig}
  <Modal title="Import device config" onclose={() => (showImportConfig = false)}>
    <form class="stack" onsubmit={submitImportConfig}>
      {#if configError}<div class="notice error">{configError}</div>{/if}
      <label class="field">
        <span>Config JSON file</span>
        <input class="input" type="file" accept=".json,application/json" onchange={readConfigFile} />
      </label>
      {#if importConfig.filename}
        <span class="small muted">Loaded {importConfig.filename}</span>
      {/if}
      <label class="check">
        <input type="checkbox" bind:checked={importConfig.replace_interfaces} />
        Replace existing interfaces (removes their connections)
      </label>
      <label class="check">
        <input type="checkbox" bind:checked={importConfig.replace_bays} />
        Replace bay layout (existing drives become loose)
      </label>
      <label class="check">
        <input type="checkbox" bind:checked={importConfig.clear_serial_conflicts} />
        Clear serial numbers that conflict with existing drives
      </label>
      <p class="small muted">
        Default is merge: missing interfaces, bays, pools, vdevs, and drives are added; existing labels and occupied bays
        are skipped. Conflicting serials skip the drive unless clearing is enabled.
      </p>
      <div class="modal-foot">
        <button class="btn" type="button" onclick={() => (showImportConfig = false)}>Cancel</button>
        <button class="btn primary" type="submit" disabled={configBusy}>
          {configBusy ? 'Importing…' : 'Import config'}
        </button>
      </div>
    </form>
  </Modal>
{/if}

<style>
  .inspector {
    padding: 14px;
  }

  .inspector-modal {
    padding: 0;
  }

  .insp-sub-max {
    margin: -6px 0 10px;
  }

  .max-foot {
    position: sticky;
    bottom: -18px;
    z-index: 2;
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 10px;
    margin-top: 16px;
    padding: 12px 0 2px;
    border-top: 1px solid var(--border);
    background: var(--surface);
  }

  .insp-header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 10px;
  }

  .insp-title {
    font-weight: 650;
    font-size: 15px;
    letter-spacing: -0.01em;
    overflow-wrap: anywhere;
  }

  .insp-sub {
    font-size: 12px;
    color: var(--muted);
    margin-top: 2px;
  }

  .place-row {
    display: flex;
    gap: 6px;
    align-items: center;
    flex-wrap: wrap;
  }

  .place-row select {
    flex: 1 1 120px;
  }

  .u-input {
    width: 62px;
  }

  .subform {
    padding: 10px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface-2);
  }

  .iface-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 8px;
    padding: 7px 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface-2);
  }

  .iface-main {
    display: flex;
    flex-direction: column;
    min-width: 0;
    flex: 1 1 100px;
  }

  .iface-label {
    font-weight: 650;
    font-size: 12px;
  }

  .pair-side {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-wrap: wrap;
  }

  .iface-links {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
    min-width: 0;
  }

  .badge {
    max-width: 200px;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .bay-map {
    display: grid;
    gap: 4px;
  }

  .bay-slot {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 1px;
    min-width: 0;
    padding: 6px;
    border-radius: 6px;
    border: 1px dashed var(--border-strong);
    background: var(--surface-2);
    text-align: left;
    color: var(--fg);
    min-height: 58px;
  }

  .bay-slot:hover {
    border-color: var(--accent);
  }

  .bay-slot.filled {
    border-style: solid;
    border-color: var(--border-strong);
    background: var(--surface);
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.05);
  }

  .bay-slot.filled:hover {
    border-color: var(--accent);
  }

  .bay-slot.bad {
    border-color: var(--warning);
    background: var(--warning-soft);
  }

  .bay-slot-label {
    font-size: 10px;
    color: var(--muted);
    font-weight: 600;
  }

  .bay-slot-main {
    font-size: 11px;
    font-weight: 620;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .bay-slot-meta,
  .bay-slot-empty {
    font-size: 10px;
    color: var(--muted);
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .bay-slot-pool {
    font-size: 10px;
    color: var(--accent);
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
