<script>
  import RackViewer from '$lib/components/RackViewer.svelte';
  import { driveState, formatGb, poolHealthBadge, siteKindLabel } from '$lib/format';
  import { calculatePoolCapacity, POOL_LAYOUT_INFO } from '$lib/storage';

  let { data } = $props();

  let faces = $state({});

  let siteById = $derived(new Map((data.sites || []).map((s) => [s.id, s])));
  let areaById = $derived(new Map((data.areas || []).map((a) => [a.id, a])));
  let deviceById = $derived(new Map((data.devices || []).map((d) => [d.id, d])));
  let ifaceById = $derived(new Map((data.interfaces || []).map((i) => [i.id, i])));
  let sectionById = $derived(new Map((data.bay_sections || []).map((s) => [s.id, s])));
  let bayById = $derived(new Map((data.bays || []).map((b) => [b.id, b])));
  let poolById = $derived(new Map((data.pools || []).map((p) => [p.id, p])));
  let driveByBay = $derived.by(() => {
    const m = new Map();
    for (const d of data.drives || []) if (d.bay_id != null) m.set(d.bay_id, d);
    return m;
  });

  function deviceInterfaces(deviceId) {
    return (data.interfaces || []).filter((i) => i.device_id === deviceId);
  }

  function deviceSections(deviceId) {
    return (data.bay_sections || [])
      .filter((s) => s.device_id === deviceId)
      .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id)
      .map((s) => ({
        ...s,
        bayList: (data.bays || [])
          .filter((b) => b.section_id === s.id)
          .sort((a, b) => a.position - b.position || a.id - b.id)
          .map((b) => ({ ...b, drive: driveByBay.get(b.id) || null }))
      }));
  }

  function connectionsFor(ifaceId) {
    return (data.connections || []).filter((c) => c.a_interface_id === ifaceId || c.b_interface_id === ifaceId);
  }

  function deviceAreaName(device) {
    return device?.area_id != null ? areaById.get(device.area_id)?.name || '' : '';
  }

  function peerText(c, ifaceId) {
    const otherId = c.a_interface_id === ifaceId ? c.b_interface_id : c.a_interface_id;
    if (!otherId) return c.external_label || 'External';
    const other = ifaceById.get(otherId);
    const dev = other ? deviceById.get(other.device_id) : null;
    const area = deviceAreaName(dev);
    return `${dev?.name || 'Device'}${area ? ` (${area})` : ''} · ${other?.label || 'port'}${other?.pair_id != null ? ` (${other.face})` : ''}`;
  }

  function connectionEndpoint(ifaceId) {
    const iface = ifaceById.get(ifaceId);
    const dev = iface ? deviceById.get(iface.device_id) : null;
    const area = deviceAreaName(dev);
    return {
      device: `${dev?.name || 'Device'}${area ? ` (${area})` : ''}`,
      iface: `${iface?.label || 'port'}${iface?.pair_id != null ? ` (${iface.face})` : ''}`
    };
  }

  function rackSiteName(rack) {
    return siteById.get(rack.site_id)?.name || '';
  }

  function devicePlacement(device) {
    const rack = (data.racks || []).find((r) => r.id === device.rack_id);
    if (rack && device.u_start != null) {
      return `${rack.name} · U${device.u_start}–U${device.u_start + device.u_height - 1}`;
    }
    if (device.rack_id == null) {
      const area = deviceAreaName(device);
      return `Unracked${area ? ` · ${area}` : ''}`;
    }
    return null;
  }

  let storedDrives = $derived(
    (data.drives || []).filter((d) => d.bay_id == null && d.area_id != null)
  );

  let deviceGroups = $derived.by(() => {
    const list = data.devices || [];
    if (data.type !== 'site') return [{ key: 'all', title: null, devices: list }];
    const groups = new Map();
    for (const d of list) {
      const racked = d.rack_id != null;
      const area = racked ? null : d.area_id != null ? areaById.get(d.area_id) : null;
      const key = racked ? '__racked' : area ? `area:${area.id}` : '__unassigned';
      const title = racked ? 'Racked' : area?.name || 'Unassigned';
      const rank = racked ? 2 : area ? 0 : 1;
      if (!groups.has(key)) {
        groups.set(key, {
          key,
          title,
          rank,
          order: area ? area.sort_order : Number.MAX_SAFE_INTEGER,
          id: area?.id ?? Number.MAX_SAFE_INTEGER,
          devices: []
        });
      }
      groups.get(key).devices.push(d);
    }
    return [...groups.values()].sort((a, b) => a.rank - b.rank || a.order - b.order || a.id - b.id || a.title.localeCompare(b.title));
  });

  function templateKindLabel(kind) {
    const map = { device: 'Device', rack: 'Rack', bay_section: 'Bay section', pool: 'Pool' };
    return map[kind] || kind;
  }

  let tpl = $derived(data.type === 'template' ? data.template : null);
  let tplPayload = $derived(tpl?.payload || {});
</script>

<svelte:head>
  <title>{data.title} · RakTrak</title>
  <meta name="robots" content="noindex, nofollow" />
</svelte:head>

<div class="public-shell">
  <header class="public-head">
    <div class="row between">
      <span class="public-brand"><span class="brand-mark">RT</span> RakTrak</span>
      <span class="badge">Shared view · read-only</span>
    </div>
    <h1>{data.title}</h1>
    <p class="muted">{data.subtitle}</p>
  </header>

  {#if data.type === 'template' && tpl}
    <div class="card stack">
      <div class="row">
        <span class="badge accent">{templateKindLabel(tpl.kind)} template</span>
      </div>
      {#if tpl.description}<p>{tpl.description}</p>{/if}

      {#if tpl.kind === 'device'}
        <dl class="kv">
          {#if tplPayload.role}<dt>Role</dt><dd>{tplPayload.role}</dd>{/if}
          <dt>Category</dt><dd>{tplPayload.category || 'server'}</dd>
          {#if tplPayload.make || tplPayload.model}<dt>Model</dt><dd>{[tplPayload.make, tplPayload.model].filter(Boolean).join(' ')}</dd>{/if}
          <dt>Height</dt><dd>{tplPayload.u_height || 1}U · mounts on {tplPayload.mount_face || 'both'}</dd>
          {#if tplPayload.notes}<dt>Notes</dt><dd>{tplPayload.notes}</dd>{/if}
        </dl>
        {#if (tplPayload.interfaces || []).length}
          <div>
            <div class="section-title">Interfaces</div>
            <div class="chip-list">
              {#each tplPayload.interfaces as i, idx (idx)}
                <span class="badge" class:accent={i.medium === 'virtual'}>
                  {i.label} · {i.kind}{i.medium === 'virtual' ? ' (virtual)' : ` · ${i.face}${i.speed ? ` · ${i.speed}` : ''}`}
                </span>
              {/each}
            </div>
          </div>
        {/if}
        {#each tplPayload.bay_sections || [] as s, idx (idx)}
          <div>
            <div class="section-title">{s.name} · {s.face} · {s.form_factor}</div>
            <div class="bay-map" style="grid-template-columns: repeat({s.columns || 4}, minmax(0, 1fr))">
              {#each s.bays || [] as b, bidx (bidx)}
                <div class="bay-cell"><span class="small muted">{b.label}</span></div>
              {/each}
            </div>
          </div>
        {/each}
      {:else if tpl.kind === 'rack'}
        <p class="muted">{tplPayload.u_height || 0}U rack · {(tplPayload.devices || []).length} devices · {(tplPayload.connections || []).length} connections</p>
        {#if tplPayload.notes}<p>{tplPayload.notes}</p>{/if}
        <div class="stack-sm">
          {#each tplPayload.devices || [] as d, idx (idx)}
            <div class="list-row">
              <span class="mono muted">U{d.u_start ?? '?'}</span>
              <span class="strong">{d.name || `Device ${idx + 1}`}</span>
              <span class="small muted">{[d.role, d.make, d.model].filter(Boolean).join(' · ')} · {d.u_height || 1}U</span>
            </div>
          {/each}
        </div>
      {:else if tpl.kind === 'bay_section'}
        <div class="bay-map" style="grid-template-columns: repeat({tplPayload.columns || 4}, minmax(0, 1fr))">
          {#each tplPayload.bays || [] as b, idx (idx)}
            <div class="bay-cell">
              <span class="small muted">{b.label}</span>
              <span class="small">{b.form_factor || ''}</span>
            </div>
          {/each}
        </div>
      {:else}
        <dl class="kv">
          <dt>Kind</dt><dd>{tplPayload.kind || 'other'}</dd>
          {#if tplPayload.notes}<dt>Notes</dt><dd>{tplPayload.notes}</dd>{/if}
        </dl>
      {/if}
    </div>
  {:else}
    {#if (data.racks || []).length > 0 && data.type !== 'device'}
      {#each data.racks as rack (rack.id)}
        {@const face = faces[rack.id] || 'front'}
        <div class="card rack-card">
          <div class="card-head rack-head">
            <div>
              <h2>{rack.name}</h2>
              <div class="small muted">{rackSiteName(rack) || siteKindLabel('other')} · {rack.u_height}U</div>
            </div>
            <div class="segmented" role="group" aria-label="Rack face">
              <button class:active={face === 'front'} onclick={() => (faces = { ...faces, [rack.id]: 'front' })}>Front</button>
              <button class:active={face === 'rear'} onclick={() => (faces = { ...faces, [rack.id]: 'rear' })}>Rear</button>
            </div>
          </div>
          {#if rack.notes}<p class="small muted rack-notes">{rack.notes}</p>{/if}
          <div class="rack-wrap">
            <RackViewer
              {rack}
              devices={data.devices}
              interfaces={data.interfaces}
              baySections={data.bay_sections}
              bays={data.bays}
              drives={data.drives}
              connections={data.connections}
              {face}
              editable={false}
            />
          </div>
        </div>
      {/each}
    {/if}

    {#if data.type === 'device' && data.placement}
      <div class="card placement-card">
        <span class="section-title">Placement</span>
        <div class="row">
          <span>{data.placement.rack}</span>
          <span class="badge">U{data.placement.u_start}–U{data.placement.u_start + data.placement.u_height - 1}</span>
        </div>
      </div>
    {:else if data.type === 'device' && (data.devices || []).length > 0}
      {@const sharedDevice = data.devices[0]}
      <div class="card placement-card">
        <span class="section-title">Placement</span>
        <div class="row">
          <span>Unracked</span>
          {#if deviceAreaName(sharedDevice)}<span class="badge">{deviceAreaName(sharedDevice)}</span>{/if}
        </div>
      </div>
    {/if}

    {#if (data.devices || []).length > 0}
      <section class="stack">
        <h2>Devices</h2>
        {#each deviceGroups as group (group.key)}
          {#if group.title}<h3 class="group-title">{group.title}</h3>{/if}
          {#each group.devices as d (d.id)}
          {@const sections = deviceSections(d.id)}
          {@const ifaces = deviceInterfaces(d.id)}
          {@const physical = ifaces.filter((i) => i.medium === 'physical')}
          {@const virtual = ifaces.filter((i) => i.medium === 'virtual')}
          <div class="card device-card">
            <div class="row between">
              <div>
                <div class="dev-title">{d.name}</div>
                <div class="small muted">
                  {[d.role, [d.make, d.model].filter(Boolean).join(' ')].filter(Boolean).join(' · ') || d.category}
                </div>
              </div>
              <div class="row tight">
                <span class="badge">{d.u_height}U</span>
                <span class="badge">{d.category}</span>
                {#if d.status !== 'installed'}<span class="badge">{d.status}</span>{/if}
              </div>
            </div>
            <div class="small muted">
              {#if devicePlacement(d)}{devicePlacement(d)}{/if}
              {#if d.mount_face !== 'both'} · {d.mount_face} mount{/if}
            </div>
            {#if d.notes}<p class="notes">{d.notes}</p>{/if}

            {#if physical.length > 0}
              <div class="stack-sm">
                <span class="section-title">Ports</span>
                {#each physical as i (i.id)}
                  <div class="iface-line">
                    <span class="mono strong">{i.label}</span>
                    <span class="small muted">{i.kind}{i.speed ? ` · ${i.speed}` : ''} · {i.face}{i.pair_id != null ? ' · pass-through' : ''}{i.address ? ` · ${i.address}` : ''}</span>
                    {#each connectionsFor(i.id) as c (c.id)}
                      <span class="badge accent">→ {peerText(c, i.id)}</span>
                    {/each}
                  </div>
                {/each}
              </div>
            {/if}

            {#if virtual.length > 0}
              <div class="stack-sm">
                <span class="section-title">Virtual interfaces</span>
                {#each virtual as i (i.id)}
                  <div class="iface-line">
                    <span class="mono strong">{i.label}</span>
                    <span class="small muted">{i.kind}{i.address ? ` · ${i.address}` : ''}</span>
                    {#each connectionsFor(i.id) as c (c.id)}
                      <span class="badge accent">→ {peerText(c, i.id)}</span>
                    {/each}
                  </div>
                {/each}
              </div>
            {/if}

            {#each sections as s (s.id)}
              {@const filled = s.bayList.filter((b) => b.drive).length}
              <div class="stack-sm">
                <span class="section-title">{s.name} · {s.face} · {s.form_factor} · {filled}/{s.bayList.length} filled</span>
                <div class="bay-map" style="grid-template-columns: repeat({s.columns}, minmax(0, 1fr))">
                  {#each s.bayList as b (b.id)}
                    <div class="bay-cell" class:filled={b.drive}>
                      <span class="small muted">{b.label}</span>
                      {#if b.drive}
                        <span class="bay-drive">{b.drive.label || b.drive.model || 'Drive'}</span>
                        <span class="small muted">{formatGb(b.drive.capacity_gb)}</span>
                        {#if b.drive.pool_id}<span class="bay-pool">{poolById.get(b.drive.pool_id)?.name || ''}</span>{/if}
                      {:else}
                        <span class="small muted">Empty</span>
                      {/if}
                    </div>
                  {/each}
                </div>
              </div>
            {/each}
          </div>
          {/each}
        {/each}
      </section>
    {/if}

    {#if storedDrives.length > 0}
      <section class="stack">
        <h2>Stored drives</h2>
        <div class="card flush">
          <div class="table-wrap">
            <table class="table">
              <thead>
                <tr>
                  <th>Drive</th>
                  <th>Stored in</th>
                  <th>Size</th>
                  <th>Pool / use</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {#each storedDrives as d (d.id)}
                  {@const area = d.area_id != null ? areaById.get(d.area_id) : null}
                  {@const pool = d.pool_id != null ? poolById.get(d.pool_id) : null}
                  <tr>
                    <td>
                      <div class="strong">{d.label || d.model || 'Drive'}</div>
                      <div class="small muted">
                        {[d.make, d.model].filter(Boolean).join(' ')}{d.role ? ` · ${d.role}` : ''}
                      </div>
                      {#if d.notes}<div class="small notes">{d.notes}</div>{/if}
                    </td>
                    <td><span class="badge">{area?.name || 'Area'}</span></td>
                    <td class="nowrap">{formatGb(d.capacity_gb)}</td>
                    <td>
                      {#if pool}
                        <span class="badge accent">{pool.name}</span>
                        {#if driveState(d).key === 'missing'}<span class="badge err">missing</span>{/if}
                      {:else if d.filesystem}
                        <span class="small muted">{d.filesystem}</span>
                      {:else}
                        <span class="muted">—</span>
                      {/if}
                    </td>
                    <td><span class="badge">{d.status}</span></td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    {/if}

    {#if (data.pools || []).length > 0}
      <section class="stack">
        <h2>Pools</h2>
        <div class="pool-grid">
          {#each data.pools as p (p.id)}
            {@const members = (data.drives || []).filter((d) => d.pool_id === p.id)}
            {@const cap = calculatePoolCapacity(p, data.pool_vdevs || [], data.drives || [])}
            {@const vdevs = (data.pool_vdevs || []).filter((v) => v.pool_id === p.id)}
            <div class="card stack-sm">
              <div class="row between">
                <div>
                  <div class="dev-title">{p.name}</div>
                  <div class="small muted">{deviceById.get(p.owner_device_id)?.name || 'Device'} · {p.kind}</div>
                </div>
                <span class="badge dot" class:ok={poolHealthBadge(p.health) === 'ok'} class:warn={poolHealthBadge(p.health) === 'warn'} class:err={poolHealthBadge(p.health) === 'err'}>{p.health}</span>
              </div>
              <div class="small">
                {formatGb(cap.effective_usable_gb)} usable {cap.manual_override ? '(manual)' : '(auto)'} · {formatGb(cap.raw_gb)} raw members
              </div>
              {#if vdevs.length > 0}
                <div class="row tight">
                  {#each vdevs as v (v.id)}
                    {@const vr = cap.vdevs.find((x) => x.vdev.id === v.id)}
                    <span class="badge">
                      {v.name} · {POOL_LAYOUT_INFO[v.layout]?.label || v.layout} · {vr?.drive_count ?? 0} drives
                    </span>
                  {/each}
                </div>
              {/if}
              {#if p.notes}<p class="small notes">{p.notes}</p>{/if}
              {#each members as m (m.id)}
                {@const info = m.bay_id != null ? bayById.get(m.bay_id) : null}
                {@const vdev = vdevs.find((v) => v.id === m.vdev_id)}
                {@const section = info ? sectionById.get(info.section_id) : null}
                {@const dev = section ? deviceById.get(section.device_id) : null}
                <div class="iface-line">
                  <span class="strong">{m.label || m.model || 'Drive'}</span>
                  <span class="small muted">{formatGb(m.capacity_gb)} · {m.media}{vdev ? ` · ${vdev.name} (${vdev.layout})` : ''}{m.role ? ` · ${m.role}` : ''}</span>
                  {#if info && dev}
                    <span class="badge">{dev.name} · {info.label}</span>
                  {:else}
                    <span class="badge err">{driveState(m).label}</span>
                  {/if}
                </div>
              {/each}
            </div>
          {/each}
        </div>
      </section>
    {/if}

    {#if (data.connections || []).length > 0}
      <section class="stack">
        <h2>Connections</h2>
        <div class="card flush">
          <div class="table-wrap">
            <table class="table">
              <thead>
                <tr><th>From</th><th>Link</th><th>To</th><th>Details</th></tr>
              </thead>
              <tbody>
                {#each data.connections as c (c.id)}
                  {@const a = connectionEndpoint(c.a_interface_id)}
                  {@const b = c.b_interface_id ? connectionEndpoint(c.b_interface_id) : null}
                  <tr>
                    <td><span class="strong">{a.device}</span> <span class="mono muted">{a.iface}</span></td>
                    <td>
                      <span class="badge" class:accent={c.link_kind === 'virtual'}>{c.link_kind}</span>
                      {#if c.link_kind === 'virtual' && c.protocol}<span class="small"> {c.protocol}</span>{/if}
                      {#if c.link_kind === 'cable' && c.cable_type}<span class="small"> {c.cable_type}</span>{/if}
                    </td>
                    <td>
                      {#if b}
                        <span class="strong">{b.device}</span> <span class="mono muted">{b.iface}</span>
                      {:else}
                        <span class="strong">{c.external_label || 'External'}</span>
                      {/if}
                    </td>
                    <td>
                      {#if c.label}<div>{c.label}</div>{/if}
                      {#if c.notes}<div class="small muted">{c.notes}</div>{/if}
                      {#if !c.label && !c.notes}<span class="muted">—</span>{/if}
                    </td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    {/if}

    {#if (data.devices || []).length === 0 && (data.pools || []).length === 0 && (data.connections || []).length === 0 && (data.racks || []).length === 0 && storedDrives.length === 0}
      <div class="card empty">Nothing shared here yet.</div>
    {/if}
  {/if}

  <footer class="public-foot small muted">Shared with RakTrak · view only</footer>
</div>

<style>
  .public-shell {
    max-width: 980px;
    margin: 0 auto;
    padding: 20px 18px 48px;
    display: flex;
    flex-direction: column;
    gap: 18px;
    min-width: 0;
  }

  .public-shell > :global(*) {
    min-width: 0;
    max-width: 100%;
  }

  .public-shell .stack,
  .public-shell section,
  .public-shell .card {
    min-width: 0;
    max-width: 100%;
  }

  .public-head {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .public-brand {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-weight: 680;
    font-size: 14px;
  }

  .public-head h1 {
    margin-top: 10px;
  }

  .rack-card {
    padding: 14px;
  }

  .rack-head {
    flex-wrap: wrap;
    margin-bottom: 10px;
  }

  .rack-notes {
    margin: -4px 0 10px;
  }

  .rack-wrap {
    overflow-x: auto;
    padding: 2px 0;
    max-width: 100%;
  }

  .device-card {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .group-title {
    font-size: 13px;
    font-weight: 600;
    color: var(--muted);
    margin: 6px 0 0;
  }

  .dev-title {
    font-weight: 650;
    font-size: 15px;
    overflow-wrap: anywhere;
  }

  .notes {
    margin: 0;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    font-size: 13px;
  }

  .iface-line {
    display: flex;
    align-items: center;
    gap: 6px 8px;
    flex-wrap: wrap;
    min-width: 0;
  }

  .strong {
    font-weight: 600;
  }

  .chip-list {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin-top: 6px;
  }

  .list-row {
    display: flex;
    align-items: baseline;
    gap: 8px;
    flex-wrap: wrap;
    padding: 6px 0;
    border-bottom: 1px solid var(--border);
  }

  .list-row:last-child {
    border-bottom: 0;
  }

  .bay-map {
    display: grid;
    gap: 4px;
    min-width: 0;
  }

  .bay-cell {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
    padding: 6px;
    border: 1px dashed var(--border-strong);
    border-radius: 6px;
    background: var(--surface-2);
    font-size: 11px;
    min-height: 46px;
  }

  .bay-cell.filled {
    border-style: solid;
    background: var(--surface);
  }

  .bay-drive {
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .bay-pool {
    font-size: 10px;
    color: var(--accent);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .pool-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(280px, 100%), 1fr));
    gap: 12px;
    min-width: 0;
  }

  .placement-card {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .public-foot {
    text-align: center;
    padding-top: 8px;
  }

  @media (max-width: 767px) {
    .public-shell {
      padding: 14px 10px 36px;
    }
    .rack-card {
      padding: 10px 4px;
    }
    .rack-head,
    .rack-notes {
      padding: 0 8px;
    }
  }
</style>
