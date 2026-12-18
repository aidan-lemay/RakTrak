<script>
  import { command } from '$lib/api';
  import { POOL_HEALTH, POOL_KINDS, POOL_LAYOUTS } from '$lib/types';
  import { POOL_LAYOUT_INFO } from '$lib/storage';

  let { ws, pool = null, ownerDeviceId = null, onclose = () => {}, onnotify = () => {} } = $props();

  let owner_device_id = $state(pool?.owner_device_id ?? ownerDeviceId ?? 0);
  let name = $state(pool?.name ?? '');
  let kind = $state(pool?.kind ?? 'zfs');
  let usable_capacity_gb = $state(pool?.usable_capacity_gb ?? 0);
  let health = $state(pool?.health ?? 'healthy');
  let notes = $state(pool?.notes ?? '');
  let vdevs = $state(
    pool
      ? ws.pool_vdevs
          .filter((v) => v.pool_id === pool.id)
          .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id)
          .map((v) => ({ id: v.id, name: v.name, layout: v.layout }))
      : [{ id: null, name: 'vdev-1', layout: 'other' }]
  );
  let vdevError = $state('');
  let error = $state('');
  let busy = $state(false);

  let devices = $derived(
    [...ws.devices].sort((a, b) => a.name.localeCompare(b.name))
  );

  function addVdev() {
    vdevs = [...vdevs, { id: null, name: `vdev-${vdevs.length + 1}`, layout: 'mirror' }];
  }

  function removeVdev(index) {
    if (vdevs.length <= 1) return;
    vdevs = vdevs.filter((_, i) => i !== index);
  }

  async function submit(e) {
    e.preventDefault();
    error = '';
    vdevError = '';
    if (!owner_device_id) {
      error = 'Pick the owner device';
      return;
    }
    if (vdevs.some((v) => !v.name.trim())) {
      vdevError = 'Every vdev needs a name';
      return;
    }
    busy = true;
    try {
      const payload = {
        owner_device_id: Number(owner_device_id),
        name,
        kind,
        usable_capacity_gb: Number(usable_capacity_gb || 0),
        health,
        notes,
        vdevs: vdevs.map((v) => ({ id: v.id, name: v.name.trim(), layout: v.layout }))
      };
      if (pool) {
        await command('pool.update', { id: pool.id, ...payload });
        onnotify('Pool saved');
      } else {
        await command('pool.create', payload);
        onnotify('Pool created');
      }
      onclose();
    } catch (err) {
      error = err.message || 'Could not save pool';
    } finally {
      busy = false;
    }
  }

  async function remove() {
    if (!pool) return;
    if (!confirm(`Delete pool "${pool.name}"? Member drives stay in inventory but leave the pool.`)) return;
    busy = true;
    error = '';
    try {
      await command('pool.delete', { id: pool.id });
      onnotify('Pool deleted');
      onclose();
    } catch (err) {
      error = err.message || 'Could not delete pool';
    } finally {
      busy = false;
    }
  }
</script>

<form class="stack" onsubmit={submit}>
  {#if error}<div class="notice error">{error}</div>{/if}
  <div class="grid-2">
    <label class="field">
      <span>Owner device</span>
      <select class="input" bind:value={owner_device_id} disabled={busy || !!pool}>
        <option value={0}>Select device…</option>
        {#each devices as d (d.id)}<option value={d.id}>{d.name}</option>{/each}
      </select>
    </label>
    <label class="field">
      <span>Name</span>
      <input class="input" bind:value={name} required maxlength="120" />
    </label>
  </div>
  <div class="grid-3">
    <label class="field">
      <span>Kind</span>
      <select class="input" bind:value={kind}>
        {#each POOL_KINDS as k (k)}<option value={k}>{k}</option>{/each}
      </select>
    </label>
    <label class="field">
      <span>Usable override (GB; 0 = auto)</span>
      <input class="input" type="number" min="0" max="10000000" bind:value={usable_capacity_gb} />
    </label>
    <label class="field">
      <span>Health</span>
      <select class="input" bind:value={health}>
        {#each POOL_HEALTH as h (h)}<option value={h}>{h}</option>{/each}
      </select>
    </label>
  </div>
  <p class="small muted">Leave usable override at 0 to estimate from vdev layouts and drive capacities; set it to override the estimate.</p>

  <div class="stack-sm">
    <div class="row between">
      <span class="section-title">Vdevs / arrays</span>
      <button class="btn ghost sm" type="button" onclick={addVdev} disabled={busy}>Add vdev</button>
    </div>
    {#if vdevError}<div class="notice error">{vdevError}</div>{/if}
    {#each vdevs as v, idx (v.id ?? `new-${idx}`)}
      <div class="vdev-edit-row">
        <input class="input sm" bind:value={v.name} placeholder="vdev name" maxlength="80" aria-label="Vdev name" />
        <select class="input sm" bind:value={v.layout} aria-label="Vdev layout">
          {#each POOL_LAYOUTS as layout (layout)}
            <option value={layout}>{POOL_LAYOUT_INFO[layout]?.label || layout}</option>
          {/each}
        </select>
        <button
          class="btn ghost sm danger"
          type="button"
          onclick={() => removeVdev(idx)}
          disabled={busy || vdevs.length <= 1}
          title={vdevs.length <= 1 ? 'A pool needs at least one vdev' : 'Remove vdev'}
        >
          Remove
        </button>
      </div>
      <span class="small muted">{POOL_LAYOUT_INFO[v.layout]?.description || ''}</span>
    {/each}
    {#if pool}<span class="small muted">A vdev with drives assigned cannot be removed until you move those drives.</span>{/if}
  </div>

  <label class="field">
    <span>Notes</span>
    <textarea class="input" rows="2" bind:value={notes} maxlength="5000"></textarea>
  </label>
  <div class="modal-foot">
    {#if pool}
      <button class="btn sm danger" type="button" onclick={remove} disabled={busy} style="margin-right:auto;">Delete pool</button>
    {/if}
    <button class="btn" type="button" onclick={onclose}>Cancel</button>
    <button class="btn primary" type="submit" disabled={busy}>{pool ? 'Save pool' : 'Create pool'}</button>
  </div>
</form>

<style>
  .vdev-edit-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr) auto;
    gap: 6px;
    align-items: center;
  }
</style>
