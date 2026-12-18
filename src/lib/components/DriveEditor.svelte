<script>
  import { command } from '$lib/api';
  import { DRIVE_MEDIA, DRIVE_STATUSES } from '$lib/types';
  import { POOL_LAYOUT_INFO } from '$lib/storage';

  let { ws, drive = null, bayId = null, onclose = () => {}, onnotify = () => {} } = $props();

  let bay_id = $state(drive?.bay_id ?? bayId ?? 0);
  let area_id = $state(drive?.area_id ?? 0);
  let pool_id = $state(drive?.pool_id ?? 0);
  let vdev_id = $state(drive?.vdev_id ?? 0);
  let label = $state(drive?.label ?? '');
  let make = $state(drive?.make ?? '');
  let model = $state(drive?.model ?? '');
  let serial = $state(drive?.serial ?? '');
  let capacity_gb = $state(drive?.capacity_gb ?? 0);
  let media = $state(drive?.media ?? 'hdd');
  let iface = $state(drive?.interface ?? 'SATA');
  let form_factor = $state(drive?.form_factor ?? '');
  let status = $state(drive?.status ?? 'healthy');
  let filesystem = $state(drive?.filesystem ?? '');
  let role = $state(drive?.role ?? '');
  let notes = $state(drive?.notes ?? '');
  let error = $state('');
  let busy = $state(false);

  let deviceById = $derived(new Map(ws.devices.map((d) => [d.id, d])));
  let sectionById = $derived(new Map(ws.bay_sections.map((s) => [s.id, s])));

  let bayOptions = $derived(
    ws.bays
      .map((b) => {
        const section = sectionById.get(b.section_id);
        const device = section ? deviceById.get(section.device_id) : null;
        return {
          id: b.id,
          label: `${device?.name || 'Device'} · ${section?.name || 'Bays'} · ${b.label}`
        };
      })
      .sort((a, b) => a.label.localeCompare(b.label))
  );

  let siteById = $derived(new Map(ws.sites.map((s) => [s.id, s])));
  let areaOptions = $derived(
    ws.areas
      .map((a) => ({
        id: a.id,
        label: `${a.name} · ${siteById.get(a.site_id)?.name || 'Site'}`,
        sort: [siteById.get(a.site_id)?.name || '', a.name].join(' ')
      }))
      .sort((a, b) => a.sort.localeCompare(b.sort))
  );
  let poolOptions = $derived(
    ws.pools.map((p) => ({
      id: p.id,
      label: `${p.name} (${deviceById.get(p.owner_device_id)?.name || 'device'})`
    }))
  );
  let poolVdevs = $derived(
    pool_id
      ? ws.pool_vdevs
          .filter((v) => v.pool_id === Number(pool_id))
          .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id)
      : []
  );

  $effect(() => {
    if (!pool_id) {
      vdev_id = 0;
      return;
    }
    if (!poolVdevs.some((v) => v.id === Number(vdev_id))) {
      vdev_id = poolVdevs[0]?.id ?? 0;
    }
  });

  let isMissing = $derived(drive != null && drive.bay_id == null && drive.pool_id != null);

  async function submit(e) {
    e.preventDefault();
    error = '';
    busy = true;
    try {
      const payload = {
        bay_id: bay_id ? Number(bay_id) : null,
        area_id: bay_id ? null : area_id ? Number(area_id) : null,
        pool_id: pool_id ? Number(pool_id) : null,
        vdev_id: pool_id && vdev_id ? Number(vdev_id) : null,
        label,
        make,
        model,
        serial,
        capacity_gb: Number(capacity_gb || 0),
        media,
        interface: iface,
        form_factor,
        status,
        filesystem,
        role,
        notes
      };
      if (drive) {
        await command('drive.update', { id: drive.id, ...payload });
        onnotify('Drive saved');
      } else {
        await command('drive.create', payload);
        onnotify('Drive added');
      }
      onclose();
    } catch (err) {
      error = err.message || 'Could not save drive';
    } finally {
      busy = false;
    }
  }

  async function pull() {
    if (!drive) return;
    busy = true;
    error = '';
    try {
      await command('drive.pull', { id: drive.id });
      onnotify(drive.pool_id ? 'Drive pulled — still a pool member, marked missing' : 'Drive pulled');
      onclose();
    } catch (err) {
      error = err.message || 'Could not pull drive';
    } finally {
      busy = false;
    }
  }

  async function remove() {
    if (!drive) return;
    if (!confirm('Delete this drive record?')) return;
    busy = true;
    error = '';
    try {
      await command('drive.delete', { id: drive.id });
      onnotify('Drive deleted');
      onclose();
    } catch (err) {
      error = err.message || 'Could not delete drive';
    } finally {
      busy = false;
    }
  }
</script>

<form class="stack" onsubmit={submit}>
  {#if error}<div class="notice error">{error}</div>{/if}
  {#if isMissing}
    <div class="notice">
      This drive is a pool member but is not in a bay — it is marked missing. Pick a bay to reinstall it, or choose a
      storage area to record where the pulled drive is kept.
    </div>
  {/if}
  <div class="grid-2">
    <label class="field">
      <span>Bay</span>
      <select class="input" bind:value={bay_id} disabled={busy}>
        <option value={0}>Not installed (loose / spare)</option>
        {#each bayOptions as b (b.id)}<option value={b.id}>{b.label}</option>{/each}
      </select>
    </label>
    <label class="field">
      <span>Pool</span>
      <select class="input" bind:value={pool_id} disabled={busy}>
        <option value={0}>None</option>
        {#each poolOptions as p (p.id)}<option value={p.id}>{p.label}</option>{/each}
      </select>
    </label>
  </div>
  {#if !Number(bay_id)}
    <label class="field">
      <span>Storage area / shelf</span>
      <select class="input" bind:value={area_id} disabled={busy}>
        <option value={0}>None (loose inventory)</option>
        {#each areaOptions as area (area.id)}<option value={area.id}>{area.label}</option>{/each}
      </select>
    </label>
  {/if}
  {#if pool_id}
    <label class="field">
      <span>Vdev / array</span>
      <select class="input" bind:value={vdev_id} disabled={busy || poolVdevs.length === 0}>
        {#each poolVdevs as v (v.id)}
          <option value={v.id}>{v.name} ({POOL_LAYOUT_INFO[v.layout]?.label || v.layout})</option>
        {/each}
      </select>
    </label>
    {#if poolVdevs.length > 1}
      <span class="small muted">Pick which array this drive belongs to in the pool.</span>
    {/if}
  {/if}
  <div class="grid-2">
    <label class="field">
      <span>Label / name</span>
      <input class="input" bind:value={label} placeholder="e.g. tank-01" maxlength="120" />
    </label>
    <label class="field">
      <span>Capacity (GB)</span>
      <input class="input" type="number" min="0" max="1000000" bind:value={capacity_gb} placeholder="16000 = 16 TB" />
    </label>
  </div>
  <div class="grid-2">
    <label class="field">
      <span>Media</span>
      <select class="input" bind:value={media}>
        {#each DRIVE_MEDIA as m (m)}<option value={m}>{m}</option>{/each}
      </select>
    </label>
    <label class="field">
      <span>Status</span>
      <select class="input" bind:value={status}>
        {#each DRIVE_STATUSES as s (s)}<option value={s}>{s}</option>{/each}
      </select>
    </label>
  </div>
  <div class="grid-2">
    <label class="field">
      <span>Make</span>
      <input class="input" bind:value={make} maxlength="120" />
    </label>
    <label class="field">
      <span>Model</span>
      <input class="input" bind:value={model} maxlength="120" />
    </label>
  </div>
  <div class="grid-3">
    <label class="field">
      <span>Interface</span>
      <input class="input" bind:value={iface} placeholder="SATA, SAS, NVMe" maxlength="60" />
    </label>
    <label class="field">
      <span>Form factor</span>
      <input class="input" bind:value={form_factor} placeholder="3.5&quot;" maxlength="40" />
    </label>
    <label class="field">
      <span>Serial</span>
      <input class="input mono" bind:value={serial} maxlength="120" />
    </label>
  </div>
  <div class="grid-2">
    <label class="field">
      <span>What it's used for</span>
      <input class="input" bind:value={role} placeholder="e.g. ZFS tank — media" maxlength="200" />
    </label>
    <label class="field">
      <span>Filesystem</span>
      <input class="input" bind:value={filesystem} placeholder="ZFS, ext4, Btrfs…" maxlength="60" />
    </label>
  </div>
  <label class="field">
    <span>Notes</span>
    <textarea class="input" rows="2" bind:value={notes} maxlength="5000"></textarea>
  </label>
  <div class="modal-foot">
    <div class="row" style="margin-right:auto;">
      {#if drive && drive.bay_id != null}
        <button class="btn sm" type="button" onclick={pull} disabled={busy}>Pull from bay</button>
      {/if}
      {#if drive && drive.pool_id == null}
        <button class="btn sm danger" type="button" onclick={remove} disabled={busy}>Delete</button>
      {/if}
    </div>
    <button class="btn" type="button" onclick={onclose}>Cancel</button>
    <button class="btn primary" type="submit" disabled={busy}>{drive ? 'Save drive' : 'Add drive'}</button>
  </div>
</form>
