// Compile V5 brand icons and versioned launch lockups directly from the approved V2 SVGs.
// Uses Playwright Chromium from devDependencies (@playwright/test) — zero extra dependencies.
// Run from the repository root: node scripts/build-rextora-brand.mjs
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { chromium } from "@playwright/test";

const ROOT = process.cwd();
const BG_HEX = "#0a0f16";
const BG_RGB = [10, 15, 22];

const MARK_SRC = path.join(ROOT, "public/brand/rextora-v2-mark.svg");
const HORIZONTAL_SRC = path.join(ROOT, "public/brand/rextora-v2-horizontal.svg");

const markRaw = fs.readFileSync(MARK_SRC, "utf8");
const horizontalRaw = fs.readFileSync(HORIZONTAL_SRC, "utf8");

if (!markRaw.includes('id="symbol"') || !markRaw.includes('id="mint"')) {
  throw new Error("Approved mark SVG missing expected symbol/gradient definitions.");
}
if (!horizontalRaw.includes('id="symbol"') || !horizontalRaw.includes('id="wordmark"')) {
  throw new Error("Approved horizontal SVG missing expected symbol/wordmark definitions.");
}

// Extract exact approved defs + symbol path verbatim from rextora-v2-mark.svg.
const defsAndSymbol = markRaw.slice(markRaw.indexOf("  <defs>"), markRaw.indexOf("</svg>"));

const wrapSvg = (viewBox, inner, bgRect = false) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" role="img" aria-label="REXTORA">\n` +
  (bgRect ? `  <rect x="-100" y="-100" width="500" height="500" fill="${BG_HEX}"/>\n` : "") +
  `${inner}</svg>\n`;

// Standard square icon: approved 221x172.8 mint R mark centered at (150, 150) inside 300x300 viewBox.
// SVG favicon uses full-bleed dark #0a0f16 rounded-free square or transparent? Use #0a0f16 full-bleed
// so browser tabs on both light and dark UI chrome stay high-contrast and consistent with PNG/ICO.
const squareMarkSvg = wrapSvg("0 0 300 300", defsAndSymbol.replace("translate(-66 -42)", "translate(-66 21.6)"), true);

// Standard raster icon SVG (background rendered by HTML body #0a0f16 so PNG is 100% opaque).
const standardIconSvg = wrapSvg("0 0 300 300", defsAndSymbol.replace("translate(-66 -42)", "translate(-66 21.6)"), false);

// Maskable icon SVG: viewBox="-50 -50 400 400", mark centered at (150, 150).
// Farthest corner distance = sqrt(110.5^2 + 86.4^2) = 140.27 / 400 = 35.07% <= 40% W3C safe circle!
const maskableIconSvg = wrapSvg("-50 -50 400 400", defsAndSymbol.replace("translate(-66 -42)", "translate(-66 21.6)"), false);

function buildIco(frames) {
  // Genuine PNG-in-ICO container (supported by all modern browsers & Windows/macOS).
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: 1 = icon
  header.writeUInt16LE(frames.length, 4);

  const entries = [];
  let offset = 6 + frames.length * 16;
  for (const frame of frames) {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(frame.size >= 256 ? 0 : frame.size, 0);
    entry.writeUInt8(frame.size >= 256 ? 0 : frame.size, 1);
    entry.writeUInt8(0, 2); // color palette
    entry.writeUInt8(0, 3); // reserved
    entry.writeUInt16LE(1, 4); // planes
    entry.writeUInt16LE(32, 6); // bpp
    entry.writeUInt32LE(frame.data.length, 8);
    entry.writeUInt32LE(offset, 12);
    entries.push(entry);
    offset += frame.data.length;
  }
  return Buffer.concat([header, ...entries, ...frames.map((f) => f.data)]);
}

function writeFileEnsure(rel, content) {
  const abs = path.join(ROOT, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
}

function decodePngRgba(buf) {
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const colorType = buf[25];
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (!bpp) throw new Error(`Unsupported PNG colorType: ${colorType}`);
  const idat = [];
  let off = 8;
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.subarray(off + 4, off + 8).toString("ascii");
    if (type === "IDAT") idat.push(buf.subarray(off + 8, off + 8 + len));
    if (type === "IEND") break;
    off += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const out = Buffer.alloc(height * stride);
  let src = 0;
  let dst = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[src++];
    for (let i = 0; i < stride; i += 1) {
      const v = raw[src + i];
      const a = i >= bpp ? out[dst + i - bpp] : 0;
      const b = y > 0 ? out[dst + i - stride] : 0;
      const c = y > 0 && i >= bpp ? out[dst + i - stride - bpp] : 0;
      let val = v;
      if (filter === 1) val = (v + a) & 255;
      else if (filter === 2) val = (v + b) & 255;
      else if (filter === 3) val = (v + Math.floor((a + b) / 2)) & 255;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        val = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
      }
      out[dst + i] = val;
    }
    src += stride;
    dst += stride;
  }
  return { width, height, bpp, data: out };
}

function measureMaskableSafeZone(pngBuf) {
  const { width, height, bpp, data } = decodePngRgba(pngBuf);
  const cx = width / 2;
  const cy = height / 2;
  let maxRadius = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * bpp;
      const dr = Math.abs(data[idx] - BG_RGB[0]);
      const dg = Math.abs(data[idx + 1] - BG_RGB[1]);
      const db = Math.abs(data[idx + 2] - BG_RGB[2]);
      if (dr + dg + db > 12) {
        const r = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        if (r > maxRadius) maxRadius = r;
      }
    }
  }
  return { width, height, maxRadiusPx: maxRadius, maxRadiusRatio: maxRadius / width };
}

async function renderSvgToPng(page, svgMarkup, size) {
  await page.setViewportSize({ width: size, height: size });
  const sizedSvg = svgMarkup.replace(
    "<svg ",
    `<svg width="${size}" height="${size}" style="display:block;width:${size}px;height:${size}px" `,
  );
  await page.setContent(
    `<!doctype html><html><head><style>*{margin:0;padding:0;box-sizing:border-box}html,body{width:${size}px;height:${size}px;background:${BG_HEX};overflow:hidden}</style></head><body>${sizedSvg}</body></html>`,
    { waitUntil: "load" },
  );
  return await page.screenshot({ type: "png", omitBackground: false });
}

async function main() {
  // 1. Write versioned SVG files (originals remain byte-unchanged)
  writeFileEnsure("public/brand/rextora-v2-horizontal-v5.svg", horizontalRaw);
  writeFileEnsure("public/brand/rextora-v2-mark-v5.svg", squareMarkSvg);

  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ deviceScaleFactor: 1 });
    const page = await context.newPage();

    // 2. Render exact square PNGs directly from approved vector source
    const png16 = await renderSvgToPng(page, standardIconSvg, 16);
    const png32 = await renderSvgToPng(page, standardIconSvg, 32);
    const png48 = await renderSvgToPng(page, standardIconSvg, 48);
    const png180 = await renderSvgToPng(page, standardIconSvg, 180);
    const png192 = await renderSvgToPng(page, standardIconSvg, 192);
    const png512 = await renderSvgToPng(page, standardIconSvg, 512);
    const png1024 = await renderSvgToPng(page, standardIconSvg, 1024);
    const pngMask512 = await renderSvgToPng(page, maskableIconSvg, 512);

    const icoBuf = buildIco([
      { size: 16, data: png16 },
      { size: 32, data: png32 },
      { size: 48, data: png48 },
    ]);

    // 3. Write V5 versioned assets
    const outputs = [
      ["public/icons/favicon-16-v5.png", png16],
      ["public/icons/favicon-32-v5.png", png32],
      ["public/icons/apple-touch-icon-180-v5.png", png180],
      ["public/icons/icon-192-v5.png", png192],
      ["public/icons/icon-512-v5.png", png512],
      ["public/icons/icon-1024-v5.png", png1024],
      ["public/icons/icon-512-maskable-v5.png", pngMask512],
      ["public/icons/favicon-v5.ico", icoBuf],
      // Backward-compatible root static URLs serving V5 bytes (no duplicate app/ head tags)
      ["public/favicon.ico", icoBuf],
      ["public/icon.png", png192],
      ["public/apple-icon.png", png180],
      ["public/icon.svg", Buffer.from(squareMarkSvg, "utf8")],
    ];
    for (const [rel, buf] of outputs) writeFileEnsure(rel, buf);

    // 4. Verify maskable safe zone mathematically
    const safeZone = measureMaskableSafeZone(pngMask512);
    if (safeZone.maxRadiusRatio > 0.4) {
      throw new Error(`Maskable safe zone exceeded: ${(safeZone.maxRadiusRatio * 100).toFixed(2)}% > 40%`);
    }

    const summary = outputs.map(([rel, buf]) => ({
      path: rel,
      bytes: buf.length,
      sha256: crypto.createHash("sha256").update(buf).digest("hex"),
    }));
    console.log(JSON.stringify({ bgHex: BG_HEX, maskableSafeZone: safeZone, assets: summary }, null, 2));

    await context.close();
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
