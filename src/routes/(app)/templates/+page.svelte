<script>
  import { command } from '$lib/api';
  import Modal from '$lib/components/Modal.svelte';
  import { formatDate } from '$lib/format';
  import { downloadJson, safeFilename } from '$lib/download';

  let { data } = $props();
  const ws = $derived(data.workspace);

  let kindFilter = $state('all');
  let query = $state('');
  let useTpl = $state(null);
  let editTpl = $state(null);
  let editForm = $state({ name: '', description: '' });
  let targetForm = $state({ site_id: 0, device_id: 0, name: '' });
  let error = $state('');
  let busy = $state(false);
  let toast = $state(null);
  let tplImportInput = $state();
  let importBusy = $state(false);

  let toastTimer;
  function notify(text, kind = 'success') {
    toast = { text, kind };
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toast = null), 4500);
  }

  const kindLabels = { device: 'Device', rack: 'Rack', bay_section: 'Bay section', pool: 'Pool' };

  function summarize(t) {
    const p = t.payload || {};
    if (t.kind === 'device') {
      const ifaces = Array.isArray(p.interfaces) ? p.interfaces.length : 0;
      const bays = Array.isArray(p.bay_sections)
        ? p.bay_sections.reduce((sum, s) => sum + (Array.isArray(s.bays) ? s.bays.length : 0), 0)
        : 0;
      return `${p.u_height ?? 1}U · ${ifaces} interface${ifaces === 1 ? '' : 's'} · ${bays} bay${bays === 1 ? '' : 's'}`;
    }
    if (t.kind === 'rack') {
      const devices = Array.isArray(p.devices) ? p.devices.length : 0;
      const conns = Array.isArray(p.connections) ? p.connections.length : 0;
      return `${p.u_height ?? 0}U · ${devices} device${devices === 1 ? '' : 's'} · ${conns} connection${conns === 1 ? '' : 's'}`;
    }
    if (t.kind === 'bay_section') {
      const bays = Array.isArray(p.bays) ? p.bays.length : 0;
      return `${p.columns ?? 0} columns · ${bays} bay${bays === 1 ? '' : 's'} · ${p.form_factor || ''}`;
    }
    return `Pool · ${p.kind || 'other'}`;
  }

  let filtered = $derived.by(() => {
    const q = query.trim().toLowerCase();
    return ws.templates.filter((t) => {
      if (kindFilter !== 'all' && t.kind !== kindFilter) return false;
      if (!q) return true;
      return `${t.name} ${t.description} ${t.kind}`.toLowerCase().includes(q);
    });
  });

  let siteById = $derived(new Map(ws.sites.map((s) => [s.id, s])));
  let devicesSorted = $derived(
    [...ws.devices].sort((a, b) => {
      const sa = siteById.get(a.site_id)?.name || '';
      const sb = siteById.get(b.site_id)?.name || '';
      return sa.localeCompare(sb) || a.name.localeCompare(b.name);
    })
  );

  function isMobileViewport() {
    return typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches;
  }

  function openUse(tpl) {
    if (isMobileViewport()) return;
    error = '';
    targetForm = {
      site_id: ws.sites[0]?.id ?? 0,
      device_id: ws.devices[0]?.id ?? 0,
      name: tpl.name
    };
    useTpl = tpl;
  }

  function openEdit(tpl) {
    if (isMobileViewport()) return;
    editForm = { name: tpl.name, description: tpl.description };
    editTpl = tpl;
  }

  async function submitUse(e) {
    e.preventDefault();
    error = '';
    busy = true;
    try {
      const payload = { id: useTpl.id, name: targetForm.name };
      if (useTpl.kind === 'device' || useTpl.kind === 'rack') {
        payload.site_id = Number(targetForm.site_id);
      } else if (useTpl.kind === 'bay_section') {
        payload.device_id = Number(targetForm.device_id);
      } else {
        payload.owner_device_id = Number(targetForm.device_id);
      }
      await command('template.instantiate', payload);
      const messages = {
        device: 'Device created.',
        rack: 'Rack created.',
        bay_section: 'Bay section added to device.',
        pool: 'Pool created.'
      };
      notify(messages[useTpl.kind] || 'Created');
      useTpl = null;
    } catch (err) {
      error = err.message || 'Could not use template';
    } finally {
      busy = false;
    }
  }

  async function submitEdit(e) {
    e.preventDefault();
    error = '';
    busy = true;
    try {
      await command('template.update', { id: editTpl.id, ...editForm });
      notify('Template updated');
      editTpl = null;
    } catch (err) {
      error = err.message || 'Could not update template';
    } finally {
      busy = false;
    }
  }

  async function exportTemplate(tpl) {
    busy = true;
    try {
      const res = await command('template.export', { id: tpl.id });
      downloadJson(`${safeFilename(tpl.name)}-template.json`, res);
      notify('Template exported');
    } catch (err) {
      notify(err.message || 'Could not export template', 'error');
    } finally {
      busy = false;
    }
  }

  function triggerTemplateImport() {
    tplImportInput?.click();
  }

  async function importTemplateFile(e) {
    const input = e.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    importBusy = true;
    try {
      const parsed = JSON.parse(await file.text());
      await command('template.import', { data: parsed });
      notify('Template imported');
    } catch (err) {
      notify(err.message || 'Could not import template', 'error');
    } finally {
      importBusy = false;
      input.value = '';
    }
  }

  async function remove(tpl) {
    if (!confirm(`Delete template "${tpl.name}"? Existing devices and racks are unaffected.`)) return;
    busy = true;
    try {
      await command('template.delete', { id: tpl.id });
      notify('Template deleted');
    } catch (err) {
      notify(err.message || 'Delete failed', 'error');
    } finally {
      busy = false;
    }
  }
</script>

 <div class="page-head">
   <div>
     <h1>Templates</h1>
     <p class="sub">Reusable snapshots of devices, racks, bay sections, and pools. Use “Save as template” on any item.</p>
   </div>
   <div class="row edit-only">
     <button class="btn" onclick={triggerTemplateImport} disabled={busy || importBusy}>
       {importBusy ? 'Importing…' : 'Import template'}
     </button>
     <input
       bind:this={tplImportInput}
       class="sr-input"
       type="file"
       accept=".json,application/json"
       onchange={importTemplateFile}
       tabindex="-1"
       aria-hidden="true"
     />
   </div>
 </div>

<div class="row toolbar">
  <div class="segmented">
    {#each [['all', 'All'], ['device', 'Devices'], ['rack', 'Racks'], ['bay_section', 'Bay sections'], ['pool', 'Pools']] as [key, label] (key)}
      <button class:active={kindFilter === key} onclick={() => (kindFilter = key)}>{label}</button>
    {/each}
  </div>
  <input class="input sm search" placeholder="Search templates…" bind:value={query} />
  <span class="small muted">{filtered.length} template{filtered.length === 1 ? '' : 's'}</span>
</div>

{#if ws.templates.length === 0}
  <div class="card empty-card">
    <h2>No templates yet</h2>
    <p class="muted">
      Open a device, rack, bay section, or pool and choose “Save as template”. Templates are snapshots: editing a template
      never changes existing gear, and instances never write back.
    </p>
  </div>
{:else if filtered.length === 0}
  <div class="card empty">No templates match.</div>
{:else}
  <div class="tpl-grid">
    {#each filtered as t (t.id)}
      <div class="card tpl-card">
        <div class="row between">
          <div class="stack-sm" style="min-width:0;">
            <span class="tpl-name">{t.name}</span>
            <div class="row tight">
              <span class="badge accent">{kindLabels[t.kind] || t.kind}</span>
              <span class="small muted">{summarize(t)}</span>
            </div>
          </div>
        </div>
        {#if t.description}<p class="small tpl-desc">{t.description}</p>{/if}
        <p class="small muted">Saved {formatDate(t.created_at)}</p>
         <div class="row edit-only">
           <button class="btn primary sm" onclick={() => openUse(t)} disabled={busy}>Use</button>
           <button class="btn ghost sm" onclick={() => openEdit(t)} disabled={busy}>Edit</button>
           <button class="btn ghost sm" onclick={() => exportTemplate(t)} disabled={busy}>Export</button>
           <span class="spacer"></span>
           <button class="btn ghost sm danger" onclick={() => remove(t)} disabled={busy}>Delete</button>
         </div>
      </div>
    {/each}
  </div>
{/if}

{#if useTpl}
  <Modal title={`Use ${kindLabels[useTpl.kind]?.toLowerCase()} template`} onclose={() => (useTpl = null)}>
    <form class="stack" onsubmit={submitUse}>
      {#if error}<div class="notice error">{error}</div>{/if}
      <div class="notice">
        Template: <strong>{useTpl.name}</strong>
      </div>
      {#if useTpl.kind === 'device' || useTpl.kind === 'rack'}
        <label class="field">
          <span>Site</span>
          <select class="input" bind:value={targetForm.site_id} required>
            {#each ws.sites as s (s.id)}<option value={s.id}>{s.name}</option>{/each}
          </select>
        </label>
        <label class="field">
          <span>{useTpl.kind === 'rack' ? 'Rack name' : 'Device name'}</span>
          <input class="input" bind:value={targetForm.name} required maxlength="120" />
        </label>
        {#if useTpl.kind === 'device'}
          <p class="small muted">Creates an unplaced device with its ports and bay sections. Drives, addresses, and placement are not copied.</p>
        {:else}
          <p class="small muted">Creates the rack, mounted devices, ports/bays, and internal connections. Drives, pools, addresses, and external links are not copied.</p>
        {/if}
      {:else}
        <label class="field">
          <span>{useTpl.kind === 'bay_section' ? 'Add to device' : 'Owner device'}</span>
          <select class="input" bind:value={targetForm.device_id} required>
            <option value={0}>Select device…</option>
            {#each devicesSorted as d (d.id)}
              <option value={d.id}>{d.name} · {siteById.get(d.site_id)?.name || 'Site'}</option>
            {/each}
          </select>
        </label>
        {#if useTpl.kind === 'pool'}
          <label class="field">
            <span>Pool name</span>
            <input class="input" bind:value={targetForm.name} required maxlength="120" />
          </label>
          <p class="small muted">Creates an empty pool with no drives and unknown health.</p>
        {/if}
      {/if}
      <div class="modal-foot">
        <button class="btn" type="button" onclick={() => (useTpl = null)}>Cancel</button>
        <button class="btn primary" type="submit" disabled={busy}>Use template</button>
      </div>
    </form>
  </Modal>
{/if}

{#if editTpl}
  <Modal title="Edit template" onclose={() => (editTpl = null)}>
    <form class="stack" onsubmit={submitEdit}>
      {#if error}<div class="notice error">{error}</div>{/if}
      <label class="field">
        <span>Name</span>
        <input class="input" bind:value={editForm.name} required maxlength="120" />
      </label>
      <label class="field">
        <span>Description</span>
        <textarea class="input" rows="3" bind:value={editForm.description} maxlength="1000"></textarea>
      </label>
      <div class="modal-foot">
        <button class="btn" type="button" onclick={() => (editTpl = null)}>Cancel</button>
        <button class="btn primary" type="submit" disabled={busy}>Save</button>
      </div>
    </form>
  </Modal>
{/if}

{#if toast}
  <div class="toast" class:error={toast.kind === 'error'} role="status">{toast.text}</div>
{/if}

 <style>
  .sr-input {
    display: none;
  }
  .toolbar {
    margin-bottom: 14px;
  }

  .search {
    width: 230px;
    max-width: 100%;
  }

  .tpl-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
    gap: 12px;
  }

  .tpl-card {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
  }

  .tpl-name {
    font-weight: 650;
    font-size: 14px;
    overflow-wrap: anywhere;
  }

  .tpl-desc {
    margin: 0;
    overflow-wrap: anywhere;
  }

  .empty-card {
    padding: 36px 24px;
    text-align: center;
    display: flex;
    flex-direction: column;
    gap: 6px;
    align-items: center;
    max-width: 560px;
    margin: 40px auto;
  }
</style>
