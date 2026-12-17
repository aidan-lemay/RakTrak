<script>
  import { goto } from '$app/navigation';
  import { command } from '$lib/api';

  let { data } = $props();
  let email = $state('');
  let password = $state('');
  let error = $state('');
  let busy = $state(false);

  async function submit(e) {
    e.preventDefault();
    error = '';
    busy = true;
    try {
      await command('auth.login', { email, password }, { refresh: false });
      await goto('/racks');
    } catch (err) {
      error = err.message || 'Sign in failed';
    } finally {
      busy = false;
    }
  }
</script>

<div class="auth-wrap">
  <form class="auth-card stack" onsubmit={submit}>
    <div class="auth-brand"><span class="brand-mark">RT</span> RakTrak</div>
    <div>
      <h1>Sign in</h1>
      <p class="sub">Visualize your racks, wiring, and drives.</p>
    </div>
    {#if error}<div class="notice error">{error}</div>{/if}
    <label class="field">
      <span>Email</span>
      <input class="input" type="email" bind:value={email} required autocomplete="email" />
    </label>
    <label class="field">
      <span>Password</span>
      <input class="input" type="password" bind:value={password} required autocomplete="current-password" />
    </label>
    <button class="btn primary" type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
    <div class="auth-links">
      <span></span>
      {#if data.allowSignup}
        <a href="/signup">Create an account</a>
      {/if}
    </div>
  </form>
</div>
