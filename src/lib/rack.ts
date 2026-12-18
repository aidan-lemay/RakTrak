export type MountFace = 'front' | 'rear' | 'both';

export interface PlacedDeviceLike {
  id: number;
  name?: string;
  rack_id: number | null;
  u_start: number | null;
  u_height: number;
  mount_face: MountFace;
}

const FACE_MEMBERS: Record<string, readonly string[]> = {
  front: ['front'],
  rear: ['rear'],
  both: ['front', 'rear']
};

export function facesOverlap(a: string, b: string): boolean {
  const fa = FACE_MEMBERS[a] ?? [];
  const fb = FACE_MEMBERS[b] ?? [];
  return fa.some((f) => fb.includes(f));
}

export function rangesOverlap(aStart: number, aHeight: number, bStart: number, bHeight: number): boolean {
  const aEnd = aStart + aHeight - 1;
  const bEnd = bStart + bHeight - 1;
  return aStart <= bEnd && bStart <= aEnd;
}

export function findConflict<T extends PlacedDeviceLike>(
  devices: T[],
  rackId: number,
  uStart: number,
  uHeight: number,
  mountFace: string,
  ignoreId?: number
): T | undefined {
  return devices.find(
    (d) =>
      d.rack_id === rackId &&
      d.id !== ignoreId &&
      d.u_start != null &&
      rangesOverlap(d.u_start, d.u_height, uStart, uHeight) &&
      facesOverlap(d.mount_face, mountFace)
  );
}

export function deviceVisibleOnFace(device: { mount_face: string }, face: 'front' | 'rear'): boolean {
  return device.mount_face === 'both' || device.mount_face === face;
}

export function findFreeU<T extends PlacedDeviceLike>(
  devices: T[],
  rackId: number,
  uHeight: number,
  mountFace: string,
  rackHeight: number
): number | null {
  const rackDevices = devices.filter((d) => d.rack_id === rackId && d.u_start != null);
  for (let u = 1; u + uHeight - 1 <= rackHeight; u++) {
    const conflict = rackDevices.some(
      (d) =>
        d.u_start != null &&
        facesOverlap(d.mount_face, mountFace) &&
        rangesOverlap(d.u_start, d.u_height, u, uHeight)
    );
    if (!conflict) return u;
  }
  return null;
}

export interface CascadeMove {
  id: number;
  u_start: number;
}

export type CascadeResult =
  | { ok: true; u_start: number; moves: CascadeMove[] }
  | { ok: false; u_start: number; reason: string };

/**
 * Place `moved` at `uStart`, pushing any same-face conflicting devices down so each
 * displaced device sits immediately below its blocker. Cascades until stable.
 */
export function computeCascadePlacement<T extends PlacedDeviceLike>(
  devices: T[],
  rackId: number,
  moved: T,
  uStart: number,
  rackHeight: number
): CascadeResult {
  const height = moved.u_height;
  if (uStart < 1 || uStart + height - 1 > rackHeight) {
    return { ok: false, u_start: uStart, reason: `Device must fit within U1–U${rackHeight}` };
  }
  const others = devices.filter(
    (d) => d.rack_id === rackId && d.id !== moved.id && d.u_start != null
  );
  const positions = new Map<number, number>();
  const byId = new Map<number, T>();
  for (const d of others) {
    positions.set(d.id, d.u_start as number);
    byId.set(d.id, d);
  }
  const fixedRange = { id: moved.id, u_start: uStart, u_height: height, mount_face: moved.mount_face };
  const queue: number[] = [moved.id];
  const queued = new Set<number>([moved.id]);
  let guard = 0;

  while (queue.length > 0) {
    if (++guard > 500) {
      return { ok: false, u_start: uStart, reason: 'Could not resolve rack shifts' };
    }
    const anchorId = queue.shift() as number;
    queued.delete(anchorId);
    let anchor = fixedRange;
    if (anchorId !== moved.id) {
      const d = byId.get(anchorId);
      const start = positions.get(anchorId);
      if (!d || start == null) continue;
      anchor = { id: d.id, u_start: start, u_height: d.u_height, mount_face: d.mount_face };
    }
    const conflicts = others
      .filter((d) => {
        if (d.id === anchor.id) return false;
        const start = positions.get(d.id);
        if (start == null) return false;
        return (
          facesOverlap(d.mount_face, anchor.mount_face) &&
          rangesOverlap(start, d.u_height, anchor.u_start, anchor.u_height)
        );
      })
      .sort((a, b) => {
        const sa = positions.get(a.id) ?? 0;
        const sb = positions.get(b.id) ?? 0;
        return sb - sa || b.u_height - a.u_height || a.id - b.id;
      });

    let cursorEnd = anchor.u_start - 1;
    for (const d of conflicts) {
      const newStart = cursorEnd - d.u_height + 1;
      if (newStart < 1) {
        return {
          ok: false,
          u_start: uStart,
          reason: `No space below U${uStart} for "${d.name}"; move it manually first`
        };
      }
      positions.set(d.id, newStart);
      if (!queued.has(d.id)) {
        queue.push(d.id);
        queued.add(d.id);
      }
      cursorEnd = newStart - 1;
    }
  }

  // Defensive sanity check: the resulting layout must have no same-face overlaps.
  const finalRanges = [
    fixedRange,
    ...others.map((d) => ({
      id: d.id,
      u_start: positions.get(d.id) as number,
      u_height: d.u_height,
      mount_face: d.mount_face
    }))
  ];
  for (let i = 0; i < finalRanges.length; i++) {
    for (let j = i + 1; j < finalRanges.length; j++) {
      const a = finalRanges[i];
      const b = finalRanges[j];
      if (
        facesOverlap(a.mount_face, b.mount_face) &&
        rangesOverlap(a.u_start, a.u_height, b.u_start, b.u_height)
      ) {
        const name = a.id === moved.id ? moved.name : byId.get(a.id)?.name ?? 'device';
        const otherName = b.id === moved.id ? moved.name : byId.get(b.id)?.name ?? 'device';
        return {
          ok: false,
          u_start: uStart,
          reason: `Shift would overlap "${name}" and "${otherName}"`
        };
      }
    }
  }

  const moves: CascadeMove[] = [];
  for (const d of others) {
    const newStart = positions.get(d.id) as number;
    if (newStart !== d.u_start) moves.push({ id: d.id, u_start: newStart });
  }
  return { ok: true, u_start: uStart, moves };
}
