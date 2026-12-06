import { describe, expect, it } from 'vitest';
import { crc32, zipOne } from '../../src/export';

/** Read the one file back out of a zip made by zipOne. */
async function unzipOne(blob: Blob): Promise<{ name: string; data: Uint8Array; method: number; crc: number }> {
  const buf = new Uint8Array(await blob.arrayBuffer());
  const dv = new DataView(buf.buffer);
  // End of central directory, then the central entry it points to.
  const eocd = buf.length - 22;
  expect(dv.getUint32(eocd, true)).toBe(0x06054b50);
  const cd = dv.getUint32(eocd + 16, true);
  expect(dv.getUint32(cd, true)).toBe(0x02014b50);
  const method = dv.getUint16(cd + 10, true);
  const crc = dv.getUint32(cd + 16, true);
  const csize = dv.getUint32(cd + 20, true);
  const usize = dv.getUint32(cd + 24, true);
  const nlen = dv.getUint16(cd + 28, true);
  const off = dv.getUint32(cd + 42, true);
  expect(dv.getUint32(off, true)).toBe(0x04034b50);
  const name = new TextDecoder().decode(buf.subarray(off + 30, off + 30 + nlen));
  const body = buf.subarray(off + 30 + nlen, off + 30 + nlen + csize);
  let data = body;
  if (method === 8) {
    const ds = new DecompressionStream('deflate-raw');
    data = new Uint8Array(await new Response(new Blob([body]).stream().pipeThrough(ds)).arrayBuffer());
  }
  expect(data.length).toBe(usize);
  return { name, data, method, crc };
}

describe('export', () => {
  it('computes the standard CRC-32', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array(0))).toBe(0);
  });

  it('zips a point cloud that unzips to the same bytes', async () => {
    const data = new Uint8Array(50_000);
    for (let i = 0; i < data.length; i++) data[i] = (i * 7) % 13 === 0 ? i & 255 : 0;
    const z = await unzipOne(await zipOne('survey.ply', data, new Date(2026, 11, 6, 1, 2, 3)));
    expect(z.name).toBe('survey.ply');
    expect(z.method).toBe(8);
    expect(z.crc).toBe(crc32(data));
    expect(z.data).toEqual(data);
  });

  it('stores what will not compress', async () => {
    const data = new Uint8Array(4096);
    let x = 12345;
    for (let i = 0; i < data.length; i++) data[i] = (x = (x * 1103515245 + 12345) >>> 0) >>> 24;
    const z = await unzipOne(await zipOne('noise.ply', data));
    expect(z.method).toBe(0);
    expect(z.data).toEqual(data);
  });
});
