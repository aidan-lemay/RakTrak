<script>
  import { command } from '$lib/api';

  let { data } = $props();
  const user = $derived(data.user);
  const ws = $derived(data.workspace);

  let pw = $state({ current: '', next: '', confirm: '' });
  let pwBusy = $state(false);
  let pwError = $state('');
  let importBusy = $state(false);
  let sampleBusy = $state(false);
  let toast = $state(null);

  let toastTimer;
  function notify(text, kind = 'success') {
    toast = { text, kind };
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toast = null), 5000);
  }

  async function changePassword(e) {
    e.preventDefault();
    pwError = '';
    if (pw.next !== pw.confirm) {
      pwError = 'New passwords do not match';
      return;
    }
    pwBusy = true;
    try {
      await command('auth.changePassword', { current: pw.current, next: pw.next });
      pw = { current: '', next: '', confirm: '' };
      notify('Password changed. Other sessions were signed out.');
    } catch (err) {
      pwError = err.message || 'Could not change password';
    } finally {
      pwBusy = false;
    }
  }

  async function toggleSignup(e) {
    const allow = e.currentTarget.checked;
    try {
      await command('settings.allowSignup', { allow });
      notify(allow ? 'Signups enabled' : 'Signups disabled');
    } catch (err) {
      e.currentTarget.checked = ws.allow_signup;
      notify(err.message || 'Could not update signup setting', 'error');
    }
  }

  async function loadSample() {
    if (!confirm('Add the sample homelab (two sites, a 12U rack, devices, drives, and a WireGuard link)?')) return;
    sampleBusy = true;
    try {
      await command('sample.load', {});
      notify('Sample homelab added — open Racks');
    } catch (err) {
      notify(err.message || 'Could not load sample data', 'error');
    } finally {
      sampleBusy = false;
    }
  }

  async function onImportFile(e) {
    const input = e.currentTarget;
    const file = input.files && input.files[0];
    if (!file) return;
    importBusy = true;
    try {
      const text = await file.text();
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error('That file is not valid JSON');
      }
      if (!confirm('Replace ALL current sites, racks, devices, storage, templates, and share links with this backup?')) {
        input.value = '';
        return;
      }
      const res = await command('backup.import', { data: parsed });
      const s = res?.summary || {};
      notify(
        `Backup restored: ${s.sites ?? 0} sites, ${s.racks ?? 0} racks, ${s.devices ?? 0} devices, ${s.drives ?? 0} drives, ${s.templates ?? 0} templates.`
      );
      input.value = '';
    } catch (err) {
      notify(err.message || 'Import failed', 'error');
      input.value = '';
    } finally {
      importBusy = false;
    }
  }
</script>

<div class="page-head">
  <div>
    <h1>Settings</h1>
    <p class="sub">Account, instance, and backup controls.</p>
  </div>
</div>

<div class="settings-grid">
  <section class="card stack">
    <div>
      <span class="section-title">Account</span>
      <p class="small muted" style="margin-top:4px;">Signed in as <strong>{user.email}</strong>{#if user.is_admin} · administrator{/if}</p>
    </div>
    <form class="stack" onsubmit={changePassword}>
      {#if pwError}<div class="notice error">{pwError}</div>{/if}
      <label class="field">
        <span>Current password</span>
        <input class="input" type="password" bind:value={pw.current} required autocomplete="current-password" />
      </label>
      <div class="grid-2">
        <label class="field">
          <span>New password</span>
          <input class="input" type="password" bind:value={pw.next} required minlength="8" autocomplete="new-password" />
        </label>
        <label class="field">
          <span>Confirm new password</span>
          <input class="input" type="password" bind:value={pw.confirm} required minlength="8" autocomplete="new-password" />
        </label>
      </div>
      <div class="row">
        <button class="btn primary" type="submit" disabled={pwBusy}>{pwBusy ? 'Changing…' : 'Change password'}</button>
      </div>
    </form>
    <hr class="hr" />
    <p class="small muted">
      Forgot your password? Run <code>npm run reset-password -- you@example.com newpassword</code> on the server (inside
      the container: <code>node scripts/reset-password.mjs you@example.com newpassword</code>). Requires access to the
      data volume.
    </p>
  </section>

  {#if user.is_admin}
    <section class="card stack">
      <div>
        <span class="section-title">Instance</span>
      </div>
      <div class="stack-sm">
        <label class="check">
          <input type="checkbox" checked={ws.allow_signup} onchange={toggleSignup} />
          Allow new email/password signups
        </label>
        <p class="small muted">
          Each account owns a private inventory. Signups are blocked regardless until the first administrator is created
          via the setup token in the logs or <code>ADMIN_EMAIL</code>/<code>ADMIN_PASSWORD</code>.
        </p>
      </div>
      <hr class="hr" />
      <p class="small muted">
        Public share links are revocable, can expire, and can hide notes, interface addresses, and drive serials. Manage
        them on the Shares page.
      </p>
    </section>
  {/if}

  <section class="card stack">
    <div>
      <span class="section-title">Backup</span>
      <p class="small muted" style="margin-top:4px;">Export or restore inventory as JSON. Share links are not included in backups.</p>
    </div>
    <div class="row">
      <a class="btn" href="/api/export" download data-sveltekit-reload>Download JSON backup</a>
    </div>
    <hr class="hr" />
    <label class="field">
      <span>Restore from backup (replaces this account's inventory)</span>
      <input class="input" type="file" accept="application/json,.json" onchange={onImportFile} disabled={importBusy} />
    </label>
    <p class="small muted">
      The SQLite database lives in <code>/data/raktrak.db</code>; copy that volume for a complete snapshot including
      accounts and shares.
    </p>
  </section>

  <section class="card stack">
    <div>
      <span class="section-title">Sample data</span>
      <p class="small muted" style="margin-top:4px;">Try the views with a demo 12U rack, storage pool, cabling, and off-site VPS.</p>
    </div>
    <div class="row">
      <button class="btn" onclick={loadSample} disabled={sampleBusy}>{sampleBusy ? 'Adding…' : 'Load sample homelab'}</button>
    </div>
    <p class="small muted">Adds a “Sample Homelab” site; delete the site to remove it.</p>
  </section>
</div>

{#if toast}
  <div class="toast" class:error={toast.kind === 'error'} role="status">{toast.text}</div>
{/if}

<style>
  .settings-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 14px;
    align-items: start;
  }

  @media (max-width: 900px) {
    .settings-grid {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
