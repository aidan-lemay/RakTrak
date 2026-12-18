<script>
  import { driveState, formatDate, formatGb, siteKindLabel } from '$lib/format';
  import { calculatePoolCapacity } from '$lib/storage';

  let { data } = $props();
  const ws = $derived(data.workspace);

  let siteFilter = $state('all');
  let query = $state('');
  let categoryFilter = $state('all');

  let siteById = $derived(new Map(ws.sites.map((s) => [s.id, s])));
  let rackById = $derived(new Map(ws.racks.map((r) => [r.id, r])));
  let areaById = $derived(new Map(ws.areas.map((a) => [a.id, a])));
  let deviceById = $derived(new Map(ws.devices.map((d) => [d.id, d])));
  let interfaceById = $derived(new Map(ws.interfaces.map((i) => [i.id, i])));
  let poolById = $derived(new Map(ws.pools.map((p) => [p.id, p])));
  let sectionById = $derived(new Map(ws.bay_sections.map((s) => [s.id, s])));
  let bayById = $derived(new Map(ws.bays.map((b) => [b.id, b])));

  let scopedSites = $derived(
    siteFilter === 'all' ? ws.sites : ws.sites.filter((s) => s.id === Number(siteFilter))
  );
  let scopedSiteIds = $derived(new Set(scopedSites.map((s) => s.id)));
  let scopedDevices = $derived(ws.devices.filter((d) => scopedSiteIds.has(d.site_id)));
  let scopedDeviceIds = $derived(new Set(scopedDevices.map((d) => d.id)));
  let scopedInterfaceIds = $derived(
    new Set(ws.interfaces.filter((i) => scopedDeviceIds.has(i.device_id)).map((i) => i.id))
  );
  let scopedPools = $derived(
    ws.pools.filter((p) => {
      const owner = deviceById.get(p.owner_device_id);
      return owner != null && scopedSiteIds.has(owner.site_id);
    })
  );
  let scopedPoolIds = $derived(new Set(scopedPools.map((p) => p.id)));

  let interfacesByDevice = $derived.by(() => {
    const map = new Map();
    for (const iface of ws.interfaces) {
      if (!map.has(iface.device_id)) map.set(iface.device_id, []);
      map.get(iface.device_id).push(iface);
    }
    return map;
  });
  let sectionsByDevice = $derived.by(() => {
    const map = new Map();
    for (const section of ws.bay_sections) {
      if (!map.has(section.device_id)) map.set(section.device_id, []);
      map.get(section.device_id).push(section);
    }
    return map;
  });
  let baysBySection = $derived.by(() => {
    const map = new Map();
    for (const bay of ws.bays) {
      if (!map.has(bay.section_id)) map.set(bay.section_id, []);
      map.get(bay.section_id).push(bay);
    }
    return map;
  });
  let driveByBay = $derived.by(() => {
    const map = new Map();
    for (const drive of ws.drives) {
      if (drive.bay_id != null) map.set(drive.bay_id, drive);
    }
    return map;
  });
  let poolsByOwner = $derived.by(() => {
    const map = new Map();
    for (const pool of ws.pools) {
      if (!map.has(pool.owner_device_id)) map.set(pool.owner_device_id, []);
      map.get(pool.owner_device_id).push(pool);
    }
    return map;
  });
  let connectedInterfaceIds = $derived.by(() => {
    const ids = new Set();
    for (const conn of ws.connections) {
      if (conn.a_interface_id != null) ids.add(conn.a_interface_id);
      if (conn.b_interface_id != null) ids.add(conn.b_interface_id);
    }
    return ids;
  });

  let scopedDrives = $derived.by(() => {
    if (siteFilter === 'all') return ws.drives;
    return ws.drives.filter((drive) => {
      if (drive.bay_id != null && bayById.has(drive.bay_id)) {
        const bay = bayById.get(drive.bay_id);
        const section = sectionById.get(bay.section_id);
        const device = section ? deviceById.get(section.device_id) : null;
        if (device && scopedSiteIds.has(device.site_id)) return true;
      }
      if (drive.area_id != null) {
        const area = areaById.get(drive.area_id);
        if (area && scopedSiteIds.has(area.site_id)) return true;
      }
      return drive.pool_id != null && scopedPoolIds.has(drive.pool_id);
    });
  });
  let scopedConnections = $derived(
    ws.connections.filter(
      (c) =>
        scopedInterfaceIds.has(c.a_interface_id) ||
        (c.b_interface_id != null && scopedInterfaceIds.has(c.b_interface_id))
    )
  );

  let deviceStats = $derived.by(() => {
    const racked = scopedDevices.filter((d) => d.rack_id != null).length;
    return { racked, unracked: scopedDevices.length - racked };
  });

  let portStats = $derived.by(() => {
    const physical = ws.interfaces.filter(
      (i) => i.medium === 'physical' && scopedDeviceIds.has(i.device_id)
    );
    const connected = new Set();
    for (const conn of scopedConnections) {
      for (const ifaceId of [conn.a_interface_id, conn.b_interface_id]) {
        if (ifaceId == null || !scopedInterfaceIds.has(ifaceId)) continue;
        const iface = interfaceById.get(ifaceId);
        if (iface?.medium === 'physical') connected.add(ifaceId);
      }
    }
    const physicalTotal = physical.length;
    return {
      total: physicalTotal,
      connected: connected.size,
      unpatched: Math.max(0, physicalTotal - connected.size),
      virtualLinks: scopedConnections.filter((c) => c.link_kind === 'virtual').length
    };
  });

  let storageStats = $derived.by(() => {
    let raw = 0;
    let usable = 0;
    for (const pool of scopedPools) {
      const capacity = calculatePoolCapacity(pool, ws.pool_vdevs, ws.drives);
      raw += capacity.raw_gb;
      usable += capacity.effective_usable_gb;
    }
    let installed = 0;
    let missing = 0;
    let unassigned = 0;
    for (const drive of scopedDrives) {
      const state = driveState(drive).key;
      if (state === 'installed') installed += 1;
      else if (state === 'missing') missing += 1;
      else unassigned += 1;
    }
    return {
      raw,
      usable,
      installed,
      missing,
      unassigned,
      driveTotal: scopedDrives.length
    };
  });

  function shareTargetName(share) {
    if (share.resource_type === 'site') return siteById.get(share.resource_id)?.name || 'Deleted site';
    if (share.resource_type === 'rack') {
      const rack = rackById.get(share.resource_id);
      return rack ? `${rack.name} · ${siteById.get(rack.site_id)?.name || 'Site'}` : 'Deleted rack';
    }
    if (share.resource_type === 'device') {
      const device = deviceById.get(share.resource_id);
      return device ? `${device.name} · ${siteById.get(device.site_id)?.name || 'Site'}` : 'Deleted device';
    }
    return ws.templates.find((t) => t.id === share.resource_id)?.name || 'Deleted template';
  }

  function shareSiteId(share) {
    if (share.resource_type === 'site') return siteById.get(share.resource_id)?.id ?? null;
    if (share.resource_type === 'rack') return rackById.get(share.resource_id)?.site_id ?? null;
    if (share.resource_type === 'device') return deviceById.get(share.resource_id)?.site_id ?? null;
    return null;
  }

  let attentionItems = $derived.by(() => {
    const items = [];
    for (const pool of scopedPools) {
      if (pool.health === 'degraded' || pool.health === 'faulted') {
        const owner = deviceById.get(pool.owner_device_id);
        items.push({
          severity: pool.health === 'faulted' ? 'err' : 'warn',
          title: `${pool.name} is ${pool.health}`,
          detail: `Pool on ${owner?.name || 'unknown device'} · ${pool.kind}`,
          href: '/storage'
        });
      }
    }
    for (const drive of scopedDrives) {
      const state = driveState(drive).key;
      if (state === 'missing') {
        const pool = drive.pool_id != null ? poolById.get(drive.pool_id) : null;
        items.push({
          severity: 'warn',
          title: `Missing pool drive: ${drive.label}`,
          detail: `${pool?.name || 'Unknown pool'}${drive.capacity_gb ? ` · ${formatGb(drive.capacity_gb)}` : ''}`,
          href: '/storage'
        });
      } else if (drive.status === 'failed' || drive.status === 'degraded') {
        const pool = drive.pool_id != null ? poolById.get(drive.pool_id) : null;
        items.push({
          severity: drive.status === 'failed' ? 'err' : 'warn',
          title: `Drive ${drive.status}: ${drive.label}`,
          detail: pool ? `Pool ${pool.name}` : drive.role || drive.model || 'Drive inventory',
          href: '/storage'
        });
      }
    }
    const nowIso = new Date().toISOString();
    const soonIso = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    for (const share of ws.shares) {
      if (share.revoked_at || !share.expires_at) continue;
      if (share.expires_at <= nowIso || share.expires_at > soonIso) continue;
      if (siteFilter !== 'all' && shareSiteId(share) !== Number(siteFilter)) continue;
      items.push({
        severity: 'warn',
        title: 'Public share expires soon',
        detail: `${shareTargetName(share)} · ${formatDate(share.expires_at)}`,
        href: '/shares'
      });
    }
    return items;
  });

  let siteSummaries = $derived.by(() =>
    scopedSites.map((site) => {
      const siteAreas = ws.areas
        .filter((a) => a.site_id === site.id)
        .slice()
        .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
      const siteRacks = ws.racks
        .filter((r) => r.site_id === site.id)
        .slice()
        .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
      const siteDevices = ws.devices.filter((d) => d.site_id === site.id);
      const unracked = siteDevices.filter((d) => d.rack_id == null);
      const validAreaIds = new Set(siteAreas.map((a) => a.id));
      return {
        site,
        rackCount: siteRacks.length,
        areaCount: siteAreas.length,
        deviceCount: siteDevices.length,
        racks: siteRacks.map((rack) => ({
          id: rack.id,
          name: rack.name,
          deviceCount: siteDevices.filter((d) => d.rack_id === rack.id).length
        })),
        areas: siteAreas.map((area) => ({
          id: area.id,
          name: area.name,
          unrackedCount: unracked.filter((d) => d.area_id === area.id).length,
          rackCount: siteRacks.filter((r) => r.area_id === area.id).length,
          driveCount: ws.drives.filter((d) => d.bay_id == null && d.area_id === area.id).length
        })),
        unassignedCount: unracked.filter((d) => d.area_id == null || !validAreaIds.has(d.area_id)).length
      };
    })
  );

  let deviceRows = $derived.by(() =>
    scopedDevices
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((device) => {
        const rack = device.rack_id != null ? rackById.get(device.rack_id) || null : null;
        const area = device.area_id != null ? areaById.get(device.area_id) || null : null;
        let location = 'Unassigned';
        if (rack) {
          const u =
            device.u_start != null
              ? device.u_height > 1
                ? `U${device.u_start}–U${device.u_start + device.u_height - 1}`
                : `U${device.u_start}`
              : '';
          location = u ? `${rack.name} · ${u}` : rack.name;
        } else if (area) {
          location = area.name;
        }
        const interfaces = interfacesByDevice.get(device.id) || [];
        const physical = interfaces.filter((i) => i.medium === 'physical');
        const virtual = interfaces.filter((i) => i.medium === 'virtual');
        const sections = sectionsByDevice.get(device.id) || [];
        const bays = sections.flatMap((section) => baysBySection.get(section.id) || []);
        return {
          device,
          site: siteById.get(device.site_id) || null,
          location,
          physicalTotal: physical.length,
          physicalConnected: physical.filter((i) => connectedInterfaceIds.has(i.id)).length,
          virtualCount: virtual.length,
          bays: bays.length,
          occupiedBays: bays.filter((bay) => driveByBay.has(bay.id)).length,
          poolCount: (poolsByOwner.get(device.id) || []).length,
          href: `/racks?site=${device.site_id}${rack ? `&rack=${rack.id}` : ''}&device=${device.id}`
        };
      })
  );

  let categories = $derived(
    [...new Set(scopedDevices.map((d) => d.category).filter(Boolean))].sort()
  );
  let filteredDeviceRows = $derived.by(() => {
    const q = query.trim().toLowerCase();
    return deviceRows.filter((row) => {
      if (categoryFilter !== 'all' && row.device.category !== categoryFilter) return false;
      if (!q) return true;
      const hay = [
        row.device.name,
        row.device.role,
        row.device.category,
        row.device.make,
        row.device.model,
        row.device.status,
        row.site?.name,
        row.location
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  });

  let racksHref = $derived(siteFilter === 'all' ? '/racks' : `/racks?site=${siteFilter}`);
  let areasHref = $derived(siteFilter === 'all' ? '/areas' : `/areas?site=${siteFilter}`);
</script>

<div class="page-head">
  <div>
    <h1>Dashboard</h1>
    <p class="sub">Your homelab at a glance.</p>
  </div>
  <div class="row">
    <select
      class="input sm dash-filter"
      aria-label="Filter by site"
      value={siteFilter}
      onchange={(e) => {
        siteFilter = e.currentTarget.value;
        categoryFilter = 'all';
      }}
    >
      <option value="all">All sites</option>
      {#each ws.sites as site (site.id)}
        <option value={String(site.id)}>{site.name}</option>
      {/each}
    </select>
    <a class="btn sm" href={racksHref}>Open racks</a>
    <a class="btn ghost sm" href={areasHref}>Open areas</a>
  </div>
</div>

{#if ws.sites.length === 0}
  <div class="card empty">
    <div class="stack">
      <p>No sites or devices yet.</p>
      <p class="small muted">Create a site in Racks to start mapping your homelab.</p>
      <div>
        <a class="btn primary" href="/racks">Open Racks</a>
      </div>
    </div>
  </div>
{:else}
  <div class="grid-4" style="margin-bottom: 16px;">
    <div class="stat">
      <div class="stat-value">{scopedDevices.length}</div>
      <div class="stat-label">Devices · {deviceStats.racked} racked, {deviceStats.unracked} unracked</div>
    </div>
    <div class="stat">
      <div class="stat-value">{portStats.connected} / {portStats.total}</div>
      <div class="stat-label">Physical ports patched · {portStats.virtualLinks} virtual links</div>
    </div>
    <div class="stat">
      <div class="stat-value">{formatGb(storageStats.usable)}</div>
      <div class="stat-label">
        Usable storage · {formatGb(storageStats.raw)} raw · {scopedPools.length} pool{scopedPools.length === 1 ? '' : 's'}
      </div>
    </div>
    <div class="stat">
      <div class="stat-value">{storageStats.installed} / {storageStats.driveTotal}</div>
      <div class="stat-label">
        Drives installed · {storageStats.missing} missing · {storageStats.unassigned} loose
      </div>
    </div>
  </div>

  {#if attentionItems.length > 0}
    <section class="dash-section">
      <div class="section-head">
        <h2>Needs attention</h2>
        <span class="small muted">{attentionItems.length} item{attentionItems.length === 1 ? '' : 's'}</span>
      </div>
      <div class="card flush">
        {#each attentionItems as item}
          <a class="attention-row" href={item.href}>
            <span class="attention-dot {item.severity}"></span>
            <span>
              <span class="attention-title">{item.title}</span>
              <span class="attention-detail">{item.detail}</span>
            </span>
          </a>
        {/each}
      </div>
    </section>
  {/if}

  <section class="dash-section">
    <div class="section-head">
      <h2>Sites</h2>
      <span class="small muted">{scopedSites.length} site{scopedSites.length === 1 ? '' : 's'}</span>
    </div>
    <div class="site-grid">
      {#each siteSummaries as summary (summary.site.id)}
        <div class="card site-card">
          <div class="site-card-head">
            <div>
              <div class="site-name">{summary.site.name}</div>
              <div class="site-meta">
                {summary.rackCount} rack{summary.rackCount === 1 ? '' : 's'} · {summary.areaCount} area{summary.areaCount === 1 ? '' : 's'} · {summary.deviceCount} device{summary.deviceCount === 1 ? '' : 's'}
              </div>
            </div>
            <span class="badge">{siteKindLabel(summary.site.kind)}</span>
          </div>
          <div class="chips">
            {#each summary.racks as rack (rack.id)}
              <span class="chip">
                <strong>{rack.name}</strong> · {rack.deviceCount} device{rack.deviceCount === 1 ? '' : 's'}
              </span>
            {/each}
            {#each summary.areas as area (area.id)}
              <span class="chip">
                <strong>{area.name}</strong> · {area.unrackedCount} device{area.unrackedCount === 1 ? '' : 's'}{#if area.rackCount > 0}
                  · {area.rackCount} rack{area.rackCount === 1 ? '' : 's'}{/if}{#if area.driveCount > 0}
                  · {area.driveCount} drive{area.driveCount === 1 ? '' : 's'}{/if}
              </span>
            {/each}
            {#if summary.unassignedCount > 0}
              <span class="chip">Unassigned · {summary.unassignedCount} device{summary.unassignedCount === 1 ? '' : 's'}</span>
            {/if}
            {#if summary.racks.length === 0 && summary.areas.length === 0 && summary.deviceCount === 0}
              <span class="small muted">No rack or area layout yet.</span>
            {/if}
          </div>
          <div class="site-actions">
            <a class="btn sm" href="/racks?site={summary.site.id}">Open racks</a>
            <a class="btn ghost sm" href="/areas?site={summary.site.id}">Open areas</a>
          </div>
        </div>
      {/each}
    </div>
  </section>

  <section class="dash-section">
    <div class="section-head">
      <h2>All devices</h2>
      <span class="small muted">{filteredDeviceRows.length} of {deviceRows.length}</span>
    </div>
    <div class="card flush">
      <div class="card-head device-filters">
        <input
          class="input sm"
          placeholder="Search devices, roles, models, locations…"
          bind:value={query}
          aria-label="Search devices"
        />
        <select class="input sm" bind:value={categoryFilter} aria-label="Filter by category">
          <option value="all">All categories</option>
          {#each categories as category (category)}
            <option value={category}>{category}</option>
          {/each}
        </select>
      </div>
      {#if deviceRows.length === 0}
        <div class="empty">No devices yet. <a href={racksHref}>Open Racks to add one.</a></div>
      {:else if filteredDeviceRows.length === 0}
        <div class="empty">No devices match your filters.</div>
      {:else}
        <div class="table-wrap">
          <table class="table">
            <thead>
              <tr>
                <th>Device</th>
                <th>Site</th>
                <th>Location</th>
                <th>Ports</th>
                <th>Storage</th>
                <th>Status</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {#each filteredDeviceRows as row (row.device.id)}
                <tr>
                  <td>
                    <div class="cell-main">{row.device.name}</div>
                    <div class="small muted">
                      {row.device.category}{row.device.role ? ` · ${row.device.role}` : ''}
                    </div>
                  </td>
                  <td>{row.site?.name || '—'}</td>
                  <td>{row.location}</td>
                  <td>
                    {#if row.physicalTotal > 0}
                      <span>{row.physicalConnected}/{row.physicalTotal}</span>
                      {#if row.virtualCount > 0}
                        <span class="small muted"> · {row.virtualCount} virt</span>
                      {/if}
                    {:else if row.virtualCount > 0}
                      <span>{row.virtualCount} virt</span>
                    {:else}
                      <span class="muted">—</span>
                    {/if}
                  </td>
                  <td>
                    {#if row.bays > 0}
                      <span>{row.occupiedBays}/{row.bays} bays used</span>
                      {#if row.poolCount > 0}
                        <span class="small muted"> · {row.poolCount} pool{row.poolCount === 1 ? '' : 's'}</span>
                      {/if}
                    {:else if row.poolCount > 0}
                      <span>{row.poolCount} pool{row.poolCount === 1 ? '' : 's'}</span>
                    {:else}
                      <span class="muted">—</span>
                    {/if}
                  </td>
                  <td><span class="badge">{row.device.status}</span></td>
                  <td class="actions"><a class="btn ghost sm" href={row.href}>Open</a></td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    </div>
  </section>
{/if}

<style>
  .dash-filter {
    width: auto;
    min-width: 170px;
  }

  .dash-section {
    margin-bottom: 18px;
  }

  .section-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 10px;
  }

  .site-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
  }

  .site-card {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .site-card-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
  }

  .site-name {
    font-size: 15px;
    font-weight: 650;
    letter-spacing: -0.01em;
  }

  .site-meta {
    color: var(--muted);
    font-size: 12px;
    margin-top: 2px;
  }

  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 3px 8px;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--surface-2);
    font-size: 12px;
    color: var(--fg-2);
  }

  .chip strong {
    color: var(--fg);
    font-weight: 600;
  }

  .site-actions {
    margin-top: auto;
    padding-top: 2px;
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }

  .attention-row {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 10px 16px;
    border-bottom: 1px solid var(--border);
    color: inherit;
    text-decoration: none;
  }

  .attention-row:last-child {
    border-bottom: 0;
  }

  .attention-row:hover {
    background: var(--surface-2);
    text-decoration: none;
  }

  .attention-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    margin-top: 5px;
    flex: none;
    background: var(--muted);
  }

  .attention-dot.warn {
    background: var(--warning);
  }

  .attention-dot.err {
    background: var(--error);
  }

  .attention-title {
    display: block;
    font-size: 13px;
    font-weight: 600;
  }

  .attention-detail {
    display: block;
    font-size: 12px;
    color: var(--muted);
    margin-top: 2px;
  }

  .device-filters {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
  }

  .device-filters select.input {
    width: auto;
    min-width: 160px;
  }

  .device-filters input.input {
    width: 280px;
    max-width: 100%;
  }

  .cell-main {
    font-weight: 600;
  }

  .empty .stack {
    align-items: center;
  }

  @media (max-width: 900px) {
    .site-grid {
      grid-template-columns: minmax(0, 1fr);
    }
  }

  @media (max-width: 767px) {
    .device-filters {
      align-items: stretch;
    }

    .device-filters .input {
      width: 100%;
      min-width: 0;
    }
  }
</style>
