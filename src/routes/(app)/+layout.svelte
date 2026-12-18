<script>
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { command } from '$lib/api';

  let { data, children } = $props();

  const nav = [
    { href: '/', label: 'Dashboard' },
    { href: '/racks', label: 'Racks' },
    { href: '/areas', label: 'Areas' },
    { href: '/connections', label: 'Connections' },
    { href: '/storage', label: 'Storage' },
    { href: '/templates', label: 'Templates' },
    { href: '/shares', label: 'Shares' },
    { href: '/settings', label: 'Settings' }
  ];

  let signingOut = $state(false);

  async function signOut() {
    signingOut = true;
    try {
      await command('auth.logout', {}, { refresh: false });
    } finally {
      signingOut = false;
      await goto('/login');
    }
  }
</script>

<div class="app-shell">
  <aside class="sidebar">
    <a class="brand" href="/">
      <span class="brand-mark">RT</span>
      RakTrak
    </a>
    <nav class="nav" aria-label="Main">
      {#each nav as item (item.href)}
        <a class="nav-link" class:active={page.url.pathname === item.href || page.url.pathname.startsWith(item.href + '/')} href={item.href}>
          {item.label}
        </a>
      {/each}
    </nav>
    <div class="sidebar-foot">
      <span class="sidebar-user" title={data.user.email}>{data.user.email}</span>
      <button class="btn ghost sm" onclick={signOut} disabled={signingOut}>Sign out</button>
    </div>
  </aside>
  <main class="main">
    {@render children()}
  </main>
</div>
