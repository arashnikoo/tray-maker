// files.js: STL and zip writers, and saving a file to the person's computer.

// Binary STL of one piece, moved so its lowest corner sits at 0,0,0 (ready for the slicer).
export function stlBlob(piece) {
  const { positions: p, indices: ix, numProp: np, min } = piece;
  const n = ix.length / 3, buf = new ArrayBuffer(84 + n * 50), dv = new DataView(buf);
  dv.setUint32(80, n, true);
  const a = [0, 0, 0], b = [0, 0, 0], c = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    for (const [t, k] of [[a, 0], [b, 1], [c, 2]]) { const v = ix[i * 3 + k] * np; t[0] = p[v] - min[0]; t[1] = p[v + 1] - min[1]; t[2] = p[v + 2] - min[2]; }
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; const l = Math.hypot(nx, ny, nz) || 1;
    let o = 84 + i * 50;
    for (const v of [nx / l, ny / l, nz / l, ...a, ...b, ...c]) { dv.setFloat32(o, v, true); o += 4; }
  }
  return new Blob([buf], { type: 'model/stl' });
}

let crcTable = null;
function crc32(u8) {
  if (!crcTable) { crcTable = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c >>> 0; } }
  let c = 0xffffffff; for (let i = 0; i < u8.length; i++) c = crcTable[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0;
}
// Plain (uncompressed) zip. files = [{name, blob}]
export async function zipBlob(files) {
  const enc = new TextEncoder(), parts = [], central = []; let off = 0;
  for (const f of files) {
    const data = new Uint8Array(await f.blob.arrayBuffer()), name = enc.encode(f.name), crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(8, 0, true); h.setUint32(14, crc, true);
    h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, name.length, true);
    parts.push(h.buffer, name, data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint32(16, crc, true);
    c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, name.length, true); c.setUint32(42, off, true);
    central.push(c.buffer, name); off += 30 + name.length + data.length;
  }
  const size = central.reduce((s, x) => s + (x.byteLength ?? x.length), 0), e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, size, true); e.setUint32(16, off, true);
  return new Blob([...parts, ...central, e.buffer], { type: 'application/zip' });
}

// Inside a Claude artifact a page may only save files through the "downloads" capability; anywhere else a normal download link works.
const cap = window.claude?.use ? Promise.resolve(window.claude.use('downloads')).catch(() => null) : Promise.resolve(null);
const hosted = !!window.claude?.use;
export async function saveFile(filename, blob) {
  if (hosted) {
    const dl = await Promise.race([cap, new Promise((r) => setTimeout(() => r(null), 8000))]);
    if (!dl) throw new Error('This view cannot save files. Open tray-maker.html in a browser instead.');
    try { await dl.save({ filename, data: blob }); } catch (err) {
      const code = err && err.code;
      throw new Error(code === 'declined' ? 'Save cancelled.' : code === 'rate_limited' ? 'Another save is still waiting for your answer. Finish it, then try again.'
        : `The file could not be saved in this view (${code || 'unavailable'}). Open tray-maker.html in a browser instead.`);
    }
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
