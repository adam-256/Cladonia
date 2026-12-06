import type { App } from './app';
import { carvedAt } from './scan/decode';

/**
 * The survey as a standard binary PLY point cloud: world-space positions,
 * natural colour, LiDAR intensity and the id of the sprite each dot belongs
 * to (0 = bare rock). Only dots that exist at the epoch being viewed.
 */
export function buildPly(app: App): { blob: Blob; count: number } {
  const ve = app.shownEpoch;
  let n = 0;
  for (const c of app.cloud.chunks) {
    if (c.epoch > ve) continue;
    for (let i = 0; i < c.n; i++) if (carvedAt(c.carved[i]) > ve) n++;
  }
  const header =
    'ply\nformat binary_little_endian 1.0\n' +
    `comment Genius Loci LiDAR survey, seed ${app.seed}, epoch ${ve}\n` +
    `element vertex ${n}\n` +
    'property float x\nproperty float y\nproperty float z\n' +
    'property uchar red\nproperty uchar green\nproperty uchar blue\nproperty uchar intensity\n' +
    'property uint sprite\nend_header\n';
  const head = new TextEncoder().encode(header);
  const buf = new ArrayBuffer(head.length + n * 20);
  new Uint8Array(buf).set(head);
  const dv = new DataView(buf);
  let o = head.length;
  for (const c of app.cloud.chunks) {
    if (c.epoch > ve) continue;
    for (let i = 0; i < c.n; i++) {
      if (carvedAt(c.carved[i]) <= ve) continue;
      dv.setFloat32(o, c.origin[0] + c.pos[i * 3], true);
      dv.setFloat32(o + 4, c.origin[1] + c.pos[i * 3 + 1], true);
      dv.setFloat32(o + 8, c.origin[2] + c.pos[i * 3 + 2], true);
      dv.setUint8(o + 12, c.nat[i * 4]);
      dv.setUint8(o + 13, c.nat[i * 4 + 1]);
      dv.setUint8(o + 14, c.nat[i * 4 + 2]);
      dv.setUint8(o + 15, c.nat[i * 4 + 3]);
      dv.setUint32(o + 16, c.org[i], true);
      o += 20;
    }
  }
  return { blob: new Blob([buf], { type: 'application/octet-stream' }), count: n };
}

export function download(blob: Blob, name: string): boolean {
  try {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return true;
  } catch {
    return false;
  }
}
