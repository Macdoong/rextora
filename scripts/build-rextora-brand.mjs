// Compile V6 brand icons and browser favicons directly from the approved V2 vector mark.
// Preserves all historical V2/V3/V4/V5 assets and the approved horizontal SVG unchanged.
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
// With translate(-66 21.6), the approved 221x172.8 mint R mark spans x:[39.5,260.5], y:[63.6,236.4]
// with geometric bounding-box center at (150, 150).
const defsAndSymbol = markRaw
  .slice(markRaw.indexOf("  <defs>"), markRaw.indexOf("</svg>"))
  .replace("translate(-66 -42)", "translate(-66 21.6)");

const wrapSvg = (viewBox, inner, bgRect = false) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" role="img" aria-label="REXTORA">\n` +
  (bgRect ? `  <rect x="-200" y="-200" width="700" height="700" fill="${BG_HEX}"/>\n` : "") +
  `${inner}</svg>\n`;

// V6 geometry (derived directly from approved 221x172.8 mark, aspect ratio preserved exactly):
// - Standard icons & favicons: +10.29% scale vs V5 (viewBox 300 -> 272).
//   Optical shift ox=+3.0, oy=+2.5 counteracts the heavy left stem and full-width top bar
//   of the asymmetric R mark while preserving comfortable breathing room on the right tip
//   inside rounded Apple Touch Icon and desktop/mobile icon masks.
//   viewBox = (14 - 3.0, 14 - 2.5, 272, 272) = "11 11.5 272 272".
const STANDARD_VIEWBOX = "11 11.5 272 272";

// - Maskable icon (Android adaptive icon / PWA maskable): +9.29% scale vs V5 (viewBox 400 -> 366).
//   Optical shift ox=+2.0, oy=+2.0 -> viewBox = (-33 - 2.0, -33 - 2.0, 366, 366) = "-35 -35 366 366".
//   Worst-case vertex (260.5, 236.4) distance from canvas center (148, 148) is 143.08 / 366 = 39.09% <= 40%.
const MASKABLE_VIEWBOX = "-35 -35 366 366";

// Full-bleed dark SVG favicon so browser tabs on both light and dark chrome stay high-contrast.
const squareMarkV6Svg = wrapSvg(STANDARD_VIEWBOX, defsAndSymbol, true);

// Standard raster icon SVG (background rendered by HTML body #0a0f16 so PNG is 100% opaque).
const standardIconV6Svg = wrapSvg(STANDARD_VIEWBOX, defsAndSymbol, false);

// Maskable raster icon SVG (full-bleed #0a0f16 background with mark strictly inside W3C 40% safe circle).
const maskableIconV6Svg = wrapSvg(MASKABLE_VIEWBOX, defsAndSymbol, false);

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

function measurePngMetrics(pngBuf) {
  const { width, height, bpp, data } = decodePngRgba(pngBuf);
  const cx = width / 2;
  const cy = height / 2;
  const cx0 = (width - 1) / 2;
  const cy0 = (height - 1) / 2;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let maxRadius = 0;
  let sumX = 0;
  let sumY = 0;
  let weightSum = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * bpp;
      const dr = Math.abs(data[idx] - BG_RGB[0]);
      const dg = Math.abs(data[idx + 1] - BG_RGB[1]);
      const db = Math.abs(data[idx + 2] - BG_RGB[2]);
      const diff = dr + dg + db;
      if (diff > 12) {
        const r = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        if (r > maxRadius) maxRadius = r;
      }
      const weight = Math.max(dr, dg, db) / 255;
      if (weight > 0.08) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        sumX += x * weight;
        sumY += y * weight;
        weightSum += weight;
      }
    }
  }
  const artW = maxX >= minX ? maxX - minX + 1 : 0;
  const artH = maxY >= minY ? maxY - minY + 1 : 0;
  return {
    width,
    height,
    bounds: { minX, minY, maxX, maxY },
    artWidth: artW,
    artHeight: artH,
    margins: {
      left: minX,
      right: width - 1 - maxX,
      top: minY,
      bottom: height - 1 - maxY,
    },
    bboxCenter: { x: (minX + maxX) / 2, y: (minY + maxY) / 2 },
    opticalCenter: {
      x: weightSum ? Number((sumX / weightSum).toFixed(2)) : 0,
      y: weightSum ? Number((sumY / weightSum).toFixed(2)) : 0,
    },
    opticalOffsetPct: {
      x: weightSum ? Number((((sumX / weightSum - cx0) / width) * 100).toFixed(2)) : 0,
      y: weightSum ? Number((((sumY / weightSum - cy0) / height) * 100).toFixed(2)) : 0,
    },
    aspectRatio: artH ? Number((artW / artH).toFixed(4)) : 0,
    maxRadiusPx: Number(maxRadius.toFixed(2)),
    maxRadiusRatio: Number((maxRadius / width).toFixed(4)),
  };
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
  // 1. Write V6 versioned SVG mark (original V2 SVGs & V5 horizontal SVG remain byte-unchanged)
  writeFileEnsure("public/brand/rextora-v2-mark-v6.svg", squareMarkV6Svg);

  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ deviceScaleFactor: 1 });
    const page = await context.newPage();

    // 2. Render exact square PNGs directly from approved vector source
    const png16 = await renderSvgToPng(page, standardIconV6Svg, 16);
    const png32 = await renderSvgToPng(page, standardIconV6Svg, 32);
    const png48 = await renderSvgToPng(page, standardIconV6Svg, 48);
    const png180 = await renderSvgToPng(page, standardIconV6Svg, 180);
    const png192 = await renderSvgToPng(page, standardIconV6Svg, 192);
    const png512 = await renderSvgToPng(page, standardIconV6Svg, 512);
    const png1024 = await renderSvgToPng(page, standardIconV6Svg, 1024);
    const pngMask512 = await renderSvgToPng(page, maskableIconV6Svg, 512);

    const icoBuf = buildIco([
      { size: 16, data: png16 },
      { size: 32, data: png32 },
      { size: 48, data: png48 },
    ]);

    // 3. Write V6 versioned assets (V5 assets remain intact for backward compatibility)
    const outputs = [
      ["public/icons/favicon-16-v6.png", png16],
      ["public/icons/favicon-32-v6.png", png32],
      ["public/icons/apple-touch-icon-180-v6.png", png180],
      ["public/icons/icon-192-v6.png", png192],
      ["public/icons/icon-512-v6.png", png512],
      ["public/icons/icon-1024-v6.png", png1024],
      ["public/icons/icon-512-maskable-v6.png", pngMask512],
      ["public/icons/favicon-v6.ico", icoBuf],
      // Backward-compatible root static URLs updated to V6 bytes
      ["public/favicon.ico", icoBuf],
      ["public/icon.png", png192],
      ["public/apple-icon.png", png180],
      ["public/icon.svg", Buffer.from(squareMarkV6Svg, "utf8")],
    ];
    for (const [rel, buf] of outputs) writeFileEnsure(rel, buf);

    // 4. Verify maskable safe zone mathematically
    const maskMetrics = measurePngMetrics(pngMask512);
    if (maskMetrics.maxRadiusRatio > 0.4) {
      throw new Error(
        `Maskable safe zone exceeded: ${(maskMetrics.maxRadiusRatio * 100).toFixed(2)}% > 40%`,
      );
    }

    const stdMetrics = measurePngMetrics(png512);
    const summary = outputs.map(([rel, buf]) => ({
      path: rel,
      bytes: buf.length,
      sha256: crypto.createHash("sha256").update(buf).digest("hex"),
    }));
    console.log(
      JSON.stringify(
        {
          version: "v6",
          bgHex: BG_HEX,
          standardViewBox: STANDARD_VIEWBOX,
          maskableViewBox: MASKABLE_VIEWBOX,
          standard512Metrics: stdMetrics,
          maskable512Metrics: maskMetrics,
          assets: summary,
        },
        null,
        2,
      ),
    );

    await context.close();
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
