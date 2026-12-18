<script>
  import { untrack } from 'svelte';
  import { page } from '$app/state';
  import { command } from '$lib/api';
  import Modal from '$lib/components/Modal.svelte';
  import DeviceInspector from '$lib/components/DeviceInspector.svelte';
  import { areaKindLabel, driveState, formatGb } from '$lib/format';
  import { AREA_KINDS } from '$lib/types';

  let { data } = $props();
  const ws = $derived(data.workspace);

  const initial = untrack(() => {
    const requestedSite = Number(page.url.searchParams.get('site'));
    const requestedDevice = Number(page.url.searchParams.get('device'));
    const device = data.workspace.devices.find((d) => d.id === requestedDevice) ?? null;
    const siteId =
      data.workspace.sites.find((s) => s.id === (device?.site_id ?? requestedSite))?.id ??
      data.workspace.sites[0]?.id ??
      null;
    return { siteId, deviceId: device?.site_id === siteId ? device.id : null };
  });

  let siteId = $state(initial.siteId);
  let deviceId = $state(initial.deviceId);
  let modal = $state(null);
  let busy = $state(false);
  let toast = $state(null);
  let mobile = $state(false);
  let dragging = $state(null);
  let dragOverTarget = $state('');
  let liveLayout = $state({});
  let pointerDrag = $state(null);

  let areaForm = $state({ id: null, name: '', kind: 'zone', color: '', notes: '' });

  let toastTimer;
  function notify(text, kind = 'success') {
    toast = { text, kind };
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toast = null), 4500);
  }

  $effect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(max-width: 767px)');
    const update = () => (mobile = mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  });

  let site = $derived(ws.sites.find((s) => s.id === siteId) ?? ws.sites[0] ?? null);
  let areas = $derived(
    site
      ? ws.areas
          .filter((a) => a.site_id === site.id)
          .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id)
      : []
  );
  let areaById = $derived(new Map(areas.map((a) => [a.id, a])));
  let siteRacks = $derived(site ? ws.racks.filter((r) => r.site_id === site.id) : []);
  let siteDevices = $derived(site ? ws.devices.filter((d) => d.site_id === site.id) : []);
  let unrackedDevices = $derived(siteDevices.filter((d) => d.rack_id == null));
  let device = $derived(ws.devices.find((d) => d.id === deviceId) ?? null);

  function devicesInArea(areaId) {
    return unrackedDevices.filter((d) => d.area_id === areaId);
  }

  function racksInArea(areaId) {
    return siteRacks.filter((r) => r.area_id === areaId);
  }

  function drivesInArea(areaId) {
    return ws.drives.filter((d) => d.bay_id == null && d.area_id === areaId);
  }

  function rackDeviceCount(rackId) {
    return siteDevices.filter((d) => d.rack_id === rackId).length;
  }

  function portCount(deviceId) {
    return ws.interfaces.filter((i) => i.device_id === deviceId && i.medium === 'physical').length;
  }

  let unassignedDevices = $derived(unrackedDevices.filter((d) => d.area_id == null || !areaById.has(d.area_id)));
  let unassignedRacks = $derived(siteRacks.filter((r) => r.area_id == null || !areaById.has(r.area_id)));
  let unassignedDrives = $derived(ws.drives.filter((d) => d.bay_id == null && d.area_id == null));

  function boxPos(area) {
    return liveLayout[area.id] ?? { x: area.x, y: area.y, w: area.w, h: area.h };
  }

  let boardWidth = $derived(
    Math.max(
      720,
      ...areas.map((a) => {
        const p = boxPos(a);
        return p.x + p.w + 40;
      })
    )
  );
  let boardHeight = $derived(
    Math.max(
      480,
      ...areas.map((a) => {
        const p = boxPos(a);
        return p.y + p.h + 40;
      })
    )
  );

  function selectSite(id) {
    siteId = id;
    deviceId = null;
    dragging = null;
    dragOverTarget = '';
    liveLayout = {};
    pointerDrag = null;
  }

  function openAreaModal(area = null) {
    if (!site) return;
    areaForm = area
      ? { id: area.id, name: area.name, kind: area.kind, color: area.color, notes: area.notes }
      : { id: null, name: '', kind: 'zone', color: '', notes: '' };
    modal = 'area';
  }

  function closeModal() {
    modal = null;
  }

  async function submitArea(e) {
    e.preventDefault();
    busy = true;
    try {
      if (areaForm.id) {
        await command('area.update', { ...areaForm });
        notify('Area updated');
      } else {
        await command('area.create', { ...areaForm, site_id: site.id });
        notify('Area created');
      }
      modal = null;
    } catch (err) {
      notify(err.message || 'Could not save area', 'error');
    } finally {
      busy = false;
    }
  }

  async function deleteArea() {
    if (!areaForm.id) return;
    if (!confirm(`Delete area "${areaForm.name}"? Its devices, racks, and stored drives become unassigned.`)) return;
    busy = true;
    try {
      await command('area.delete', { id: areaForm.id });
      modal = null;
      notify('Area deleted');
    } catch (err) {
      notify(err.message || 'Could not delete area', 'error');
    } finally {
      busy = false;
    }
  }

  function startDeviceDrag(e, d) {
    if (mobile) {
      e.preventDefault();
      return;
    }
    dragging = { kind: 'device', id: d.id, name: d.name };
    deviceId = d.id;
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', d.name);
    }
  }

  function startRackDrag(e, r) {
    if (mobile) {
      e.preventDefault();
      return;
    }
    dragging = { kind: 'rack', id: r.id, name: r.name };
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', r.name);
    }
  }

  function startDriveDrag(e, drive) {
    if (mobile) {
      e.preventDefault();
      return;
    }
    const name = drive.label || drive.model || drive.serial || 'Drive';
    dragging = { kind: 'drive', id: drive.id, name };
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', name);
    }
  }

  function endDrag() {
    dragging = null;
    dragOverTarget = '';
  }

  function allowDrop(e, target) {
    if (!dragging) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    dragOverTarget = target;
  }

  function leaveDrop(e, target) {
    if (e.currentTarget.contains(e.relatedTarget)) return;
    if (dragOverTarget === target) dragOverTarget = '';
  }

  async function dropOn(e, areaId) {
    e.preventDefault();
    const drag = dragging;
    dragging = null;
    dragOverTarget = '';
    if (!drag) return;
    try {
      if (drag.kind === 'device') {
        await command('device.setArea', { id: drag.id, area_id: areaId });
      } else if (drag.kind === 'drive') {
        await command('drive.setArea', { id: drag.id, area_id: areaId });
      } else {
        await command('rack.setArea', { id: drag.id, area_id: areaId });
      }
      const label = areaId == null ? 'Unassigned' : areaById.get(areaId)?.name || 'area';
      notify(`${drag.name} moved to ${label}`);
    } catch (err) {
      notify(err.message || 'Could not move item', 'error');
    }
  }

  function startMove(e, area) {
    if (mobile || e.button !== 0) return;
    if (e.target.closest('button, a, input, select')) return;
    e.preventDefault();
    const pos = boxPos(area);
    pointerDrag = { id: area.id, mode: 'move', startX: e.clientX, startY: e.clientY, orig: { ...pos }, moved: false };
    liveLayout = { ...liveLayout, [area.id]: { ...pos } };
  }

  function startResize(e, area) {
    if (mobile || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const pos = boxPos(area);
    pointerDrag = { id: area.id, mode: 'resize', startX: e.clientX, startY: e.clientY, orig: { ...pos }, moved: false };
    liveLayout = { ...liveLayout, [area.id]: { ...pos } };
  }

  function handlePointerMove(e) {
    if (!pointerDrag) return;
    const d = pointerDrag;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    let next;
    if (d.mode === 'move') {
      next = {
        ...d.orig,
        x: Math.max(0, Math.round(d.orig.x + dx)),
        y: Math.max(0, Math.round(d.orig.y + dy))
      };
    } else {
      next = {
        ...d.orig,
        w: Math.min(2000, Math.max(240, Math.round(d.orig.w + dx))),
        h: Math.min(2000, Math.max(160, Math.round(d.orig.h + dy)))
      };
    }
    pointerDrag = { ...d, moved: d.moved || Math.abs(dx) > 2 || Math.abs(dy) > 2 };
    liveLayout = { ...liveLayout, [d.id]: next };
  }

  async function handlePointerUp() {
    const d = pointerDrag;
    if (!d) return;
    pointerDrag = null;
    if (!d.moved) {
      const rest = { ...liveLayout };
      delete rest[d.id];
      liveLayout = rest;
      return;
    }
    const pos = liveLayout[d.id];
    try {
      await command('area.layout', { id: d.id, x: pos.x, y: pos.y, w: pos.w, h: pos.h });
    } catch (err) {
      notify(err.message || 'Could not save area layout', 'error');
    }
    const rest = { ...liveLayout };
    delete rest[d.id];
    liveLayout = rest;
  }
</script>

<svelte:window onpointermove={handlePointerMove} onpointerup={handlePointerUp} />

<div class="page-head">
  <div>
    <h1>Areas</h1>
    <p class="sub">Box gear into the places it lives. Drag devices, racks, and drives between boxes to reassign them.</p>
  </div>
  <div class="row edit-only">
    {#if site}
      <button class="btn primary" onclick={() => openAreaModal()} disabled={busy}>Add area</button>
    {/if}
  </div>
</div>

{#if !site}
  <div class="card empty-card">
    <h2>Start with a site</h2>
    <p class="muted">Areas belong to a site. Create a site on the Racks page first.</p>
    <div class="row edit-only" style="justify-content:center; margin-top:14px;">
      <a class="btn primary" href="/racks">Go to Racks</a>
    </div>
  </div>
{:else}
  <div class="site-bar">
    <div class="site-chips scroll-x" role="tablist" aria-label="Sites">
      {#each ws.sites as s (s.id)}
        <button
          class="site-chip"
          class:active={site.id === s.id}
          role="tab"
          aria-selected={site.id === s.id}
          onclick={() => selectSite(s.id)}
        >
          <span>{s.name}</span>
          <span class="chip-kind">{ws.areas.filter((a) => a.site_id === s.id).length} areas</span>
        </button>
      {/each}
    </div>
  </div>
  {#if site.notes}<p class="small muted site-notes">{site.notes}</p>{/if}

  {#if areas.length === 0}
    <div class="card empty-card">
      <h2>No areas at {site.name}</h2>
      <p class="muted">
        Create boxes for places like Attic, Second floor, Office, or a rack area. Devices and racks assigned to an area are
        grouped together on this board without needing a rack.
      </p>
      <div class="row edit-only" style="justify-content:center; margin-top:14px;">
        <button class="btn primary" onclick={() => openAreaModal()} disabled={busy}>Create your first area</button>
      </div>
    </div>
  {/if}

  <div class="areas-layout">
    <div class="stack areas-main">
      {#if areas.length > 0}
        <div class="board-scroll">
          <div
            class="board-canvas"
            class:pointer-active={pointerDrag != null}
            style="width:{boardWidth}px; height:{boardHeight}px"
          >
            {#each areas as area (area.id)}
              {@const pos = boxPos(area)}
              {@const areaDevices = devicesInArea(area.id)}
              {@const areaRacks = racksInArea(area.id)}
              {@const areaDrives = drivesInArea(area.id)}
              <section
                class="area-box"
                class:drag-over={dragOverTarget === String(area.id)}
                class:area-mobile={mobile}
                style="left:{pos.x}px; top:{pos.y}px; width:{pos.w}px; height:{pos.h}px"
                aria-label={area.name}
                ondragover={(e) => allowDrop(e, String(area.id))}
                ondragleave={(e) => leaveDrop(e, String(area.id))}
                ondrop={(e) => dropOn(e, area.id)}
              >
                <div class="box-head" onpointerdown={(e) => startMove(e, area)}>
                  <div class="box-title">
                    {#if area.color}<span class="swatch" style="background:{area.color}" title={area.color}></span>{/if}
                    <span class="strong">{area.name}</span>
                    <span class="badge">{areaKindLabel(area.kind)}</span>
                  </div>
                  <div class="row tight">
                    <span class="small muted box-count">
                      {areaRacks.length} {areaRacks.length === 1 ? 'rack' : 'racks'} · {areaDevices.length}
                      {areaDevices.length === 1 ? 'device' : 'devices'}{#if areaDrives.length > 0}
                        · {areaDrives.length} {areaDrives.length === 1 ? 'drive' : 'drives'}{/if}
                    </span>
                    <button class="btn ghost sm edit-only" onclick={() => openAreaModal(area)} disabled={busy}>Edit</button>
                  </div>
                </div>
                {#if area.notes}<p class="small muted box-notes" title={area.notes}>{area.notes}</p>{/if}
                <div class="box-body">
                  {#if areaRacks.length > 0}
                    <div class="rack-chips">
                      {#each areaRacks as rack (rack.id)}
                        <div
                          class="rack-chip"
                          class:editable={!mobile}
                          draggable={!mobile}
                          role="group"
                          ondragstart={(e) => startRackDrag(e, rack)}
                          ondragend={endDrag}
                        >
                          <a href="/racks" title="Open rack">{rack.name}</a>
                          <span class="badge">{rack.u_height}U</span>
                          <span class="small muted">{rackDeviceCount(rack.id)} devices</span>
                        </div>
                      {/each}
                    </div>
                  {/if}
                  {#if areaDevices.length > 0}
                    <div class="device-grid">
                      {#each areaDevices as d (d.id)}
                        <div
                          class="device-tile"
                          class:active={deviceId === d.id}
                          class:editable={!mobile}
                          role="button"
                          tabindex="0"
                          draggable={!mobile}
                          onclick={() => (deviceId = d.id)}
                          onkeydown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              deviceId = d.id;
                            }
                          }}
                          ondragstart={(e) => startDeviceDrag(e, d)}
                          ondragend={endDrag}
                        >
                          <span class="tile-name">{d.name}</span>
                          <span class="small muted">{d.role || d.category}</span>
                          <span class="tile-meta small muted">
                            {portCount(d.id)} {portCount(d.id) === 1 ? 'port' : 'ports'}
                          </span>
                        </div>
                      {/each}
                    </div>
                  {/if}
                  {#if areaDrives.length > 0}
                    <div class="drive-chips">
                      {#each areaDrives as d (d.id)}
                        <div
                          class="drive-chip"
                          class:editable={!mobile}
                          draggable={!mobile}
                          role="group"
                          ondragstart={(e) => startDriveDrag(e, d)}
                          ondragend={endDrag}
                        >
                          <span class="drive-name">{d.label || d.model || d.serial || 'Drive'}</span>
                          {#if d.capacity_gb}<span class="small muted">{formatGb(d.capacity_gb)}</span>{/if}
                          {#if driveState(d).key === 'missing'}<span class="badge warn">missing</span>{/if}
                        </div>
                      {/each}
                    </div>
                  {/if}
                  {#if areaRacks.length === 0 && areaDevices.length === 0 && areaDrives.length === 0}
                    <div class="box-empty small muted">Drop devices, racks, or drives here.</div>
                  {/if}
                </div>
                <div
                  class="resize-handle edit-only"
                  role="presentation"
                  title="Drag to resize"
                  onpointerdown={(e) => startResize(e, area)}
                ></div>
              </section>
            {/each}
          </div>
        </div>
        {#if !mobile}
          <p class="small muted board-hint">
            Drag box headers to move areas, the corner grip to resize, and device, drive, or rack chips between boxes.
          </p>
        {/if}
      {/if}

      <section
        class="card unassigned-tray"
        class:drag-over={dragOverTarget === 'unassigned'}
        aria-label="Unassigned"
        ondragover={(e) => allowDrop(e, 'unassigned')}
        ondragleave={(e) => leaveDrop(e, 'unassigned')}
        ondrop={(e) => dropOn(e, null)}
      >
        <div class="card-head area-head">
          <div class="row title-row">
            <h2>Unassigned</h2>
            <span class="small muted">
              {unassignedRacks.length} {unassignedRacks.length === 1 ? 'rack' : 'racks'} · {unassignedDevices.length}
              {unassignedDevices.length === 1 ? 'device' : 'devices'}{#if unassignedDrives.length > 0}
                · {unassignedDrives.length} {unassignedDrives.length === 1 ? 'drive' : 'drives'}{/if}
            </span>
          </div>
        </div>
        {#if unassignedRacks.length > 0}
          <div class="rack-chips">
            {#each unassignedRacks as rack (rack.id)}
              <div
                class="rack-chip"
                class:editable={!mobile}
                draggable={!mobile}
                role="group"
                ondragstart={(e) => startRackDrag(e, rack)}
                ondragend={endDrag}
              >
                <a href="/racks" title="Open rack">{rack.name}</a>
                <span class="badge">{rack.u_height}U</span>
                <span class="small muted">{rackDeviceCount(rack.id)} devices</span>
              </div>
            {/each}
          </div>
        {/if}
        {#if unassignedDevices.length > 0}
          <div class="device-grid">
            {#each unassignedDevices as d (d.id)}
              <div
                class="device-tile"
                class:active={deviceId === d.id}
                class:editable={!mobile}
                role="button"
                tabindex="0"
                draggable={!mobile}
                onclick={() => (deviceId = d.id)}
                onkeydown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    deviceId = d.id;
                  }
                }}
                ondragstart={(e) => startDeviceDrag(e, d)}
                ondragend={endDrag}
              >
                <span class="tile-name">{d.name}</span>
                <span class="small muted">{d.role || d.category}</span>
                <span class="tile-meta small muted">
                  {portCount(d.id)} {portCount(d.id) === 1 ? 'port' : 'ports'}
                </span>
              </div>
            {/each}
          </div>
        {/if}
        {#if unassignedDrives.length > 0}
          <div class="drive-chips">
            {#each unassignedDrives as d (d.id)}
              <div
                class="drive-chip"
                class:editable={!mobile}
                draggable={!mobile}
                role="group"
                ondragstart={(e) => startDriveDrag(e, d)}
                ondragend={endDrag}
              >
                <span class="drive-name">{d.label || d.model || d.serial || 'Drive'}</span>
                {#if d.capacity_gb}<span class="small muted">{formatGb(d.capacity_gb)}</span>{/if}
              </div>
            {/each}
          </div>
        {/if}
        {#if unassignedRacks.length === 0 && unassignedDevices.length === 0 && unassignedDrives.length === 0}
          <div class="empty">Everything is assigned to an area.</div>
        {/if}
        {#if !mobile && (unassignedRacks.length > 0 || unassignedDevices.length > 0 || unassignedDrives.length > 0)}
          <p class="small muted unassigned-hint">Drag items into an area box, or drop items here to unassign them.</p>
        {/if}
      </section>
    </div>

    <div class="right-col">
      {#if device}
        {#key device.id}
          <DeviceInspector
            {device}
            {ws}
            onnotify={notify}
            ondelete={() => (deviceId = null)}
            onselect={(id) => (deviceId = id)}
          />
        {/key}
      {:else}
        <div class="card hint-card">
          <p class="small muted">Select a device to inspect it. Drag devices, racks, and drives between area boxes to reassign them.</p>
        </div>
      {/if}
    </div>
  </div>
{/if}

{#if modal === 'area'}
  <Modal title={areaForm.id ? 'Edit area' : 'New area'} onclose={closeModal}>
    <form class="stack" onsubmit={submitArea}>
      <label class="field">
        <span>Name</span>
        <input class="input" bind:value={areaForm.name} required maxlength="120" placeholder="e.g. Attic, Second floor" />
      </label>
      <div class="grid-2">
        <label class="field">
          <span>Kind</span>
          <select class="input" bind:value={areaForm.kind}>
            {#each AREA_KINDS as k (k)}<option value={k}>{areaKindLabel(k)}</option>{/each}
          </select>
        </label>
        <label class="field">
          <span>Accent color</span>
          <input class="input" bind:value={areaForm.color} maxlength="20" placeholder="Optional, e.g. #3b82f6" />
        </label>
      </div>
      <label class="field">
        <span>Notes</span>
        <textarea class="input" rows="3" bind:value={areaForm.notes}></textarea>
      </label>
      <div class="modal-foot">
        {#if areaForm.id}
          <button class="btn danger" type="button" onclick={deleteArea} disabled={busy}>Delete</button>
          <span class="spacer"></span>
        {/if}
        <button class="btn" type="button" onclick={closeModal}>Cancel</button>
        <button class="btn primary" type="submit" disabled={busy}>{areaForm.id ? 'Save' : 'Create area'}</button>
      </div>
    </form>
  </Modal>
{/if}

{#if toast}
  <div class="toast" class:error={toast.kind === 'error'} role="status">{toast.text}</div>
{/if}

<style>
  .site-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 8px;
    flex-wrap: wrap;
  }

  .site-chips {
    display: flex;
    gap: 4px;
    padding-bottom: 2px;
  }

  .site-chip {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 5px 10px;
    border-radius: 8px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--fg-2);
    font-weight: 550;
    white-space: nowrap;
  }

  .site-chip:hover {
    background: var(--surface-3);
  }

  .site-chip.active {
    background: var(--surface);
    border-color: var(--border);
    color: var(--fg);
    box-shadow: var(--shadow);
  }

  .chip-kind {
    font-size: 11px;
    color: var(--muted);
    font-weight: 500;
  }

  .site-notes {
    margin: -2px 0 12px;
  }

  .areas-layout {
    display: grid;
    grid-template-columns: minmax(0, 760px) minmax(300px, 360px);
    gap: 14px;
    align-items: start;
  }

  .areas-main,
  .right-col {
    min-width: 0;
  }

  .board-scroll {
    overflow: auto;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface-2);
    max-height: 72vh;
  }

  .board-canvas {
    position: relative;
    min-width: 100%;
    min-height: 100%;
  }

  .board-canvas.pointer-active {
    user-select: none;
  }

  .area-box {
    position: absolute;
    display: flex;
    flex-direction: column;
    border: 1px solid var(--border-strong);
    border-radius: 12px;
    background: var(--surface);
    box-shadow: var(--shadow);
    overflow: hidden;
    transition: border-color 120ms ease, box-shadow 120ms ease, background-color 120ms ease;
  }

  .area-box.drag-over,
  .unassigned-tray.drag-over {
    border-color: var(--accent);
    background: var(--accent-soft);
    box-shadow: 0 0 0 2px var(--accent-soft), var(--shadow);
  }

  .box-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
    padding: 10px 12px;
    border-bottom: 1px solid var(--border);
    cursor: grab;
    background: var(--surface);
    touch-action: none;
  }

  .box-head:active {
    cursor: grabbing;
  }

  .box-title {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    flex-wrap: wrap;
    min-width: 0;
  }

  .box-count {
    white-space: nowrap;
  }

  .box-notes {
    margin: 0;
    padding: 6px 12px 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .box-body {
    padding: 10px 12px 12px;
    overflow: auto;
    min-height: 0;
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .box-empty {
    padding: 14px 6px;
    text-align: center;
  }

  .resize-handle {
    position: absolute;
    right: 0;
    bottom: 0;
    width: 18px;
    height: 18px;
    cursor: nwse-resize;
    touch-action: none;
    background: linear-gradient(135deg, transparent 0 50%, var(--border-strong) 50% 58%, transparent 58% 70%, var(--border-strong) 70% 78%, transparent 78%);
  }

  .rack-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .drive-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .drive-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 8px;
    border: 1px solid var(--border);
    border-radius: 7px;
    background: var(--surface-2);
    font-size: 12px;
    color: var(--fg-2);
  }

  .drive-chip.editable {
    cursor: grab;
  }

  .drive-name {
    font-weight: 600;
    color: var(--fg);
  }

  .rack-chip {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 6px 9px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--surface-2);
    color: var(--fg);
    font-size: 13px;
  }

  .rack-chip.editable {
    cursor: grab;
  }

  .rack-chip a {
    color: var(--fg);
    font-weight: 600;
  }

  .device-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
    gap: 8px;
  }

  .device-tile {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    padding: 9px 10px;
    border: 1px solid var(--border);
    border-radius: 9px;
    background: var(--surface);
    text-align: left;
    color: var(--fg);
    cursor: pointer;
  }

  .device-tile.editable {
    cursor: grab;
  }

  .device-tile:hover {
    background: var(--surface-2);
    border-color: var(--border-strong);
  }

  .device-tile.active {
    background: var(--accent-soft);
    border-color: var(--accent);
  }

  .tile-name {
    font-weight: 600;
    font-size: 13px;
    overflow-wrap: anywhere;
  }

  .tile-meta {
    margin-top: 2px;
  }

  .board-hint {
    margin-top: -2px;
  }

  .unassigned-tray {
    padding-bottom: 4px;
    transition: border-color 120ms ease, background-color 120ms ease;
  }

  .unassigned-tray .area-head {
    padding-bottom: 10px;
  }

  .unassigned-hint {
    padding: 0 14px 10px;
  }

  .area-head {
    padding-bottom: 10px;
    gap: 8px;
    flex-wrap: wrap;
  }

  .title-row {
    flex-wrap: wrap;
  }

  .hint-card {
    padding: 16px;
  }

  .empty-card {
    padding: 36px 24px;
    text-align: center;
    display: flex;
    flex-direction: column;
    gap: 6px;
    align-items: center;
    max-width: 560px;
    margin: 24px auto;
  }

  @media (max-width: 1180px) {
    .areas-layout {
      grid-template-columns: minmax(0, 1fr);
    }
    .right-col {
      grid-column: 1 / -1;
      min-width: 0;
    }
    .areas-main {
      min-width: 0;
    }
  }

  @media (max-width: 767px) {
    .board-scroll {
      overflow: visible;
      border: 0;
      background: transparent;
      max-height: none;
    }
    .board-canvas {
      position: static;
      width: auto !important;
      height: auto !important;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .area-box {
      position: static !important;
      width: auto !important;
      height: auto !important;
      min-height: 0;
    }
    .box-head {
      cursor: default;
    }
    .box-body {
      overflow: visible;
    }
    .resize-handle {
      display: none !important;
    }
    .device-grid {
      grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
    }
    .unassigned-tray {
      padding: 0;
    }
  }
</style>
