<script>
  import { untrack } from 'svelte';
  import { page } from '$app/state';
  import { command } from '$lib/api';
  import Modal from '$lib/components/Modal.svelte';
  import RackViewer from '$lib/components/RackViewer.svelte';
  import DeviceInspector from '$lib/components/DeviceInspector.svelte';
  import { siteKindLabel } from '$lib/format';
  import { DEVICE_CATEGORIES, DEVICE_STATUSES, MOUNT_FACES, SITE_KINDS } from '$lib/types';

  let { data } = $props();
  const ws = $derived(data.workspace);

  const initial = untrack(() => {
    const requestedSite = Number(page.url.searchParams.get('site'));
    const requestedRack = Number(page.url.searchParams.get('rack'));
    const requestedDevice = Number(page.url.searchParams.get('device'));
    const device = data.workspace.devices.find((d) => d.id === requestedDevice) ?? null;
    const siteId =
      data.workspace.sites.find((s) => s.id === (device?.site_id ?? requestedSite))?.id ??
      data.workspace.sites[0]?.id ??
      null;
    const rackId =
      data.workspace.racks.find((r) => r.id === requestedRack && r.site_id === siteId)?.id ??
      (device?.site_id === siteId ? device.rack_id : null) ??
      null;
    return { siteId, rackId, deviceId: device?.site_id === siteId ? device.id : null };
  });

  let siteId = $state(initial.siteId);
  let rackId = $state(initial.rackId);
  let deviceId = $state(initial.deviceId);
  let face = $state('front');
  let dragging = $state(null);
  let trayOver = $state(false);
  let importFileInput = $state();
  let importBusy = $state(false);
  let toast = $state(null);
  let modal = $state(null);
  let busy = $state(false);
  let mobile = $state(false);

  let siteForm = $state({ id: null, name: '', kind: 'home', notes: '' });
  let rackForm = $state({ id: null, name: '', u_height: 12, area_id: '', notes: '' });
  let spacerForm = $state({ name: 'Blank', u_height: 1, mount_face: 'front', notes: '' });
  let deviceForm = $state({
    name: '',
    role: '',
    category: 'server',
    area_id: '',
    make: '',
    model: '',
    u_height: 1,
    mount_face: 'both',
    status: 'installed',
    notes: ''
  });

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

  let sites = $derived(ws.sites);
  let site = $derived(sites.find((s) => s.id === siteId) ?? sites[0] ?? null);
  let siteAreas = $derived(site ? ws.areas.filter((a) => a.site_id === site.id) : []);
  let racks = $derived(site ? ws.racks.filter((r) => r.site_id === site.id) : []);
  let rack = $derived(racks.find((r) => r.id === rackId) ?? racks[0] ?? null);
  let rackArea = $derived(rack?.area_id != null ? ws.areas.find((a) => a.id === rack.area_id) || null : null);
  let unplaced = $derived(site ? ws.devices.filter((d) => d.site_id === site.id && d.rack_id == null) : []);
  let unrackedGroups = $derived.by(() => {
    const areaById = new Map(siteAreas.map((a) => [a.id, a]));
    const groups = new Map();
    for (const d of unplaced) {
      const area = d.area_id != null ? areaById.get(d.area_id) : null;
      const key = area ? `area:${area.id}` : '';
      if (!groups.has(key)) {
        groups.set(key, {
          key,
          label: area?.name || 'Unassigned',
          order: area ? area.sort_order : Number.MAX_SAFE_INTEGER,
          id: area?.id ?? Number.MAX_SAFE_INTEGER,
          devices: []
        });
      }
      groups.get(key).devices.push(d);
    }
    return [...groups.values()].sort((a, b) => a.order - b.order || a.id - b.id || a.label.localeCompare(b.label));
  });
  let device = $derived(ws.devices.find((d) => d.id === deviceId) ?? null);

  function selectSite(id) {
    siteId = id;
    rackId = null;
    deviceId = null;
    dragging = null;
  }

  function selectRack(id) {
    rackId = id;
    deviceId = null;
    dragging = null;
  }

  function openSiteModal(s = null) {
    siteForm = s
      ? { id: s.id, name: s.name, kind: s.kind, notes: s.notes }
      : { id: null, name: '', kind: 'home', notes: '' };
    modal = 'site';
  }

  function openRackModal(r = null) {
    if (!site) return;
    rackForm = r
      ? { id: r.id, name: r.name, u_height: r.u_height, area_id: r.area_id != null ? String(r.area_id) : '', notes: r.notes }
      : { id: null, name: '', u_height: 12, area_id: '', notes: '' };
    modal = 'rack';
  }

  function openSpacerModal() {
    if (!rack) return;
    spacerForm = { name: 'Blank', u_height: 1, mount_face: face, notes: '' };
    modal = 'spacer';
  }

  function openDeviceModal() {
    if (!site) return;
    deviceForm = {
      name: '',
      role: '',
      category: 'server',
      area_id: '',
      make: '',
      model: '',
      u_height: 1,
      mount_face: 'both',
      status: 'installed',
      notes: ''
    };
    modal = 'device';
  }

  function closeModal() {
    modal = null;
  }

  async function submitSite(e) {
    e.preventDefault();
    busy = true;
    try {
      if (siteForm.id) {
        await command('site.update', { ...siteForm });
        notify('Site updated');
      } else {
        const res = await command('site.create', { ...siteForm });
        siteId = res.id;
        rackId = null;
        deviceId = null;
        notify('Site created');
      }
      modal = null;
    } catch (err) {
      notify(err.message || 'Could not save site', 'error');
    } finally {
      busy = false;
    }
  }

  async function submitRack(e) {
    e.preventDefault();
    busy = true;
    try {
      const rackPayload = {
        ...rackForm,
        u_height: Number(rackForm.u_height),
        area_id: rackForm.area_id === '' ? null : Number(rackForm.area_id)
      };
      if (rackForm.id) {
        await command('rack.update', rackPayload);
        notify('Rack updated');
      } else {
        const res = await command('rack.create', {
          site_id: site.id,
          ...rackPayload
        });
        rackId = res.id;
        deviceId = null;
        notify('Rack created');
      }
      modal = null;
    } catch (err) {
      notify(err.message || 'Could not save rack', 'error');
    } finally {
      busy = false;
    }
  }

  async function submitDevice(e) {
    e.preventDefault();
    busy = true;
    try {
      const res = await command('device.create', {
        site_id: site.id,
        ...deviceForm,
        area_id: deviceForm.area_id === '' ? null : Number(deviceForm.area_id),
        u_height: Number(deviceForm.u_height)
      });
      deviceId = res.id;
      notify('Device added');
      modal = null;
    } catch (err) {
      notify(err.message || 'Could not add device', 'error');
    } finally {
      busy = false;
    }
  }

  function triggerImportDevice() {
    importFileInput?.click();
  }

  async function importNewDevice(e) {
    const input = e.currentTarget;
    const file = input.files?.[0];
    if (!file || !site) return;
    importBusy = true;
    try {
      const parsed = JSON.parse(await file.text());
      const res = await command('config.import', { data: parsed, site_id: site.id });
      deviceId = res.device_id;
      notify(
        `Imported device (${res.interfaces_created} interfaces, ${res.drives_created} drives, ${res.pools_created} pools)`
      );
    } catch (err) {
      notify(err.message || 'Could not import device config', 'error');
    } finally {
      importBusy = false;
      input.value = '';
    }
  }

  async function submitSpacer(e) {
    e.preventDefault();
    if (!rack) return;
    busy = true;
    try {
      const res = await command('spacer.create', {
        rack_id: rack.id,
        ...spacerForm,
        u_height: Number(spacerForm.u_height)
      });
      deviceId = res.id;
      notify(`Blank added at U${res.u_start}`);
      modal = null;
    } catch (err) {
      notify(err.message || 'Could not add blank faceplate', 'error');
    } finally {
      busy = false;
    }
  }

  async function deleteSite() {
    if (!site) return;
    if (!confirm(`Delete site "${site.name}" and everything in it? Drives are kept as unassigned inventory.`)) return;
    busy = true;
    try {
      await command('site.delete', { id: site.id });
      siteId = null;
      rackId = null;
      deviceId = null;
      notify('Site deleted');
    } catch (err) {
      notify(err.message || 'Delete failed', 'error');
    } finally {
      busy = false;
    }
  }

  async function deleteRack() {
    if (!rack) return;
    if (!confirm(`Delete rack "${rack.name}"? Devices on it become unracked.`)) return;
    busy = true;
    try {
      await command('rack.delete', { id: rack.id });
      rackId = null;
      deviceId = null;
      notify('Rack deleted');
    } catch (err) {
      notify(err.message || 'Delete failed', 'error');
    } finally {
      busy = false;
    }
  }

  async function saveRackTemplate() {
    if (!rack) return;
    busy = true;
    try {
      await command('template.create', { kind: 'rack', source_id: rack.id });
      notify('Saved as rack template');
    } catch (err) {
      notify(err.message || 'Could not save template', 'error');
    } finally {
      busy = false;
    }
  }

  async function placeDevice(devId, uStart) {
    if (!rack) return;
    dragging = null;
    try {
      const res = await command('device.placeCascade', { id: devId, rack_id: rack.id, u_start: uStart });
      const d = ws.devices.find((x) => x.id === devId);
      const shifted = Array.isArray(res?.moved) ? res.moved.length : 0;
      notify(
        `${d?.name || 'Device'} placed at U${uStart}${shifted ? ` · ${shifted} device${shifted === 1 ? '' : 's'} shifted` : ''}`
      );
    } catch (err) {
      notify(err.message || 'Could not place device', 'error');
    }
  }

  async function unplaceDevice(devId) {
    dragging = null;
    trayOver = false;
    try {
      const d = ws.devices.find((x) => x.id === devId);
      await command('device.unplace', { id: devId });
      notify(`${d?.name || 'Device'} moved to unracked`);
    } catch (err) {
      notify(err.message || 'Could not unplace device', 'error');
    }
  }

  function handleTrayDragOver(e) {
    if (mobile || !dragging || dragging.device.rack_id == null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    trayOver = true;
  }

  function handleTrayDragLeave(e) {
    if (!e.currentTarget.contains(e.relatedTarget)) trayOver = false;
  }

  async function handleTrayDrop(e) {
    e.preventDefault();
    trayOver = false;
    const current = dragging;
    dragging = null;
    if (!current || current.device.rack_id == null) return;
    await unplaceDevice(current.device.id);
  }

  function startTrayDrag(e, d) {
    if (mobile) {
      e.preventDefault();
      return;
    }
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('application/x-raktrak-device', JSON.stringify({ deviceId: d.id, grabU: 0 }));
    e.dataTransfer.setData('text/plain', d.name);
    dragging = { device: d, grabU: 0 };
    deviceId = d.id;
  }
</script>

<div class="page-head">
  <div>
    <h1>Racks</h1>
    <p class="sub">Plan where gear lives, front and rear.</p>
  </div>
  <div class="row edit-only">
    <button class="btn" onclick={() => openSiteModal()} disabled={busy}>Add site</button>
    {#if site}
      <button class="btn primary" onclick={() => openRackModal()} disabled={busy}>Add rack</button>
    {/if}
  </div>
</div>

{#if !site}
  <div class="card empty-card">
    <h2>Start with a site</h2>
    <p class="muted">
      A site is a physical place: home, a remote rack, a cloud region, or a colo. Racks and unplaced devices live inside a site.
    </p>
    <div class="row edit-only" style="justify-content:center; margin-top:14px;">
      <button class="btn primary" onclick={() => openSiteModal()} disabled={busy}>Create your first site</button>
    </div>
  </div>
{:else}
  <div class="site-bar">
    <div class="site-chips scroll-x" role="tablist" aria-label="Sites">
      {#each sites as s (s.id)}
        <button class="site-chip" class:active={site.id === s.id} role="tab" aria-selected={site.id === s.id} onclick={() => selectSite(s.id)}>
          <span>{s.name}</span>
          <span class="chip-kind">{siteKindLabel(s.kind)}</span>
        </button>
      {/each}
    </div>
    <div class="row tight edit-only">
      <button class="btn ghost sm" onclick={() => openSiteModal(site)}>Edit site</button>
      <button class="btn ghost sm danger" onclick={deleteSite}>Delete</button>
    </div>
  </div>
  {#if site.notes}<p class="small muted site-notes">{site.notes}</p>{/if}

  <div class="racks-layout">
    <div class="left-col stack">
      <div class="card flush">
        <div class="card-head">
          <span class="section-title">Racks</span>
          <button class="btn ghost sm edit-only" onclick={() => openRackModal()} disabled={busy}>Add</button>
        </div>
        <div class="list">
          {#each racks as r (r.id)}
            <button class="list-item" class:active={rack?.id === r.id} onclick={() => selectRack(r.id)}>
              <span class="item-name">{r.name}</span>
              <span class="badge">{r.u_height}U</span>
            </button>
          {:else}
            <div class="empty">No racks yet.</div>
          {/each}
        </div>
      </div>

      <div
        class="card flush tray-card"
        class:tray-over={trayOver}
        role="region"
        aria-label="Unplaced devices"
        ondragover={handleTrayDragOver}
        ondragleave={handleTrayDragLeave}
        ondrop={handleTrayDrop}
      >
         <div class="card-head">
           <span class="section-title">Unracked</span>
           <span class="row tight edit-only">
             <button class="btn ghost sm" onclick={triggerImportDevice} disabled={busy || importBusy}>
               {importBusy ? 'Importing…' : 'Import'}
             </button>
             <button class="btn ghost sm" onclick={openDeviceModal} disabled={busy}>Add</button>
           </span>
           <input
             bind:this={importFileInput}
             class="sr-input"
             type="file"
             accept=".json,application/json"
             onchange={importNewDevice}
             tabindex="-1"
             aria-hidden="true"
           />
         </div>
        <div class="tray">
          {#if unplaced.length === 0}
            <div class="empty">
              {#if trayOver}
                Drop to unrack
              {:else}
                {ws.devices.some((d) => d.site_id === site.id) ? 'All devices are racked.' : 'No devices yet.'}
              {/if}
            </div>
          {:else if trayOver}
            <div class="empty">Drop to unrack</div>
          {:else}
            {#each unrackedGroups as group (group.key)}
              {#if unrackedGroups.length > 1 || group.key !== ''}
                <div class="tray-group-head">{group.label}</div>
              {/if}
              {#each group.devices as d (d.id)}
                <div
                  class="tray-item"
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
                  ondragstart={(e) => startTrayDrag(e, d)}
                  ondragend={() => (dragging = null)}
                >
                  <span class="item-name">{d.name}</span>
                  <span class="small muted">{d.role || d.category}</span>
                </div>
              {/each}
            {/each}
          {/if}
        </div>
        {#if unplaced.length > 0 && !mobile}
          <div class="tray-hint small muted">
            {#if trayOver}Drop to unrack{:else}Drag onto the rack, or click to inspect.{/if}
          </div>
        {/if}
      </div>
    </div>

    <div class="center-col">
      {#if rack}
        <div class="card rack-card">
          <div class="card-head rack-head">
            <div class="row">
              <h2>{rack.name}</h2>
              <span class="badge">{rack.u_height}U</span>
              {#if rackArea}<span class="badge">{rackArea.name}</span>{/if}
            </div>
            <div class="row">
              <div class="segmented" role="group" aria-label="Rack face">
                <button class:active={face === 'front'} onclick={() => (face = 'front')}>Front</button>
                <button class:active={face === 'rear'} onclick={() => (face = 'rear')}>Rear</button>
              </div>
               <button class="btn ghost sm edit-only" onclick={openSpacerModal} disabled={busy}>Add blank</button>
               <button class="btn ghost sm edit-only" onclick={() => openRackModal(rack)} disabled={busy}>Edit</button>
               <button class="btn ghost sm edit-only" onclick={saveRackTemplate} disabled={busy}>Save as template</button>
               <button class="btn ghost sm danger edit-only" onclick={deleteRack} disabled={busy}>Delete</button>
            </div>
          </div>
          {#if rack.notes}<p class="small muted rack-notes">{rack.notes}</p>{/if}
          <div class="rack-wrap">
            <RackViewer
              {rack}
              devices={ws.devices}
              interfaces={ws.interfaces}
              baySections={ws.bay_sections}
              bays={ws.bays}
              drives={ws.drives}
              connections={ws.connections}
              {face}
              selectedId={deviceId}
              editable={!mobile}
              {dragging}
              onselect={(id) => (deviceId = id)}
              onplace={placeDevice}
              ondragstate={(s) => (dragging = s)}
            />
          </div>
          {#if !mobile}
            <p class="small muted rack-hint">
              Drag devices from the tray or within the rack. Drop snaps to a whole U; front/rear conflicts are checked.
            </p>
          {/if}
        </div>
      {:else}
        <div class="card empty-card">
          <h2>No racks at {site.name}</h2>
          <p class="muted">Add a rack to start placing equipment.</p>
          <div class="row edit-only" style="justify-content:center; margin-top:14px;">
            <button class="btn primary" onclick={() => openRackModal()} disabled={busy}>Add rack</button>
          </div>
        </div>
      {/if}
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
          <p class="small muted">Select a device in the rack or unracked list to inspect it.</p>
        </div>
      {/if}
    </div>
  </div>
{/if}

{#if modal === 'site'}
  <Modal title={siteForm.id ? 'Edit site' : 'New site'} onclose={closeModal}>
    <form class="stack" onsubmit={submitSite}>
      <label class="field">
        <span>Name</span>
        <input class="input" bind:value={siteForm.name} required maxlength="120" />
      </label>
      <label class="field">
        <span>Kind</span>
        <select class="input" bind:value={siteForm.kind}>
          {#each SITE_KINDS as k (k)}<option value={k}>{siteKindLabel(k)}</option>{/each}
        </select>
      </label>
      <label class="field">
        <span>Notes</span>
        <textarea class="input" rows="3" bind:value={siteForm.notes}></textarea>
      </label>
      <div class="modal-foot">
        <button class="btn" type="button" onclick={closeModal}>Cancel</button>
        <button class="btn primary" type="submit" disabled={busy}>{siteForm.id ? 'Save' : 'Create site'}</button>
      </div>
    </form>
  </Modal>
{/if}

{#if modal === 'rack'}
  <Modal title={rackForm.id ? 'Edit rack' : 'New rack'} onclose={closeModal}>
    <form class="stack" onsubmit={submitRack}>
      <label class="field">
        <span>Name</span>
        <input class="input" bind:value={rackForm.name} required maxlength="120" />
      </label>
      <label class="field">
        <span>Height (U)</span>
        <input class="input" type="number" min="1" max="60" bind:value={rackForm.u_height} required />
      </label>
      <label class="field">
        <span>Area</span>
        <select class="input" bind:value={rackForm.area_id}>
          <option value="">Unassigned</option>
          {#each siteAreas as a (a.id)}
            <option value={String(a.id)}>{a.name}</option>
          {/each}
        </select>
      </label>
      <label class="field">
        <span>Notes</span>
        <textarea class="input" rows="3" bind:value={rackForm.notes}></textarea>
      </label>
      <div class="modal-foot">
        <button class="btn" type="button" onclick={closeModal}>Cancel</button>
        <button class="btn primary" type="submit" disabled={busy}>{rackForm.id ? 'Save' : 'Create rack'}</button>
      </div>
    </form>
  </Modal>
{/if}

 {#if modal === 'spacer'}
   <Modal title="Add blank faceplate" onclose={closeModal}>
     <form class="stack" onsubmit={submitSpacer}>
       <label class="field">
         <span>Label</span>
         <input class="input" bind:value={spacerForm.name} required maxlength="120" />
       </label>
       <div class="grid-2">
         <label class="field">
           <span>Height (U)</span>
           <input class="input" type="number" min="1" max={rack?.u_height ?? 60} bind:value={spacerForm.u_height} required />
         </label>
         <label class="field">
           <span>Mount face</span>
           <select class="input" bind:value={spacerForm.mount_face}>
             {#each MOUNT_FACES as f (f)}<option value={f}>{f}</option>{/each}
           </select>
         </label>
       </div>
       <label class="field">
         <span>Notes</span>
         <textarea class="input" rows="2" bind:value={spacerForm.notes}></textarea>
       </label>
       <p class="small muted">Placed at the lowest free U range in {rack?.name || 'the rack'}. Move or resize it like any device.</p>
       <div class="modal-foot">
         <button class="btn" type="button" onclick={closeModal}>Cancel</button>
         <button class="btn primary" type="submit" disabled={busy}>Add blank</button>
       </div>
     </form>
   </Modal>
 {/if}

 {#if modal === 'device'}
  <Modal title="Add device" onclose={closeModal}>
    <form class="stack" onsubmit={submitDevice}>
      <div class="grid-2">
        <label class="field">
          <span>Name</span>
          <input class="input" bind:value={deviceForm.name} required maxlength="120" />
        </label>
        <label class="field">
          <span>Role</span>
          <input class="input" bind:value={deviceForm.role} placeholder="e.g. NAS" />
        </label>
      </div>
      <div class="grid-2">
        <label class="field">
          <span>Category</span>
          <select class="input" bind:value={deviceForm.category}>
            {#each DEVICE_CATEGORIES as c (c)}<option value={c}>{c}</option>{/each}
          </select>
        </label>
        <label class="field">
          <span>Status</span>
          <select class="input" bind:value={deviceForm.status}>
            {#each DEVICE_STATUSES as s (s)}<option value={s}>{s}</option>{/each}
          </select>
        </label>
      </div>
      <div class="grid-2">
        <label class="field">
          <span>Make</span>
          <input class="input" bind:value={deviceForm.make} />
        </label>
        <label class="field">
          <span>Model</span>
          <input class="input" bind:value={deviceForm.model} />
        </label>
      </div>
      <label class="field">
        <span>Area</span>
        <select class="input" bind:value={deviceForm.area_id}>
          <option value="">Unassigned</option>
          {#each siteAreas as a (a.id)}
            <option value={String(a.id)}>{a.name}</option>
          {/each}
        </select>
        <span class="small muted">Where this unracked device lives. Create areas on the Areas page.</span>
      </label>
      <label class="field">
        <span>Notes</span>
        <textarea class="input" rows="2" bind:value={deviceForm.notes}></textarea>
      </label>
      <p class="small muted">
        Added as unracked in {site?.name}. Cable it as-is, or drag it into the rack afterwards.
      </p>
      <div class="modal-foot">
        <button class="btn" type="button" onclick={closeModal}>Cancel</button>
        <button class="btn primary" type="submit" disabled={busy}>Add device</button>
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
    padding: 6px 11px;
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

  .racks-layout {
    display: grid;
    grid-template-columns: 220px minmax(0, 1fr) 360px;
    gap: 14px;
    align-items: start;
  }

  .left-col,
  .center-col,
  .right-col {
    min-width: 0;
  }

  .list,
  .tray {
    display: flex;
    flex-direction: column;
  }

  .sr-input {
    display: none;
  }

  .tray-card {
    transition: border-color 120ms ease, background-color 120ms ease;
  }

  .tray-card.tray-over {
    border-color: var(--accent);
    background: var(--accent-soft);
  }

  .list-item,
  .tray-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 12px;
    border: 0;
    border-bottom: 1px solid var(--border);
    background: transparent;
    text-align: left;
    width: 100%;
    color: var(--fg);
  }

  .tray-item {
    align-items: flex-start;
    flex-direction: column;
    gap: 1px;
  }

  .tray-group-head {
    padding: 8px 12px 4px;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--muted);
    border-bottom: 1px solid var(--border);
  }

  .tray-group-head:not(:first-child) {
    border-top: 1px solid var(--border);
  }

  .list-item:last-child,
  .tray-item:last-child {
    border-bottom: 0;
  }

  .list-item:hover,
  .tray-item:hover {
    background: var(--surface-2);
  }

  .list-item.active,
  .tray-item.active {
    background: var(--accent-soft);
  }

  .tray-item.editable {
    cursor: grab;
  }

  .item-name {
    font-weight: 550;
    font-size: 13px;
    overflow-wrap: anywhere;
  }

  .tray-hint {
    padding: 8px 12px 10px;
    border-top: 1px solid var(--border);
  }

  .rack-card {
    padding: 14px;
  }

  .rack-head {
    margin-bottom: 10px;
    flex-wrap: wrap;
  }

  .rack-notes {
    margin: -4px 0 10px;
  }

  .rack-wrap {
    padding: 2px 0;
    overflow-x: auto;
  }

  .rack-hint {
    margin-top: 10px;
    text-align: center;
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
    max-width: 520px;
    margin: 40px auto;
  }

  @media (max-width: 1250px) {
    .racks-layout {
      grid-template-columns: 200px minmax(0, 1fr);
    }
    .right-col {
      grid-column: 1 / -1;
    }
  }

  @media (max-width: 767px) {
    .racks-layout {
      grid-template-columns: minmax(0, 1fr);
    }
    .right-col {
      grid-column: auto;
    }
    .rack-card {
      padding: 10px 4px;
    }
    .rack-head {
      padding: 0 8px;
    }
    .rack-notes,
    .rack-hint {
      padding: 0 8px;
    }
  }
</style>
