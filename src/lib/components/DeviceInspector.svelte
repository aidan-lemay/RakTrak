<script>
  import { command } from '$lib/api';
  import { DEVICE_CATEGORIES, DEVICE_STATUSES, MOUNT_FACES } from '$lib/types';

  let { device, ws, onnotify = () => {}, ondelete = () => {}, onselect = () => {} } = $props();

  let tabs = $derived([{ key: 'overview', label: 'Overview' }]);
  let tab = $state('overview');
  let draft = $state({});
  let placeRackId = $state('');
  let placeU = $state(1);
  let busy = $state(false);

  $effect(() => {
    draft = {
      name: device.name,
      role: device.role,
      category: device.category,
      make: device.make,
      model: device.model,
      u_height: device.u_height,
      mount_face: device.mount_face,
      status: device.status,
      notes: device.notes
    };
    placeRackId = device.rack_id ?? '';
    placeU = device.u_start ?? 1;
  });

  let site = $derived(ws.sites.find((s) => s.id === device.site_id) || null);
  let siteRacks = $derived(ws.racks.filter((r) => r.site_id === device.site_id));
  let currentRack = $derived(ws.racks.find((r) => r.id === device.rack_id) || null);
  let unplaced = $derived(device.rack_id == null);

  async function run(fn, okMessage) {
    busy = true;
    try {
      await fn();
      if (okMessage) onnotify(okMessage);
    } catch (err) {
      onnotify(err.message || 'Something went wrong', 'error');
    } finally {
      busy = false;
    }
  }

  function save() {
    run(
      () =>
        command('device.update', {
          id: device.id,
          ...draft,
          u_height: Number(draft.u_height)
        }),
      'Device saved'
    );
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
    run(() => command('device.unplace', { id: device.id }), 'Moved to unplaced devices');
  }

  async function duplicate() {
    await run(async () => {
      const res = await command('device.duplicate', { id: device.id });
      onselect(res.id);
    }, 'Device duplicated (unplaced)');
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
</script>

<div class="inspector card">
  <div class="insp-header">
    <div>
      <div class="insp-title">{device.name}</div>
      <div class="insp-sub">
        {#if currentRack}
          {currentRack.name} · U{device.u_start}–U{(device.u_start ?? 1) + device.u_height - 1}
        {:else}
          Unplaced · {site?.name || 'Site'}
        {/if}
      </div>
    </div>
    <span class="badge">{device.u_height}U</span>
  </div>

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
      <label class="field">
        <span>Notes</span>
        <textarea class="input" rows="3" bind:value={draft.notes} disabled={busy}></textarea>
      </label>
      <div class="row edit-only">
        <button class="btn primary" onclick={save} disabled={busy}>Save changes</button>
        <span class="spacer"></span>
        <button class="btn ghost sm" onclick={duplicate} disabled={busy}>Duplicate</button>
        <button class="btn danger sm" onclick={remove} disabled={busy}>Delete</button>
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
              <button class="btn sm" onclick={unplace} disabled={busy}>Unplace</button>
            {/if}
          </div>
          <p class="small muted">Or drag the device in the rack elevation.</p>
        {/if}
      </div>

      <div class="kv">
        <dt>Site</dt>
        <dd>{site?.name || '—'}</dd>
        <dt>Device ID</dt>
        <dd class="mono">#{device.id}</dd>
      </div>
    </div>
  {/if}

  {#if tab !== 'overview'}
    <div class="empty">Nothing here yet.</div>
  {/if}
</div>

<style>
  .inspector {
    padding: 14px;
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
</style>
