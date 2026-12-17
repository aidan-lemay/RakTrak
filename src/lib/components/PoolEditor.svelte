<script>
  import { command } from '$lib/api';
  import { POOL_HEALTH, POOL_KINDS } from '$lib/types';

  let { ws, pool = null, ownerDeviceId = null, onclose = () => {}, onnotify = () => {} } = $props();

  let owner_device_id = $state(pool?.owner_device_id ?? ownerDeviceId ?? 0);
  let name = $state(pool?.name ?? '');
  let kind = $state(pool?.kind ?? 'zfs');
  let usable_capacity_gb = $state(pool?.usable_capacity_gb ?? 0);
  let health = $state(pool?.health ?? 'healthy');
  let notes = $state(pool?.notes ?? '');
  let error = $state('');
  let busy = $state(false);

  let devices = $derived(
    [...ws.devices].sort((a, b) => a.name.localeCompare(b.name))
  );

  async function submit(e) {
    e.preventDefault();
    error = '';
    if (!owner_device_id) {
      error = 'Pick the owner device';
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
        notes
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
      <span>Usable capacity (GB)</span>
      <input class="input" type="number" min="0" max="10000000" bind:value={usable_capacity_gb} />
    </label>
    <label class="field">
      <span>Health</span>
      <select class="input" bind:value={health}>
        {#each POOL_HEALTH as h (h)}<option value={h}>{h}</option>{/each}
      </select>
    </label>
  </div>
  <p class="small muted">Usable capacity is documented manually; it is never overwritten by the raw sum of member drives.</p>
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
