<script>
  import { goto } from '$app/navigation';
  import { command } from '$lib/api';

  let token = $state('');
  let email = $state('');
  let password = $state('');
  let confirm = $state('');
  let error = $state('');
  let busy = $state(false);

  async function submit(e) {
    e.preventDefault();
    error = '';
    if (password !== confirm) {
      error = 'Passwords do not match';
      return;
    }
    busy = true;
    try {
      await command('setup.complete', { token, email, password }, { refresh: false });
      await goto('/racks');
    } catch (err) {
      error = err.message || 'Setup failed';
    } finally {
      busy = false;
    }
  }
</script>

<div class="auth-wrap">
  <form class="auth-card stack" onsubmit={submit}>
    <div class="auth-brand"><span class="brand-mark">RT</span> RakTrak</div>
    <div>
      <h1>Set up RakTrak</h1>
      <p class="sub">
        Create the administrator account. The one-time setup token is printed in the server logs on startup
        (or set <code>ADMIN_EMAIL</code> and <code>ADMIN_PASSWORD</code> to bootstrap automatically).
      </p>
    </div>
    {#if error}<div class="notice error">{error}</div>{/if}
    <label class="field">
      <span>Setup token</span>
      <input class="input mono" bind:value={token} required autocomplete="off" spellcheck="false" />
    </label>
    <label class="field">
      <span>Admin email</span>
      <input class="input" type="email" bind:value={email} required autocomplete="email" />
    </label>
    <label class="field">
      <span>Password</span>
      <input class="input" type="password" bind:value={password} required minlength="8" autocomplete="new-password" />
    </label>
    <label class="field">
      <span>Confirm password</span>
      <input class="input" type="password" bind:value={confirm} required minlength="8" autocomplete="new-password" />
    </label>
    <button class="btn primary" type="submit" disabled={busy}>{busy ? 'Creating admin…' : 'Create admin account'}</button>
  </form>
</div>
