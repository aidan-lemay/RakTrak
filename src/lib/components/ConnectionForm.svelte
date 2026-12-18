<script>
  import { command } from '$lib/api';
  import { LINK_KINDS } from '$lib/types';

  let { ws, connection = null, preset = null, onclose = () => {}, onnotify = () => {} } = $props();

  const initialA = Number(connection?.a_interface_id ?? preset?.a_interface_id ?? 0);
  const initialIface = ws.interfaces.find((i) => i.id === initialA);

  let aId = $state(initialA);
  let bMode = $state(connection ? (connection.b_interface_id != null ? 'interface' : 'external') : 'interface');
  let bId = $state(Number(connection?.b_interface_id ?? 0));
  let externalLabel = $state(connection?.external_label ?? '');
  let linkKind = $state(connection?.link_kind ?? (initialIface?.medium === 'virtual' ? 'virtual' : 'cable'));
  let protocol = $state(connection?.protocol ?? '');
  let cableType = $state(connection?.cable_type ?? '');
  let color = $state(connection?.color ?? '');
  let lengthM = $state(connection?.length_m ?? '');
  let label = $state(connection?.label ?? '');
  let notes = $state(connection?.notes ?? '');
  let error = $state('');
  let busy = $state(false);

  const colors = [
    { value: '', label: 'None' },
    { value: '#3b82f6', label: 'Blue' },
    { value: '#22c55e', label: 'Green' },
    { value: '#eab308', label: 'Yellow' },
    { value: '#f97316', label: 'Orange' },
    { value: '#ef4444', label: 'Red' },
    { value: '#a855f7', label: 'Purple' },
    { value: '#6b7280', label: 'Gray' },
    { value: '#111827', label: 'Black' },
    { value: '#f3f4f6', label: 'White' }
  ];

  let deviceById = $derived(new Map(ws.devices.map((d) => [d.id, d])));
  let ifaceById = $derived(new Map(ws.interfaces.map((i) => [i.id, i])));

  let occupied = $derived.by(() => {
    const set = new Set();
    for (const c of ws.connections) {
      if (connection && c.id === connection.id) continue;
      for (const id of [c.a_interface_id, c.b_interface_id]) {
        const iface = id ? ifaceById.get(id) : null;
        if (iface && iface.medium === 'physical') set.add(iface.id);
      }
    }
    return set;
  });

  let sortedInterfaces = $derived(
    [...ws.interfaces].sort((a, b) => {
      const da = (deviceById.get(a.device_id)?.name || '').localeCompare(deviceById.get(b.device_id)?.name || '');
      if (da !== 0) return da;
      return a.sort_order - b.sort_order || a.position - b.position || a.id - b.id;
    })
  );

  let eligibleForA = $derived(
    sortedInterfaces.filter((i) => (linkKind === 'virtual' || i.medium === 'physical') && !occupied.has(i.id))
  );
  let eligibleForB = $derived(eligibleForA.filter((i) => i.id !== aId));

  function ifaceOptionLabel(i) {
    return `${i.label} · ${i.kind}${i.pair_id != null ? ` (${i.face})` : ''}${i.medium === 'virtual' ? ' (virtual)' : ''}`;
  }

  function deviceOptionLabel(device) {
    if (!device) return 'Unknown device';
    const rack = device.rack_id != null ? ws.racks.find((r) => r.id === device.rack_id) : null;
    const area = device.area_id != null ? ws.areas.find((a) => a.id === device.area_id) : null;
    const where = rack?.name || area?.name || '';
    return `${device.name}${where ? ` · ${where}` : ''}`;
  }

  function grouped(list) {
    const groups = [];
    const index = new Map();
    for (const iface of list) {
      const dev = deviceById.get(iface.device_id);
      const key = iface.device_id;
      if (!index.has(key)) {
        index.set(key, groups.length);
        groups.push({ device: dev, items: [] });
      }
      groups[index.get(key)].items.push(iface);
    }
    return groups;
  }

  let groupsA = $derived(grouped(eligibleForA));
  let groupsB = $derived(grouped(eligibleForB));

  function setLinkKind(kind) {
    linkKind = kind;
    const a = ifaceById.get(aId);
    if (kind === 'cable' && a && a.medium === 'virtual') aId = 0;
    const b = ifaceById.get(bId);
    if (kind === 'cable' && b && b.medium === 'virtual') bId = 0;
  }

  function onAChange() {
    const iface = ifaceById.get(aId);
    if (iface?.medium === 'virtual' && linkKind === 'cable') linkKind = 'virtual';
    if (bId === aId) bId = 0;
  }

  async function submit(e) {
    e.preventDefault();
    error = '';
    if (!aId) {
      error = 'Pick the first interface';
      return;
    }
    if (bMode === 'interface' && !bId) {
      error = 'Pick the second interface';
      return;
    }
    if (bMode === 'external' && !externalLabel.trim()) {
      error = 'Enter a label for the external endpoint';
      return;
    }
    busy = true;
    try {
      const payload = {
        a_interface_id: aId,
        b_interface_id: bMode === 'interface' ? bId : null,
        external_label: bMode === 'external' ? externalLabel : '',
        link_kind: linkKind,
        protocol: linkKind === 'virtual' ? protocol : '',
        cable_type: linkKind === 'cable' ? cableType : '',
        color: linkKind === 'cable' ? color : '',
        length_m: linkKind === 'cable' && lengthM !== '' && lengthM !== null ? Number(lengthM) : null,
        label,
        notes
      };
      if (connection) {
        await command('connection.update', { id: connection.id, ...payload });
        onnotify('Connection updated');
      } else {
        await command('connection.create', payload);
        onnotify('Connection created');
      }
      onclose();
    } catch (err) {
      error = err.message || 'Could not save connection';
    } finally {
      busy = false;
    }
  }
</script>

<form class="stack" onsubmit={submit}>
  {#if error}<div class="notice error">{error}</div>{/if}

  <div class="field">
    <span>Link type</span>
    <div class="segmented">
      {#each LINK_KINDS as k (k)}
        <button type="button" class:active={linkKind === k} onclick={() => setLinkKind(k)}>
          {k === 'cable' ? 'Cable' : 'Virtual'}
        </button>
      {/each}
    </div>
    <span class="small muted">
      {#if linkKind === 'virtual'}
        Virtual links cover tunnels, overlays, bridges and veth pairs. Virtual interfaces can have many links.
      {:else}
        Cable links need physical ports. Physical ports accept one connection.
      {/if}
    </span>
  </div>

  <div class="grid-2">
    <label class="field">
      <span>Endpoint A</span>
      <select class="input" bind:value={aId} onchange={onAChange} required>
        <option value={0}>Select interface…</option>
        {#each groupsA as g (g.device?.id ?? 'x')}
          <optgroup label={deviceOptionLabel(g.device)}>
            {#each g.items as i (i.id)}
              <option value={i.id}>{ifaceOptionLabel(i)}</option>
            {/each}
          </optgroup>
        {/each}
      </select>
    </label>

    <div class="field">
      <span>Endpoint B</span>
      <div class="segmented" style="margin-bottom:2px;">
        <button type="button" class:active={bMode === 'interface'} onclick={() => (bMode = 'interface')}>Interface</button>
        <button type="button" class:active={bMode === 'external'} onclick={() => (bMode = 'external')}>External</button>
      </div>
      {#if bMode === 'interface'}
        <select class="input" bind:value={bId} required>
          <option value={0}>Select interface…</option>
          {#each groupsB as g (g.device?.id ?? 'x')}
            <optgroup label={deviceOptionLabel(g.device)}>
              {#each g.items as i (i.id)}
                <option value={i.id}>{ifaceOptionLabel(i)}</option>
              {/each}
            </optgroup>
          {/each}
        </select>
      {:else}
        <input class="input" bind:value={externalLabel} placeholder="e.g. ISP, wall jack, Tailscale SaaS" maxlength="120" />
      {/if}
    </div>
  </div>

  {#if linkKind === 'cable'}
    <div class="grid-3">
      <label class="field">
        <span>Cable type</span>
        <input class="input" bind:value={cableType} list="cable-types" placeholder="Cat6" maxlength="80" />
        <datalist id="cable-types">
          <option value="Cat5e"></option>
          <option value="Cat6"></option>
          <option value="Cat6a"></option>
          <option value="Cat8"></option>
          <option value="OM3 fiber"></option>
          <option value="OM4 fiber"></option>
          <option value="OS2 fiber"></option>
          <option value="DAC"></option>
          <option value="AOC"></option>
          <option value="power"></option>
        </datalist>
      </label>
      <label class="field">
        <span>Color</span>
        <div class="row tight">
          {#if color}<span class="swatch" style="background:{color}"></span>{/if}
          <select class="input" bind:value={color}>
            {#each colors as c (c.value)}
              <option value={c.value}>{c.label}</option>
            {/each}
          </select>
        </div>
      </label>
      <label class="field">
        <span>Length (m)</span>
        <input class="input" type="number" min="0" step="0.1" bind:value={lengthM} />
      </label>
    </div>
  {:else}
    <label class="field">
      <span>Protocol / technology</span>
      <input class="input" bind:value={protocol} list="virtual-protocols" placeholder="WireGuard, bridge, veth…" maxlength="60" />
      <datalist id="virtual-protocols">
        <option value="WireGuard"></option>
        <option value="Tailscale"></option>
        <option value="ZeroTier"></option>
        <option value="IPsec"></option>
        <option value="VXLAN"></option>
        <option value="bridge"></option>
        <option value="veth"></option>
        <option value="SSH tunnel"></option>
        <option value="Docker network"></option>
        <option value="VLAN"></option>
      </datalist>
    </label>
  {/if}

  <div class="grid-2">
    <label class="field">
      <span>Link label</span>
      <input class="input" bind:value={label} placeholder="Optional" maxlength="120" />
    </label>
    <label class="field">
      <span>Notes</span>
      <input class="input" bind:value={notes} placeholder="Optional" maxlength="5000" />
    </label>
  </div>

  <div class="modal-foot">
    <button class="btn" type="button" onclick={onclose}>Cancel</button>
    <button class="btn primary" type="submit" disabled={busy}>{connection ? 'Save connection' : 'Create connection'}</button>
  </div>
</form>

<style>
  .swatch {
    width: 20px;
    height: 20px;
    border-radius: 5px;
    border: 1px solid var(--border-strong);
    flex: 0 0 auto;
  }
</style>
