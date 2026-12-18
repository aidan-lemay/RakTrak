<script>
  import { computeCascadePlacement, deviceVisibleOnFace } from '$lib/rack';

  let {
    rack,
    devices = [],
    interfaces = [],
    baySections = [],
    bays = [],
    drives = [],
    connections = [],
    face = 'front',
    selectedId = null,
    editable = false,
    dragging = null,
    onselect = () => {},
    onplace = () => {},
    ondragstate = () => {}
  } = $props();

  const U_PX = 30;

  let preview = $state(null);

  let deviceById = $derived(new Map(devices.map((d) => [d.id, d])));

  let uLabels = $derived(Array.from({ length: rack.u_height }, (_, i) => rack.u_height - i));
  let rackDevices = $derived(devices.filter((d) => d.rack_id === rack.id && d.u_start != null));
  let visibleDevices = $derived(rackDevices.filter((d) => deviceVisibleOnFace(d, face)));

  let connectedIds = $derived.by(() => {
    const ids = new Set();
    for (const c of connections) {
      ids.add(c.a_interface_id);
      if (c.b_interface_id) ids.add(c.b_interface_id);
    }
    return ids;
  });

  let portsByDevice = $derived.by(() => {
    const map = new Map();
    for (const i of interfaces) {
      if (i.medium !== 'physical' || i.face !== face) continue;
      if (!map.has(i.device_id)) map.set(i.device_id, []);
      map.get(i.device_id).push(i);
    }
    for (const list of map.values()) {
      list.sort((a, b) => (a.position || 9999) - (b.position || 9999) || a.id - b.id);
    }
    return map;
  });

  let baysByDevice = $derived.by(() => {
    const driveByBay = new Map();
    for (const d of drives) if (d.bay_id != null) driveByBay.set(d.bay_id, d);
    const baysBySection = new Map();
    for (const b of bays) {
      if (!baysBySection.has(b.section_id)) baysBySection.set(b.section_id, []);
      baysBySection.get(b.section_id).push(b);
    }
    for (const list of baysBySection.values()) list.sort((a, b) => a.position - b.position || a.id - b.id);
    const map = new Map();
    for (const s of baySections) {
      if (s.face !== face) continue;
      if (!map.has(s.device_id)) map.set(s.device_id, []);
      const list = (baysBySection.get(s.id) || []).map((b) => ({ ...b, drive: driveByBay.get(b.id) || null }));
      map.get(s.device_id).push({ ...s, bayList: list });
    }
    for (const list of map.values()) list.sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
    return map;
  });

  function computeU(clientY, rect, grabU, height) {
    const unit = rect.height / rack.u_height;
    const rowFromTop = Math.floor((clientY - rect.top) / unit);
    const pointerU = rack.u_height - rowFromTop;
    const maxStart = Math.max(1, rack.u_height - height + 1);
    return Math.min(maxStart, Math.max(1, pointerU - grabU));
  }

  function handleDragOver(e) {
    if (!editable || !dragging) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const rect = e.currentTarget.getBoundingClientRect();
    const u = computeU(e.clientY, rect, dragging.grabU || 0, dragging.device.u_height);
    const result = computeCascadePlacement(devices, rack.id, dragging.device, u, rack.u_height);
    preview = {
      u,
      ok: result.ok,
      conflict: result.ok ? '' : result.reason,
      moves: result.ok ? result.moves : []
    };
  }

  function handleDragLeave(e) {
    if (!e.currentTarget.contains(e.relatedTarget)) preview = null;
  }

  function handleDrop(e) {
    if (!editable || !dragging) return;
    e.preventDefault();
    const current = preview;
    preview = null;
    if (current?.ok) onplace(dragging.device.id, current.u);
    ondragstate(null);
  }

  function startDeviceDrag(e, d) {
    if (!editable) {
      e.preventDefault();
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const unit = rect.height / d.u_height;
    const grabU = Math.min(d.u_height - 1, Math.max(0, Math.floor((e.clientY - rect.top) / unit)));
    e.stopPropagation();
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('application/x-raktrak-device', JSON.stringify({ deviceId: d.id, grabU }));
    e.dataTransfer.setData('text/plain', d.name);
    ondragstate({ device: d, grabU });
  }

  function endDrag() {
    preview = null;
    ondragstate(null);
  }
</script>

<div class="rack-frame">
  <div class="rack-labels" style="--rows: {rack.u_height}">
    {#each uLabels as u (u)}<span class="u-label">U{u}</span>{/each}
  </div>
  <div
    class="rack-body"
    style="--uh: {U_PX}px; --rows: {rack.u_height}"
    role="presentation"
    ondragover={handleDragOver}
    ondragleave={handleDragLeave}
    ondrop={handleDrop}
  >
    <div class="rack-rows" aria-hidden="true">
      {#each uLabels as u (u)}<div class="rack-row"></div>{/each}
    </div>

    {#each visibleDevices as d (d.id)}
      {@const ports = portsByDevice.get(d.id) || []}
      {@const sections = baysByDevice.get(d.id) || []}
      <div
        class="rack-device"
        class:selected={selectedId === d.id}
        class:spacer={d.category === 'spacer'}
        class:editable
        role="button"
        tabindex="0"
        draggable={editable}
        title={`${d.name} · U${d.u_start}–U${d.u_start + d.u_height - 1} · ${d.u_height}U · ${d.mount_face}`}
        style="bottom: calc({(d.u_start ?? 1) - 1} * var(--uh) + 2px); height: calc({d.u_height} * var(--uh) - 4px);"
        onclick={(e) => {
          e.stopPropagation();
          onselect(d.id);
        }}
        onkeydown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onselect(d.id);
          }
        }}
        ondragstart={(e) => startDeviceDrag(e, d)}
        ondragend={endDrag}
      >
        <div class="face-main">
          <span class="dev-name">{d.name}</span>
          {#if d.u_height > 1 && d.role}<span class="dev-role">{d.role}</span>{/if}
        </div>
        {#if sections.length > 0}
          <div class="face-bays">
            {#each sections as s (s.id)}
              <div class="bay-grid" style="grid-template-columns: repeat({s.columns}, 1fr)">
                {#each s.bayList as b (b.id)}
                  <span
                    class="bay-cell"
                    class:filled={b.drive}
                    class:bad={b.drive && (b.drive.status === 'failed' || b.drive.status === 'degraded')}
                    title={`${b.label}${b.drive ? `: ${b.drive.label || b.drive.model || 'drive'}` : ' · empty'}`}
                  ></span>
                {/each}
              </div>
            {/each}
          </div>
        {/if}
        {#if ports.length > 0}
          <div class="face-ports">
            {#each ports.slice(0, 32) as p (p.id)}
              <span
                class="port-dot"
                class:connected={connectedIds.has(p.id)}
                class:virtual={p.medium === 'virtual'}
                title={`${p.label} · ${p.kind}${p.speed ? ` ${p.speed}` : ''}`}
              ></span>
            {/each}
          </div>
        {/if}
      </div>
    {/each}

    {#if preview && dragging}
      {#if preview.ok}
        {#each preview.moves as m (m.id)}
          {@const moved = deviceById.get(m.id)}
          {#if moved}
            <div
              class="rack-ghost displaced"
              style="bottom: calc({m.u_start - 1} * var(--uh) + 2px); height: calc({moved.u_height} * var(--uh) - 4px);"
            >
              {moved.name} → U{m.u_start}{moved.u_height > 1 ? `–U${m.u_start + moved.u_height - 1}` : ''}
            </div>
          {/if}
        {/each}
      {/if}
      <div
        class="rack-ghost"
        class:bad={!preview.ok}
        style="bottom: calc({preview.u - 1} * var(--uh) + 2px); height: calc({dragging.device.u_height} * var(--uh) - 4px);"
      >
        {#if preview.ok}
          U{preview.u}{dragging.device.u_height > 1 ? `–U${preview.u + dragging.device.u_height - 1}` : ''} · {dragging.device.name}
        {:else}
          {preview.conflict}
        {/if}
      </div>
    {/if}
  </div>
</div>

<style>
  .rack-frame {
    display: grid;
    grid-template-columns: 34px minmax(0, 480px);
    justify-content: center;
    width: 100%;
  }

  .rack-labels {
    display: grid;
    grid-template-rows: repeat(var(--rows), var(--uh, 30px));
    align-items: center;
    padding-right: 6px;
  }

  .u-label {
    font-family: var(--mono);
    font-size: 9px;
    color: var(--muted);
    text-align: right;
    line-height: 1;
  }

  .rack-body {
    position: relative;
    border: 1px solid var(--border-strong);
    border-radius: 7px;
    background: var(--surface-2);
    box-shadow: inset 0 0 0 3px var(--surface-3);
    height: calc(var(--rows) * var(--uh));
  }

  .rack-rows {
    position: absolute;
    inset: 0;
    display: grid;
    grid-template-rows: repeat(var(--rows), 1fr);
    pointer-events: none;
  }

  .rack-row {
    border-bottom: 1px solid var(--border);
  }

  .rack-row:last-child {
    border-bottom: 0;
  }

  .rack-device {
    position: absolute;
    left: 5px;
    right: 5px;
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 0 7px;
    background: var(--surface);
    border: 1px solid var(--border-strong);
    border-radius: 4px;
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.06);
    overflow: hidden;
    cursor: pointer;
    font-size: 11px;
    min-height: 0;
  }

  .rack-device.editable {
    cursor: grab;
  }

  .rack-device:hover {
    border-color: var(--accent);
  }

  .rack-device.selected {
    border-color: var(--accent);
    box-shadow: 0 0 0 2px var(--accent-soft);
  }

  .rack-device.spacer {
    border-style: dashed;
    background: repeating-linear-gradient(
      135deg,
      var(--surface-2),
      var(--surface-2) 5px,
      var(--surface) 5px,
      var(--surface) 10px
    );
    color: var(--muted);
  }

  .face-main {
    display: flex;
    flex-direction: column;
    min-width: 0;
    flex: 1 1 auto;
    line-height: 1.15;
  }

  .dev-name {
    font-weight: 620;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .dev-role {
    font-size: 10px;
    color: var(--muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .face-bays {
    display: flex;
    gap: 4px;
    flex: 0 1 auto;
    max-width: 45%;
    align-items: center;
  }

  .bay-grid {
    display: grid;
    gap: 1.5px;
    max-height: 100%;
  }

  .bay-cell {
    width: 6px;
    height: 6px;
    border-radius: 1px;
    border: 1px solid var(--border-strong);
    background: var(--surface-2);
  }

  .bay-cell.filled {
    background: var(--success);
    border-color: var(--success);
  }

  .bay-cell.bad {
    background: var(--warning);
    border-color: var(--warning);
  }

  .face-ports {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    align-content: center;
    gap: 2px;
    max-width: 38%;
    max-height: calc(100% - 4px);
    overflow: hidden;
    flex: 0 1 auto;
  }

  .port-dot {
    width: 5px;
    height: 5px;
    border-radius: 1px;
    border: 1px solid var(--border-strong);
    background: var(--surface-2);
  }

  .port-dot.connected {
    background: var(--accent);
    border-color: var(--accent);
  }

  .rack-ghost {
    position: absolute;
    left: 5px;
    right: 5px;
    z-index: 5;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 4px;
    border: 1.5px dashed var(--accent);
    background: color-mix(in srgb, var(--accent) 12%, transparent);
    color: var(--accent);
    font-size: 11px;
    font-weight: 600;
    pointer-events: none;
    padding: 0 6px;
    overflow: hidden;
    white-space: nowrap;
  }

  .rack-ghost.bad {
    border-color: var(--error);
    background: var(--error-soft);
    color: var(--error);
  }

  .rack-ghost.displaced {
    z-index: 4;
    border-style: dotted;
    border-width: 1px;
    background: color-mix(in srgb, var(--warning) 10%, transparent);
    border-color: var(--warning);
    color: var(--warning);
    opacity: 0.9;
  }
</style>
