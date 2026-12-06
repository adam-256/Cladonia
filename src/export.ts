import type { App } from './app';
import { carvedAt } from './scan/decode';

/**
 * The survey as a standard binary PLY point cloud: world-space positions,
 * natural colour, LiDAR intensity and the id of the sprite each dot belongs
 * to (0 = bare rock). Only dots that exist at the epoch being viewed.
 */
export function buildPly(app: App): { bytes: Uint8Array; count: number } {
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
  return { bytes: new Uint8Array(buf), count: n };
}

let crcTable: Uint32Array | null = null;

/** CRC-32 (IEEE), as zip requires. */
export function crc32(data: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  const t = crcTable;
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = t[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function deflateRaw(data: Uint8Array): Promise<Uint8Array | null> {
  try {
    if (typeof CompressionStream === 'undefined') return null;
    const cs = new CompressionStream('deflate-raw');
    const out = new Response(new Blob([data as BlobPart]).stream().pipeThrough(cs)).arrayBuffer();
    return new Uint8Array(await out);
  } catch {
    return null; // this browser cannot deflate: store instead
  }
}

/**
 * One file in a standard zip archive: deflated where the browser can,
 * stored otherwise. Point clouds travel well zipped, and some hosts only
 * hand out files of familiar types.
 */
export async function zipOne(name: string, data: Uint8Array, when = new Date()): Promise<Blob> {
  const packed = await deflateRaw(data);
  const deflated = !!packed && packed.length < data.length;
  const body = deflated ? packed! : data;
  const method = deflated ? 8 : 0;
  const crc = crc32(data);
  const nm = new TextEncoder().encode(name);
  const time = (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1);
  const date = ((Math.max(1980, when.getFullYear()) - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();

  const local = new DataView(new ArrayBuffer(30));
  local.setUint32(0, 0x04034b50, true);
  local.setUint16(4, 20, true);
  local.setUint16(6, 0x0800, true); // names are UTF-8
  local.setUint16(8, method, true);
  local.setUint16(10, time, true);
  local.setUint16(12, date, true);
  local.setUint32(14, crc, true);
  local.setUint32(18, body.length, true);
  local.setUint32(22, data.length, true);
  local.setUint16(26, nm.length, true);
  local.setUint16(28, 0, true);

  const central = new DataView(new ArrayBuffer(46));
  central.setUint32(0, 0x02014b50, true);
  central.setUint16(4, 20, true);
  central.setUint16(6, 20, true);
  central.setUint16(8, 0x0800, true);
  central.setUint16(10, method, true);
  central.setUint16(12, time, true);
  central.setUint16(14, date, true);
  central.setUint32(16, crc, true);
  central.setUint32(20, body.length, true);
  central.setUint32(24, data.length, true);
  central.setUint16(28, nm.length, true);
  // extra, comment, disk, internal and external attributes: 0; local header at offset 0

  const cdOffset = 30 + nm.length + body.length;
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, 1, true);
  end.setUint16(10, 1, true);
  end.setUint32(12, 46 + nm.length, true);
  end.setUint32(16, cdOffset, true);

  return new Blob([local, nm as BlobPart, body as BlobPart, central, nm as BlobPart, end], { type: 'application/zip' });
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
