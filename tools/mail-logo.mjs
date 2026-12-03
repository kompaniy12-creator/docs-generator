// node tools/mail-logo.mjs — makes supabase/functions/_shared/mail_logo.ts (the logo of the portal mails, mail_html.ts)
// from logo-kolor.png: transparent margins cut, flattened on white (no navy text on a dark transparent background),
// scaled to 240 px wide (shown at 120 px: sharp on retina), saved as an RGB PNG, base64 in a .ts constant —
// a .ts import is bundled with every function that uses it; no file is read at run time.
// It must stay small (< 30 kB, and under SKAN_OBRAZ_MIN of zadania/skany.ts: a reply quoting it is never a scan).
// No dependencies: a minimal PNG reader / writer for 8-bit RGB(A), non-interlaced.
import fs from "node:fs"; import zlib from "node:zlib";
const root = new URL("../", import.meta.url), src = new URL("logo-kolor.png", root), out = new URL("supabase/functions/_shared/mail_logo.ts", root), W = 240;
const b = fs.readFileSync(src); let p = 8, ihdr, idat = [];
while (p < b.length) { const len = b.readUInt32BE(p), type = b.toString("ascii", p + 4, p + 8), d = b.subarray(p + 8, p + 8 + len);
  if (type === "IHDR") ihdr = { w: d.readUInt32BE(0), h: d.readUInt32BE(4), bd: d[8], ct: d[9], il: d[12] };
  if (type === "IDAT") idat.push(d); p += 12 + len; }
const { w, h, bd, ct, il } = ihdr; if (bd !== 8 || il || ![2, 6].includes(ct)) throw new Error("unsupported " + JSON.stringify(ihdr));
const bpp = ct === 6 ? 4 : 3, raw = zlib.inflateSync(Buffer.concat(idat)), stride = w * bpp, px = Buffer.alloc(h * stride);
for (let y = 0; y < h; y++) { const f = raw[y * (stride + 1)], row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
  for (let x = 0; x < stride; x++) { const a = x >= bpp ? px[y * stride + x - bpp] : 0, up = y ? px[(y - 1) * stride + x] : 0, c = y && x >= bpp ? px[(y - 1) * stride + x - bpp] : 0;
    let v = row[x]; if (f === 1) v += a; else if (f === 2) v += up; else if (f === 3) v += (a + up) >> 1; else if (f === 4) { const pp = a + up - c, pa = Math.abs(pp - a), pb = Math.abs(pp - up), pc = Math.abs(pp - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? up : c; }
    px[y * stride + x] = v & 255; } }
// flatten on white (premultiplied), find bounding box of non-white
const rgb = new Float64Array(w * h * 3); let x0 = w, y0 = h, x1 = 0, y1 = 0;
for (let i = 0; i < w * h; i++) { const al = bpp === 4 ? px[i * 4 + 3] / 255 : 1;
  for (let k = 0; k < 3; k++) rgb[i * 3 + k] = px[i * bpp + k] * al + 255 * (1 - al);
  if (rgb[i * 3] < 245 || rgb[i * 3 + 1] < 245 || rgb[i * 3 + 2] < 245) { const x = i % w, y = (i / w) | 0; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); } }
const pad = 4; x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(w - 1, x1 + pad); y1 = Math.min(h - 1, y1 + pad);
const cw = x1 - x0 + 1, chh = y1 - y0 + 1, H = Math.round(chh * W / cw), sx = cw / W, sy = chh / H;
const o = Buffer.alloc(H * (W * 3 + 1));
for (let Y = 0; Y < H; Y++) { o[Y * (W * 3 + 1)] = 0; for (let X = 0; X < W; X++) { // area average
  const fx0 = x0 + X * sx, fx1 = fx0 + sx, fy0 = y0 + Y * sy, fy1 = fy0 + sy; const s = [0, 0, 0]; let ws = 0;
  for (let yy = Math.floor(fy0); yy < Math.ceil(fy1); yy++) { const wy = Math.min(fy1, yy + 1) - Math.max(fy0, yy);
    for (let xx = Math.floor(fx0); xx < Math.ceil(fx1); xx++) { const wx = Math.min(fx1, xx + 1) - Math.max(fx0, xx), wt = wx * wy, i = (yy * w + xx) * 3; for (let k = 0; k < 3; k++) s[k] += rgb[i + k] * wt; ws += wt; } }
  for (let k = 0; k < 3; k++) o[Y * (W * 3 + 1) + 1 + X * 3 + k] = Math.round(s[k] / ws); } }
// per-row filter choice
const S = W * 3, enc = Buffer.alloc(H * (S + 1));
for (let y = 0; y < H; y++) { const cur = o.subarray(y * (S + 1) + 1, (y + 1) * (S + 1)), prev = y ? o.subarray((y - 1) * (S + 1) + 1, y * (S + 1)) : Buffer.alloc(S);
  let best = null, bs = Infinity;
  for (let f = 0; f < 5; f++) { const r = Buffer.alloc(S + 1); r[0] = f; let sum = 0;
    for (let x = 0; x < S; x++) { const a = x >= 3 ? cur[x - 3] : 0, up = prev[x], c = x >= 3 ? prev[x - 3] : 0; let pr = 0;
      if (f === 1) pr = a; else if (f === 2) pr = up; else if (f === 3) pr = (a + up) >> 1; else if (f === 4) { const pp = a + up - c, pa = Math.abs(pp - a), pb = Math.abs(pp - up), pc = Math.abs(pp - c); pr = pa <= pb && pa <= pc ? a : pb <= pc ? up : c; }
      const v = (cur[x] - pr) & 255; r[x + 1] = v; sum += v < 128 ? v : 256 - v; }
    if (sum < bs) { bs = sum; best = r; } }
  best.copy(enc, y * (S + 1)); }
const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (buf) => { let c = 0xffffffff; for (const x of buf) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
const hd = Buffer.alloc(13); hd.writeUInt32BE(W, 0); hd.writeUInt32BE(H, 4); hd[8] = 8; hd[9] = 2;
const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", hd), chunk("IDAT", zlib.deflateSync(enc, { level: 9, memLevel: 9 })), chunk("IEND", Buffer.alloc(0))]);
const b64 = png.toString("base64").replace(/(.{100})/g, "$1\n");
fs.writeFileSync(out, `// Generated by tools/mail-logo.mjs from logo-kolor.png — do not edit by hand.
// The firm logo for the inline (CID) image of the portal mails: ${W}x${H} px RGB PNG on white, ${png.length} bytes.
export const LOGO_PX = { w: ${W}, h: ${H} };
export const LOGO_PNG_B64 = \`
${b64}\`;
`);
console.log("mail_logo.ts:", W, "x", H, png.length, "bytes");
