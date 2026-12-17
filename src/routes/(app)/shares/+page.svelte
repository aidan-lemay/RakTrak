<script>
  import { command } from '$lib/api';
  import { formatDate, shareResourceLabel } from '$lib/format';
  import { SITE_KINDS } from '$lib/types';

  let { data } = $props();
  const ws = $derived(data.workspace);

  let shareForm = $state({
    resource_type: 'site',
    resource_id: 0,
    label: '',
    show_notes: false,
    show_serials: false,
    expires_at: ''
  });
  let toast = $state(null);
  let busy = $state(false);
  let lastUrl = $state('');

  let toastTimer;
  function notify(text, kind = 'success') {
    toast = { text, kind };
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toast = null), 5000);
  }

  let siteById = $derived(new Map(ws.sites.map((s) => [s.id, s])));
  let rackById = $derived(new Map(ws.racks.map((r) => [r.id, r])));
  let deviceById = $derived(new Map(ws.devices.map((d) => [d.id, d])));
  let templateById = $derived(new Map(ws.templates.map((t) => [t.id, t])));

  function optionsFor(type) {
    if (type === 'site') return ws.sites.map((s) => ({ id: s.id, label: s.name }));
    if (type === 'rack')
      return ws.racks.map((r) => ({ id: r.id, label: `${r.name} · ${siteById.get(r.site_id)?.name || 'Site'}` }));
    if (type === 'device')
      return ws.devices.map((d) => ({
        id: d.id,
        label: `${d.name} · ${siteById.get(d.site_id)?.name || 'Site'}${d.rack_id == null ? ' (unplaced)' : ''}`
      }));
    return ws.templates.map((t) => ({ id: t.id, label: `${t.name} (${t.kind})` }));
  }

  let resourceOptions = $derived(optionsFor(shareForm.resource_type));

  function onTypeChange(e) {
    shareForm.resource_type = e.currentTarget.value;
    shareForm.resource_id = 0;
  }

  function resourceName(share) {
    if (share.resource_type === 'site') return siteById.get(share.resource_id)?.name || 'Deleted site';
    if (share.resource_type === 'rack') {
      const rack = rackById.get(share.resource_id);
      return rack ? `${rack.name} · ${siteById.get(rack.site_id)?.name || 'Site'}` : 'Deleted rack';
    }
    if (share.resource_type === 'device') {
      const device = deviceById.get(share.resource_id);
      return device ? `${device.name} · ${siteById.get(device.site_id)?.name || 'Site'}` : 'Deleted device';
    }
    const tpl = templateById.get(share.resource_id);
    return tpl ? `${tpl.name} (${tpl.kind})` : 'Deleted template';
  }

  function shareUrl(share) {
    return `${data.origin}/s/${share.token}`;
  }

  function statusOf(share) {
    if (share.revoked_at) return { key: 'revoked', label: 'Revoked' };
    if (share.expires_at && share.expires_at <= new Date().toISOString()) return { key: 'expired', label: 'Expired' };
    return { key: 'active', label: 'Active' };
  }

  async function createShare(e) {
    e.preventDefault();
    if (!shareForm.resource_id) {
      notify('Pick an item to share', 'error');
      return;
    }
    busy = true;
    try {
      const res = await command('share.create', {
        resource_type: shareForm.resource_type,
        resource_id: Number(shareForm.resource_id),
        label: shareForm.label,
        show_notes: shareForm.show_notes,
        show_serials: shareForm.show_serials,
        expires_at: shareForm.expires_at || null
      });
      lastUrl = `${data.origin}/s/${res.token}`;
      notify('Public link created');
      shareForm = { ...shareForm, resource_id: 0, label: '', show_notes: false, show_serials: false, expires_at: '' };
    } catch (err) {
      notify(err.message || 'Could not create share', 'error');
    } finally {
      busy = false;
    }
  }

  async function copyLink(url) {
    try {
      await navigator.clipboard.writeText(url);
      notify('Link copied');
    } catch {
      notify('Could not copy — select and copy the link manually', 'error');
    }
  }

  async function toggleFlag(share, field, value) {
    try {
      await command('share.update', { id: share.id, [field]: value });
      notify(field === 'show_notes' ? (value ? 'Notes are now public' : 'Notes hidden') : value ? 'Serials are now public' : 'Serials hidden');
    } catch (err) {
      notify(err.message || 'Could not update share', 'error');
    }
  }

  async function regenerate(share) {
    if (!confirm('Regenerate this link? The old URL stops working.')) return;
    busy = true;
    try {
      await command('share.regenerate', { id: share.id });
      notify('Link regenerated');
    } catch (err) {
      notify(err.message || 'Could not regenerate link', 'error');
    } finally {
      busy = false;
    }
  }

  async function toggleRevoke(share) {
    busy = true;
    try {
      const revoked = !share.revoked_at;
      await command('share.revoke', { id: share.id, revoked });
      notify(revoked ? 'Share revoked' : 'Share restored');
    } catch (err) {
      notify(err.message || 'Could not update share', 'error');
    } finally {
      busy = false;
    }
  }

  async function remove(share) {
    if (!confirm('Delete this share link? Anyone with the URL loses access.')) return;
    busy = true;
    try {
      await command('share.delete', { id: share.id });
      notify('Share deleted');
    } catch (err) {
      notify(err.message || 'Could not delete share', 'error');
    } finally {
      busy = false;
    }
  }
</script>

<div class="page-head">
  <div>
    <h1>Shares</h1>
    <p class="sub">Read-only public links to a site, rack, device, or template. No sign-in needed; revoke or rotate anytime.</p>
  </div>
</div>

{#if lastUrl}
  <div class="notice success" style="margin-bottom:14px;">
    <span>New link: <a href={lastUrl} target="_blank" rel="noopener">{lastUrl}</a></span>
    <span class="row tight edit-only">
      <button class="btn sm" onclick={() => copyLink(lastUrl)}>Copy</button>
      <button class="btn ghost sm" onclick={() => (lastUrl = '')} aria-label="Dismiss">✕</button>
    </span>
  </div>
{/if}

<div class="card edit-only" style="margin-bottom:16px;">
  <div class="card-head">
    <span class="section-title">Create public link</span>
  </div>
  <form class="stack" onsubmit={createShare}>
    <div class="grid-2">
      <label class="field">
        <span>What to share</span>
        <select class="input" value={shareForm.resource_type} onchange={onTypeChange}>
          {#each ['site', 'rack', 'device', 'template'] as type (type)}
            <option value={type}>{shareResourceLabel(type)}</option>
          {/each}
        </select>
      </label>
      <label class="field">
        <span>Item</span>
        <select class="input" bind:value={shareForm.resource_id} required>
          <option value={0}>{resourceOptions.length ? 'Select item…' : 'Nothing of this kind yet'}</option>
          {#each resourceOptions as opt (opt.id)}<option value={opt.id}>{opt.label}</option>{/each}
        </select>
      </label>
    </div>
    <div class="grid-2">
      <label class="field">
        <span>Internal note (not shown)</span>
        <input class="input" bind:value={shareForm.label} placeholder="e.g. for forum post" maxlength="120" />
      </label>
      <label class="field">
        <span>Optional expiry date</span>
        <input class="input" type="date" bind:value={shareForm.expires_at} />
      </label>
    </div>
    <div class="row">
      <label class="check">
        <input type="checkbox" bind:checked={shareForm.show_notes} />
        Include notes and addresses
      </label>
      <label class="check">
        <input type="checkbox" bind:checked={shareForm.show_serials} />
        Include drive serials
      </label>
    </div>
    <p class="small muted">
      Hidden by default: notes, interface addresses, drive serials. Links leaving the shared scope are shown only as
      “External”, never with the peer's name.
    </p>
    <div class="row">
      <button class="btn primary" type="submit" disabled={busy}>Create link</button>
    </div>
  </form>
</div>

{#if ws.shares.length === 0}
  <div class="card empty">No public links yet.</div>
{:else}
  <div class="card flush">
    <div class="table-wrap">
      <table class="table">
        <thead>
          <tr>
            <th>Shared item</th>
            <th>Public URL</th>
            <th>Exposure</th>
            <th>Expires</th>
            <th>Status</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {#each ws.shares as share (share.id)}
            {@const st = statusOf(share)}
            <tr>
              <td>
                <div class="stack-sm">
                  <span class="strong">{resourceName(share)}</span>
                  <div class="row tight">
                    <span class="badge accent">{shareResourceLabel(share.resource_type)}</span>
                    {#if share.label}<span class="small muted">{share.label}</span>{/if}
                  </div>
                </div>
              </td>
              <td>
                <a class="url" href={shareUrl(share)} target="_blank" rel="noopener">{shareUrl(share)}</a>
              </td>
              <td>
                <div class="stack-sm edit-only">
                  <label class="check small">
                    <input
                      type="checkbox"
                      checked={!!share.show_notes}
                      onchange={(e) => toggleFlag(share, 'show_notes', e.currentTarget.checked)}
                      disabled={busy}
                    />
                    Include notes
                  </label>
                  <label class="check small">
                    <input
                      type="checkbox"
                      checked={!!share.show_serials}
                      onchange={(e) => toggleFlag(share, 'show_serials', e.currentTarget.checked)}
                      disabled={busy}
                    />
                    Include serials
                  </label>
                </div>
                <span class="small muted mobile-summary">
                  {share.show_notes ? 'notes included' : 'notes hidden'} · {share.show_serials ? 'serials included' : 'serials hidden'}
                </span>
              </td>
              <td class="small nowrap">{share.expires_at ? formatDate(share.expires_at) : 'Never'}</td>
              <td>
                <span class="badge" class:ok={st.key === 'active'} class:err={st.key === 'revoked'} class:warn={st.key === 'expired'}>{st.label}</span>
              </td>
              <td class="actions">
                <div class="row tight edit-only" style="justify-content:flex-end;">
                  <button class="btn ghost sm" onclick={() => copyLink(shareUrl(share))}>Copy</button>
                  <button class="btn ghost sm" onclick={() => regenerate(share)} disabled={busy}>Rotate</button>
                  <button class="btn ghost sm" onclick={() => toggleRevoke(share)} disabled={busy}>{share.revoked_at ? 'Restore' : 'Revoke'}</button>
                  <button class="btn ghost sm danger" onclick={() => remove(share)} disabled={busy}>Delete</button>
                </div>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  </div>
{/if}

{#if toast}
  <div class="toast" class:error={toast.kind === 'error'} role="status">{toast.text}</div>
{/if}

<style>
  .strong {
    font-weight: 600;
  }

  .url {
    font-family: var(--mono);
    font-size: 11px;
    overflow-wrap: anywhere;
    word-break: break-all;
  }

  .check {
    gap: 4px;
  }

  .mobile-summary {
    display: none;
  }

  @media (max-width: 767px) {
    .mobile-summary {
      display: inline;
    }
  }
</style>
