<script>
  import { command } from '$lib/api';
  import Modal from '$lib/components/Modal.svelte';
  import ConnectionForm from '$lib/components/ConnectionForm.svelte';
  import { siteKindLabel } from '$lib/format';
  import { LINK_KINDS } from '$lib/types';

  let { data } = $props();
  const ws = $derived(data.workspace);

  let query = $state('');
  let kindFilter = $state('all');
  let siteFilter = $state('all');
  let modal = $state(null);
  let editing = $state(null);
  let toast = $state(null);
  let busy = $state(false);

  let toastTimer;
  function notify(text, kind = 'success') {
    toast = { text, kind };
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toast = null), 4500);
  }

  let ifaceById = $derived(new Map(ws.interfaces.map((i) => [i.id, i])));
  let deviceById = $derived(new Map(ws.devices.map((d) => [d.id, d])));
  let siteById = $derived(new Map(ws.sites.map((s) => [s.id, s])));

  function endpoint(ifaceId) {
    const iface = ifaceById.get(ifaceId);
    if (!iface) return { device: null, iface: null, site: null, text: 'Unknown' };
    const device = deviceById.get(iface.device_id) || null;
    const site = device ? siteById.get(device.site_id) || null : null;
    const rack = device?.rack_id != null ? ws.racks.find((r) => r.id === device.rack_id) : null;
    const area = device?.area_id != null ? ws.areas.find((a) => a.id === device.area_id) : null;
    const where = device?.rack_id != null ? rack?.name || '' : area?.name || '';
    return {
      device,
      iface,
      site,
      label: `${device?.name || 'Device'}${where ? ` (${where})` : ''}`,
      text: `${device?.name || 'Device'}${where ? ` (${where})` : ''} · ${iface.label}${iface.pair_id != null ? ` (${iface.face})` : ''}`
    };
  }

  function otherEndpoint(c) {
    const a = endpoint(c.a_interface_id);
    const b = c.b_interface_id ? endpoint(c.b_interface_id) : null;
    return { a, b };
  }

  function isCrossSite(c) {
    const { a, b } = otherEndpoint(c);
    return !!(a.site && b?.site && a.site.id !== b.site.id);
  }

  let filtered = $derived.by(() => {
    const q = query.trim().toLowerCase();
    return ws.connections.filter((c) => {
      if (kindFilter !== 'all' && c.link_kind !== kindFilter) return false;
      const { a, b } = otherEndpoint(c);
      if (siteFilter !== 'all') {
        const sid = Number(siteFilter);
        if (a.site?.id !== sid && b?.site?.id !== sid) return false;
      }
      if (!q) return true;
      const haystack = [
        a.text,
        b ? b.text : c.external_label,
        c.link_kind,
        c.protocol,
        c.cable_type,
        c.label,
        c.notes,
        a.site?.name || '',
        b?.site?.name || ''
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  });

  function openAdd() {
    editing = null;
    modal = 'connection';
  }

  function openEdit(c) {
    editing = c;
    modal = 'connection';
  }

  async function remove(c) {
    if (!confirm('Remove this connection?')) return;
    busy = true;
    try {
      await command('connection.delete', { id: c.id });
      notify('Connection removed');
    } catch (err) {
      notify(err.message || 'Delete failed', 'error');
    } finally {
      busy = false;
    }
  }
</script>

<div class="page-head">
  <div>
    <h1>Connections</h1>
    <p class="sub">Cables and virtual links between ports, interfaces, and external endpoints.</p>
  </div>
  <div class="row edit-only">
    <button class="btn primary" onclick={openAdd} disabled={busy || ws.interfaces.length === 0}>Add connection</button>
  </div>
</div>

{#if ws.interfaces.length === 0}
  <div class="card empty-card">
    <h2>No interfaces yet</h2>
    <p class="muted">Add physical ports or virtual interfaces on a device first (Racks → select device → Interfaces), then wire them up here.</p>
  </div>
{:else}
  <div class="card flush">
    <div class="card-head filter-bar">
      <div class="row">
        <input class="input sm search" placeholder="Search device, port, label…" bind:value={query} />
        <select class="input sm auto" bind:value={kindFilter} aria-label="Link type">
          <option value="all">All link types</option>
          {#each LINK_KINDS as k (k)}<option value={k}>{k}</option>{/each}
        </select>
        <select class="input sm auto" bind:value={siteFilter} aria-label="Site">
          <option value="all">All sites</option>
          {#each ws.sites as s (s.id)}<option value={s.id}>{s.name}</option>{/each}
        </select>
      </div>
      <span class="small muted">{filtered.length} of {ws.connections.length}</span>
    </div>
    {#if filtered.length === 0}
      <div class="empty">{ws.connections.length === 0 ? 'No connections yet.' : 'No connections match those filters.'}</div>
    {:else}
      <div class="table-wrap">
        <table class="table">
          <thead>
            <tr>
              <th>From</th>
              <th>Link</th>
              <th>To</th>
              <th>Details</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {#each filtered as c (c.id)}
              {@const { a, b } = otherEndpoint(c)}
              {@const cross = isCrossSite(c)}
              <tr>
                <td>
                  <div class="ep">
                    <span class="ep-dev">{a.label || 'Device'}</span>
                    <span class="mono muted">{a.iface?.label || '—'}{#if a.iface?.pair_id != null} ({a.iface.face}){/if}</span>
                    {#if a.site}<span class="badge">{a.site.name}</span>{/if}
                  </div>
                </td>
                <td>
                  <div class="stack-sm">
                    <span class="badge" class:accent={c.link_kind === 'virtual'} class:ok={c.link_kind === 'cable'}>
                      {c.link_kind === 'virtual' ? 'virtual' : 'cable'}
                    </span>
                    {#if c.link_kind === 'virtual'}
                      <span class="small">{c.protocol || 'virtual link'}</span>
                    {:else if c.cable_type || c.color || c.length_m}
                      <span class="small muted">
                        {c.cable_type || 'cable'}{c.length_m != null ? ` · ${c.length_m}m` : ''}{c.color ? ' ·' : ''}
                      </span>
                      {#if c.color}<span class="swatch" style="background:{c.color}" title={c.color}></span>{/if}
                    {/if}
                    {#if cross}<span class="badge warn">cross-site</span>{/if}
                  </div>
                </td>
                <td>
                  {#if b}
                    <div class="ep">
                      <span class="ep-dev">{b.label || 'Device'}</span>
                      <span class="mono muted">{b.iface?.label || '—'}{#if b?.iface?.pair_id != null} ({b.iface.face}){/if}</span>
                      {#if b.site}<span class="badge">{b.site.name}</span>{/if}
                    </div>
                  {:else}
                    <div class="ep">
                      <span class="ep-dev">{c.external_label || 'External'}</span>
                      <span class="badge">external</span>
                    </div>
                  {/if}
                </td>
                <td>
                  {#if c.label}<div class="ep-dev">{c.label}</div>{/if}
                  {#if c.notes}<div class="small muted">{c.notes}</div>{/if}
                  {#if !c.label && !c.notes}<span class="muted">—</span>{/if}
                </td>
                <td class="actions">
                  <span class="row tight edit-only" style="justify-content:flex-end;">
                    <button class="btn ghost sm" onclick={() => openEdit(c)} disabled={busy}>Edit</button>
                    <button class="btn ghost sm danger" onclick={() => remove(c)} disabled={busy}>Delete</button>
                  </span>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </div>
  <p class="small muted hint">
    Physical ports accept one connection per port; pass-through ports have separate front and rear interfaces that can each take one
    cable. Virtual interfaces (WireGuard, Tailscale, bridges, veth) can have many.
  </p>
{/if}

{#if modal === 'connection'}
  <Modal title={editing ? 'Edit connection' : 'Add connection'} onclose={() => (modal = null)}>
    {#key editing?.id ?? 'new'}
      <ConnectionForm {ws} connection={editing} onnotify={notify} onclose={() => (modal = null)} />
    {/key}
  </Modal>
{/if}

{#if toast}
  <div class="toast" class:error={toast.kind === 'error'} role="status">{toast.text}</div>
{/if}

<style>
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

  .filter-bar {
    padding: 10px 12px;
    flex-wrap: wrap;
  }

  .search {
    width: 220px;
    max-width: 100%;
  }

  .auto {
    width: auto;
  }

  .ep {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }

  .ep-dev {
    font-weight: 550;
  }

  .swatch {
    display: inline-block;
    width: 14px;
    height: 14px;
    border-radius: 4px;
    border: 1px solid var(--border-strong);
    vertical-align: middle;
  }

  .hint {
    margin-top: 12px;
  }
</style>
