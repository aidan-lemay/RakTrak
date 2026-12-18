<script>
  import { command } from '$lib/api';
  import Modal from '$lib/components/Modal.svelte';
  import DriveEditor from '$lib/components/DriveEditor.svelte';
  import PoolEditor from '$lib/components/PoolEditor.svelte';
  import { driveState, formatGb, poolHealthBadge } from '$lib/format';
  import { calculatePoolCapacity, POOL_LAYOUT_INFO } from '$lib/storage';

  let { data } = $props();
  const ws = $derived(data.workspace);

  let query = $state('');
  let stateFilter = $state('all');
  let poolFilter = $state('all');
  let driveModal = $state(null);
  let poolModal = $state(null);
  let showNewDrive = $state(false);
  let showNewPool = $state(false);
  let toast = $state(null);
  let busy = $state(false);

  let toastTimer;
  function notify(text, kind = 'success') {
    toast = { text, kind };
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toast = null), 4500);
  }

  let deviceById = $derived(new Map(ws.devices.map((d) => [d.id, d])));
  let siteById = $derived(new Map(ws.sites.map((s) => [s.id, s])));
  let sectionById = $derived(new Map(ws.bay_sections.map((s) => [s.id, s])));
  let bayById = $derived(new Map(ws.bays.map((b) => [b.id, b])));
  let areaById = $derived(new Map(ws.areas.map((a) => [a.id, a])));
  let poolById = $derived(new Map(ws.pools.map((p) => [p.id, p])));

  function bayInfo(bayId) {
    if (!bayId) return null;
    const bay = bayById.get(bayId);
    if (!bay) return null;
    const section = sectionById.get(bay.section_id);
    const device = section ? deviceById.get(section.device_id) : null;
    return { bay, section, device };
  }

  function driveSummary(d) {
    const info = bayInfo(d.bay_id);
    const area = d.area_id != null ? areaById.get(d.area_id) : null;
    const areaSite = area ? siteById.get(area.site_id) : null;
    return {
      state: driveState(d),
      location: info
        ? `${info.device?.name || 'Device'} · ${info.section?.name || 'Bays'} · ${info.bay.label}`
        : area
          ? `${area.name}${areaSite ? ` · ${areaSite.name}` : ''}`
          : null,
      area,
      pool: d.pool_id ? poolById.get(d.pool_id) : null
    };
  }

  let summaries = $derived(ws.drives.map((d) => ({ drive: d, ...driveSummary(d) })));

  let stats = $derived.by(() => {
    let raw = 0;
    let installed = 0;
    let unassigned = 0;
    let missing = 0;
    for (const d of ws.drives) {
      raw += Number(d.capacity_gb || 0);
      if (d.bay_id == null) {
        if (d.pool_id != null) missing += 1;
        else unassigned += 1;
      } else {
        installed += 1;
      }
    }
    return {
      raw,
      installed,
      unassigned,
      missing,
      occupied: new Set(ws.drives.filter((d) => d.bay_id != null).map((d) => d.bay_id)).size,
      bays: ws.bays.length,
      pools: ws.pools.length
    };
  });

  let filtered = $derived.by(() => {
    const q = query.trim().toLowerCase();
    return summaries.filter(({ drive: d, state, pool, location }) => {
      if (stateFilter !== 'all' && state.key !== stateFilter) return false;
      if (poolFilter === 'none' && d.pool_id != null) return false;
      if (poolFilter !== 'all' && poolFilter !== 'none' && d.pool_id !== Number(poolFilter)) return false;
      if (!q) return true;
      const hay = [d.label, d.make, d.model, d.serial, d.role, d.filesystem, state.label, pool?.name || '', location || '']
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  });

  function isMobileViewport() {
    return typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches;
  }

  function openDriveModal(drive) {
    if (isMobileViewport()) return;
    driveModal = drive;
  }

  function openNewDrive() {
    if (isMobileViewport()) return;
    showNewDrive = true;
  }

  function openPoolModal(pool) {
    if (isMobileViewport()) return;
    poolModal = pool;
  }

  function openNewPool() {
    if (isMobileViewport()) return;
    if (ws.devices.length === 0) {
      notify('Add a device first', 'error');
      return;
    }
    showNewPool = true;
  }

  async function deleteDrive(drive) {
    if (!confirm(`Delete drive "${drive.label || drive.model || drive.serial || drive.id}"?`)) return;
    busy = true;
    try {
      await command('drive.delete', { id: drive.id });
      notify('Drive deleted');
    } catch (err) {
      notify(err.message || 'Delete failed', 'error');
    } finally {
      busy = false;
    }
  }

  async function savePoolTemplate(pool) {
    busy = true;
    try {
      await command('template.create', { kind: 'pool', source_id: pool.id });
      notify('Saved as pool template');
    } catch (err) {
      notify(err.message || 'Could not save template', 'error');
    } finally {
      busy = false;
    }
  }

  async function deletePool(pool) {
    if (!confirm(`Delete pool "${pool.name}"? Drives stay in inventory but leave the pool.`)) return;
    busy = true;
    try {
      await command('pool.delete', { id: pool.id });
      notify('Pool deleted');
    } catch (err) {
      notify(err.message || 'Delete failed', 'error');
    } finally {
      busy = false;
    }
  }
</script>

<div class="page-head">
  <div>
    <h1>Storage</h1>
    <p class="sub">Drives, bays, and pools across your lab.</p>
  </div>
  <div class="row edit-only">
    <button class="btn" onclick={openNewDrive} disabled={busy}>Add loose drive</button>
    <button class="btn primary" onclick={openNewPool} disabled={busy || ws.devices.length === 0}>Add pool</button>
  </div>
</div>

<div class="grid-4 stats-row">
  <div class="stat">
    <div class="stat-value">{formatGb(stats.raw)}</div>
    <div class="stat-label">Total recorded capacity</div>
  </div>
  <div class="stat">
    <div class="stat-value">{stats.installed}<span class="muted"> / {ws.drives.length}</span></div>
    <div class="stat-label">Drives in bays</div>
  </div>
  <div class="stat">
    <div class="stat-value">{stats.occupied}<span class="muted"> / {stats.bays}</span></div>
    <div class="stat-label">Bays occupied</div>
  </div>
  <div class="stat">
    <div class="stat-value">{stats.unassigned}<span class="muted"> loose · {stats.missing} missing</span></div>
    <div class="stat-label">Loose or missing drives</div>
  </div>
</div>

<section class="stack" style="margin-top:18px;">
  <div class="card flush">
    <div class="card-head filter-bar">
      <div class="row">
        <input class="input sm search" placeholder="Search label, model, serial, role…" bind:value={query} />
        <select class="input sm auto" bind:value={stateFilter} aria-label="Drive state">
          <option value="all">All states</option>
          <option value="installed">Installed</option>
          <option value="unassigned">Unassigned</option>
          <option value="missing">Missing</option>
        </select>
        <select class="input sm auto" bind:value={poolFilter} aria-label="Pool">
          <option value="all">All pools</option>
          <option value="none">No pool</option>
          {#each ws.pools as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
        </select>
      </div>
      <span class="small muted">{filtered.length} of {ws.drives.length} drives</span>
    </div>
    {#if ws.drives.length === 0}
      <div class="empty">No drives yet. Add one from a device's bay map or as a loose drive.</div>
    {:else if filtered.length === 0}
      <div class="empty">No drives match those filters.</div>
    {:else}
      <div class="table-wrap">
        <table class="table">
          <thead>
            <tr>
              <th>Drive</th>
              <th>Location</th>
              <th>Pool</th>
              <th>Used for</th>
              <th>Size</th>
              <th>Status</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {#each filtered as { drive: d, state, location, pool } (d.id)}
              <tr>
                <td>
                  <div class="stack-sm">
                    <span class="row-label">{d.label || d.model || 'Unnamed drive'}</span>
                    <span class="small muted">
                      {d.media}{d.interface ? ` · ${d.interface}` : ''}{d.make || d.model ? ` · ${[d.make, d.model].filter(Boolean).join(' ')}` : ''}{d.serial ? ` · ${d.serial}` : ''}
                    </span>
                  </div>
                </td>
                <td>
                  {#if location}
                    <span>{location}</span>
                    {#if state.key === 'missing'}<span class="badge warn">missing</span>{/if}
                  {:else}
                    <span class="badge" class:warn={state.key === 'missing'}>{state.label}</span>
                  {/if}
                </td>
                <td>
                  {#if pool}
                    <span class="badge accent">{pool.name}</span>
                  {:else}
                    <span class="muted">—</span>
                  {/if}
                </td>
                <td>
                  {#if d.role}<div>{d.role}</div>{/if}
                  {#if d.filesystem}<div class="small muted">{d.filesystem}</div>{/if}
                  {#if !d.role && !d.filesystem}<span class="muted">—</span>{/if}
                </td>
                <td class="nowrap">{formatGb(d.capacity_gb)}</td>
                <td>
                  <span class="badge" class:ok={d.status === 'healthy'} class:warn={d.status === 'degraded' || d.status === 'spare' || d.status === 'unknown'} class:err={d.status === 'failed'}>
                    {d.status}
                  </span>
                </td>
                <td class="actions">
                  <span class="row tight edit-only" style="justify-content:flex-end;">
                    <button class="btn ghost sm" onclick={() => openDriveModal(d)} disabled={busy}>Edit</button>
                    {#if d.pool_id == null}
                      <button class="btn ghost sm danger" onclick={() => deleteDrive(d)} disabled={busy}>Delete</button>
                    {/if}
                  </span>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </div>

  <div class="card flush">
    <div class="card-head">
      <span class="section-title">Pools</span>
      <span class="small muted">{ws.pools.length} total</span>
    </div>
    {#if ws.pools.length === 0}
      <div class="empty">No pools documented yet. A pool groups installed drives and keeps its own notes and manual usable capacity.</div>
    {:else}
      <div class="pool-grid">
        {#each ws.pools as p (p.id)}
          {@const owner = deviceById.get(p.owner_device_id)}
          {@const members = ws.drives.filter((d) => d.pool_id === p.id)}
          {@const cap = calculatePoolCapacity(p, ws.pool_vdevs, ws.drives)}
          <div class="pool-card">
            <div class="row between">
              <div class="stack-sm">
                <span class="row-label">{p.name}</span>
                <span class="small muted">{owner?.name || 'Unknown owner'} · {p.kind}</span>
              </div>
              <span class="badge dot" class:ok={poolHealthBadge(p.health) === 'ok'} class:warn={poolHealthBadge(p.health) === 'warn'} class:err={poolHealthBadge(p.health) === 'err'}>
                {p.health}
              </span>
            </div>
            <div class="row pool-numbers">
              <span>
                <span class="stat-inline">{formatGb(cap.effective_usable_gb)}</span>
                <span class="small muted">usable {cap.manual_override ? '(manual)' : '(auto)'}</span>
              </span>
              <span><span class="stat-inline">{formatGb(cap.raw_gb)}</span> <span class="small muted">raw members</span></span>
            </div>
            {#if !cap.manual_override && cap.auto_usable_gb == null && members.length > 0}
              <span class="small muted">Choose a vdev layout to estimate usable capacity.</span>
            {/if}
            {#if p.notes}<p class="small muted">{p.notes}</p>{/if}
            {#if cap.vdevs.length === 0}
              <div class="small muted">No vdevs defined.</div>
            {/if}
            {#each cap.vdevs as vr (vr.vdev.id)}
              {@const vMembers = members.filter((m) => m.vdev_id === vr.vdev.id)}
              <div class="vdev-block">
                <div class="member-row">
                  <span class="mono">{vr.vdev.name}</span>
                  <span class="badge">{POOL_LAYOUT_INFO[vr.vdev.layout]?.label || vr.vdev.layout}</span>
                  <span class="muted">{vr.drive_count} drives{vr.usable_gb != null ? ` · ${formatGb(vr.usable_gb)} usable` : ''}</span>
                </div>
                {#if vMembers.length === 0}
                  <div class="small muted">No drives assigned yet.</div>
                {/if}
                {#each vMembers as m (m.id)}
                  {@const info = bayInfo(m.bay_id)}
                  <div class="member-row">
                    <span class="mono">{info?.bay.label || driveState(m).label}</span>
                    <span>{m.label || m.model || 'Drive'}</span>
                    <span class="muted">{formatGb(m.capacity_gb)}</span>
                    {#if !m.bay_id}
                      <span class="badge err">missing</span>
                      {#if m.area_id != null && areaById.get(m.area_id)}
                        <span class="badge">{areaById.get(m.area_id).name}</span>
                      {/if}
                    {/if}
                  </div>
                {/each}
              </div>
            {/each}
            <div class="row edit-only">
              <button class="btn ghost sm" onclick={() => openPoolModal(p)} disabled={busy}>Edit pool</button>
              <button class="btn ghost sm" onclick={() => savePoolTemplate(p)} disabled={busy}>Save as template</button>
              <span class="spacer"></span>
              <button class="btn ghost sm danger" onclick={() => deletePool(p)} disabled={busy}>Delete</button>
            </div>
          </div>
        {/each}
      </div>
    {/if}
  </div>
</section>

{#if driveModal}
  <Modal title={`Edit ${driveModal.label || 'drive'}`} onclose={() => (driveModal = null)}>
    <DriveEditor {ws} drive={driveModal} onnotify={notify} onclose={() => (driveModal = null)} />
  </Modal>
{/if}

{#if showNewDrive}
  <Modal title="Add loose drive" onclose={() => (showNewDrive = false)}>
    <DriveEditor {ws} onnotify={notify} onclose={() => (showNewDrive = false)} />
  </Modal>
{/if}

{#if poolModal}
  <Modal title={`Edit ${poolModal.name}`} onclose={() => (poolModal = null)}>
    <PoolEditor {ws} pool={poolModal} onnotify={notify} onclose={() => (poolModal = null)} />
  </Modal>
{/if}

{#if showNewPool}
  <Modal title="Add pool" onclose={() => (showNewPool = false)}>
    <PoolEditor {ws} ownerDeviceId={ws.devices[0]?.id ?? null} onnotify={notify} onclose={() => (showNewPool = false)} />
  </Modal>
{/if}

{#if toast}
  <div class="toast" class:error={toast.kind === 'error'} role="status">{toast.text}</div>
{/if}

<style>
  .filter-bar {
    padding: 10px 12px;
    flex-wrap: wrap;
  }

  .search {
    width: 230px;
    max-width: 100%;
  }

  .auto {
    width: auto;
  }

  .stats-row {
    margin-bottom: 4px;
  }

  .row-label {
    font-weight: 600;
    font-size: 13px;
    overflow-wrap: anywhere;
  }

  .pool-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
    gap: 12px;
    padding: 12px;
  }

  .pool-card {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 12px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
    min-width: 0;
  }

  .pool-numbers {
    gap: 14px;
  }

  .stat-inline {
    font-weight: 650;
    font-size: 15px;
  }

  .members {
    display: flex;
    flex-direction: column;
    gap: 3px;
    padding-top: 6px;
    border-top: 1px solid var(--border);
  }

  .vdev-block {
    display: flex;
    flex-direction: column;
    gap: 3px;
    padding-top: 6px;
    border-top: 1px solid var(--border);
  }

  .member-row {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    font-size: 12px;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .member-row > span:first-child {
    min-width: 56px;
    color: var(--muted);
  }
</style>
