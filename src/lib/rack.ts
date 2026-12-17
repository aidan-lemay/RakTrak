export type MountFace = 'front' | 'rear' | 'both';

export interface PlacedDeviceLike {
  id: number;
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
