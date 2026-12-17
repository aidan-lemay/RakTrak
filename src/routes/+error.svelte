<script>
  import { page } from '$app/state';
</script>

<svelte:head>
  <title>{page.status} · RakTrak</title>
  <meta name="robots" content="noindex, nofollow" />
</svelte:head>

<div class="auth-wrap">
  <div class="auth-card stack">
    <div class="auth-brand"><span class="brand-mark">RT</span> RakTrak</div>
    <div>
      <h1>{page.status}</h1>
      <p class="sub">{page.error?.message || 'Something went wrong.'}</p>
    </div>
    <a class="btn primary" href="/">Go to RakTrak</a>
  </div>
</div>
