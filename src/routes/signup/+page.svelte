<script>
  import { goto } from '$app/navigation';
  import { command } from '$lib/api';

  let { data } = $props();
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
      await command('auth.signup', { email, password }, { refresh: false });
      await goto('/racks');
    } catch (err) {
      error = err.message || 'Sign up failed';
    } finally {
      busy = false;
    }
  }
</script>

<div class="auth-wrap">
  <form class="auth-card stack" onsubmit={submit}>
    <div class="auth-brand"><span class="brand-mark">RT</span> RakTrak</div>
    <div>
      <h1>Create account</h1>
      <p class="sub">Your inventory is private to your account.</p>
    </div>
    {#if error}<div class="notice error">{error}</div>{/if}
    {#if !data.allowSignup}
      <div class="notice">Signups are currently disabled by the administrator.</div>
      <a class="btn" href="/login">Back to sign in</a>
    {:else}
      <label class="field">
        <span>Email</span>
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
      <button class="btn primary" type="submit" disabled={busy}>{busy ? 'Creating…' : 'Create account'}</button>
      <div class="auth-links">
        <a href="/login">Already have an account?</a>
      </div>
    {/if}
  </form>
</div>
