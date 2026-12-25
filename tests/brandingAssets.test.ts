import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import manifest from "../app/manifest";
import { isPublicPath } from "../proxy";

const root = path.join(process.cwd());
const SOCIAL_PREVIEW = "public/brand/rextora-share-1200x630-v2.png";
const FULL_LOGO_V2 = "/brand/rextora-v2-horizontal.svg";
const FULL_LOGO_V5 = "/brand/rextora-v2-horizontal-v5.svg";
const MARK = "/brand/rextora-v2-mark.svg";
const MARK_V5 = "/brand/rextora-v2-mark-v5.svg";
const MARK_V6 = "/brand/rextora-v2-mark-v6.svg";
const LAUNCHER_ASSETS = [
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-192-v2.png",
  "/icons/icon-512-v2.png",
  "/icons/icon-192-v3.png",
  "/icons/icon-512-v3.png",
  "/icons/icon-192-v4.png",
  "/icons/icon-512-v4.png",
  "/icon.png",
];

function pngSize(relative: string) {
  const buf = fs.readFileSync(path.join(root, relative));
  expect(buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe(true);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), bytes: buf.byteLength, colorType: buf[25] };
}

function decodePng(relative: string) {
  const buf = fs.readFileSync(path.join(root, relative));
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const colorType = buf[25];
  const bytesPerPixel = colorType === 6 ? 4 : 3;
  const chunks: Buffer[] = [];
  let offset = 8;
  while (offset < buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString("ascii");
    const data = buf.subarray(offset + 8, offset + 8 + len);
    if (type === "IDAT") chunks.push(data);
    if (type === "IEND") break;
    offset += 12 + len;
  }
  const inflated = zlib.inflateSync(Buffer.concat(chunks));
  const stride = width * bytesPerPixel;
  const out = Buffer.alloc(height * stride);
  let src = 0;
  let dst = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = inflated[src];
    src += 1;
    for (let i = 0; i < stride; i += 1) {
      const raw = inflated[src + i];
      const a = i >= bytesPerPixel ? out[dst + i - bytesPerPixel] : 0;
      const b = y > 0 ? out[dst + i - stride] : 0;
      const c = y > 0 && i >= bytesPerPixel ? out[dst + i - stride - bytesPerPixel] : 0;
      let value = raw;
      if (filter === 1) value = (raw + a) & 255;
      else if (filter === 2) value = (raw + b) & 255;
      else if (filter === 3) value = (raw + Math.floor((a + b) / 2)) & 255;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        value = (raw + pr) & 255;
      }
      out[dst + i] = value;
    }
    src += stride;
    dst += stride;
  }
  return { width, height, bytesPerPixel, data: out };
}

function measureIcon(relative: string, bg: [number, number, number] = [10, 15, 22]) {
  const { width, height, bytesPerPixel, data } = decodePng(relative);
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let sumX = 0;
  let sumY = 0;
  let weightSum = 0;
  let purplePixels = 0;
  let mintPixels = 0;
  const cx0 = (width - 1) / 2;
  const cy0 = (height - 1) / 2;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * bytesPerPixel;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const weight = Math.max(Math.abs(r - bg[0]), Math.abs(g - bg[1]), Math.abs(b - bg[2])) / 255;
      if (weight > 0.08) {
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
        sumX += x * weight;
        sumY += y * weight;
        weightSum += weight;
        if (g > r + 25 && g > 120) mintPixels += 1;
        if (r > g + 20 && b > g + 20) purplePixels += 1;
      }
    }
  }
  const artWidth = maxX - minX + 1;
  const artHeight = maxY - minY + 1;
  const opticalX = sumX / weightSum;
  const opticalY = sumY / weightSum;
  return {
    width,
    height,
    artWidth,
    artHeight,
    aspectRatio: artWidth / artHeight,
    widthRatio: artWidth / width,
    heightRatio: artHeight / height,
    margins: { left: minX, right: width - 1 - maxX, top: minY, bottom: height - 1 - maxY },
    opticalOffsetPctX: ((opticalX - cx0) / width) * 100,
    opticalOffsetPctY: ((opticalY - cy0) / height) * 100,
    mintPixels,
    purplePixels,
  };
}

function occupancy(relative: string) {
  const png = decodePng(relative);
  const { width, height, bytesPerPixel, data } = png;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * bytesPerPixel;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const a = bytesPerPixel === 4 ? data[i + 3] : 255;
      if (a < 20) continue;
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);
      if (chroma > 40 && Math.max(r, g, b) > 80) {
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }
    }
  }
  return {
    widthRatio: (maxX - minX + 1) / width,
    heightRatio: (maxY - minY + 1) / height,
    box: { minX, minY, maxX, maxY },
  };
}

function topRowsAreNavy(relative: string, rows = 8) {
  const png = decodePng(relative);
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < png.width; x += 1) {
      const i = (y * png.width + x) * png.bytesPerPixel;
      if (png.data[i] !== 10 || png.data[i + 1] !== 15 || png.data[i + 2] !== 22) {
        return false;
      }
    }
  }
  return true;
}

function maxRadiusFromCenter(relative: string, bg: [number, number, number]) {
  const png = decodePng(relative);
  const cx = png.width / 2;
  const cy = png.height / 2;
  let maxR = 0;
  for (let y = 0; y < png.height; y += 1) {
    for (let x = 0; x < png.width; x += 1) {
      const i = (y * png.width + x) * png.bytesPerPixel;
      const diff =
        Math.abs(png.data[i] - bg[0]) +
        Math.abs(png.data[i + 1] - bg[1]) +
        Math.abs(png.data[i + 2] - bg[2]);
      if (diff > 12) {
        const r = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        if (r > maxR) maxR = r;
      }
    }
  }
  return maxR / png.width;
}

function parseIcoSizes(relative: string): number[] {
  const buf = fs.readFileSync(path.join(root, relative));
  expect(buf.readUInt16LE(0)).toBe(0);
  expect(buf.readUInt16LE(2)).toBe(1);
  const count = buf.readUInt16LE(4);
  const sizes: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const off = 6 + i * 16;
    const w = buf.readUInt8(off) || 256;
    const h = buf.readUInt8(off + 1) || 256;
    expect(w).toBe(h);
    sizes.push(w);
  }
  return sizes;
}

function read(relative: string) {
  return fs.readFileSync(path.join(root, relative), "utf8");
}

describe("approved Rextora brand assets", () => {
  it("keeps canonical Full Color (Main) logo and Main Icon", () => {
    const logo = path.join(root, "public/brand/rextora-logo-main.png");
    const transparent = path.join(root, "public/brand/rextora-logo-main-transparent.png");
    const icon = path.join(root, "public/brand/rextora-icon-main.png");
    expect(fs.existsSync(logo)).toBe(true);
    expect(fs.existsSync(transparent)).toBe(true);
    expect(fs.existsSync(icon)).toBe(true);
    expect(fs.statSync(logo).size).toBeGreaterThan(1000);
    expect(fs.statSync(transparent).size).toBeGreaterThan(1000);
    expect(fs.statSync(icon).size).toBeGreaterThan(500);
  });

  it("exposes V6 optically centered, enlarged vector-derived icons with opaque #0a0f16 background and multi-res ICO", () => {
    const v6Pngs: Array<[string, number]> = [
      ["public/icons/favicon-16-v6.png", 16],
      ["public/icons/favicon-32-v6.png", 32],
      ["public/icons/apple-touch-icon-180-v6.png", 180],
      ["public/icons/icon-192-v6.png", 192],
      ["public/icons/icon-512-v6.png", 512],
      ["public/icons/icon-1024-v6.png", 1024],
      ["public/icons/icon-512-maskable-v6.png", 512],
    ];
    for (const [rel, size] of v6Pngs) {
      expect(pngSize(rel)).toMatchObject({ width: size, height: size });
      const m = measureIcon(rel);
      expect(m.mintPixels, rel).toBeGreaterThan(0);
      expect(m.purplePixels, rel).toBe(0);
    }

    expect(topRowsAreNavy("public/icons/icon-192-v6.png")).toBe(true);
    expect(topRowsAreNavy("public/icons/icon-512-v6.png")).toBe(true);
    expect(topRowsAreNavy("public/icons/icon-1024-v6.png")).toBe(true);
    expect(topRowsAreNavy("public/icons/icon-512-maskable-v6.png")).toBe(true);
    expect(topRowsAreNavy("public/icons/apple-touch-icon-180-v6.png")).toBe(true);

    // Approved mark aspect ratio (221 / 172.8 = 1.2789), ~10% enlargement vs V5, improved optical centering.
    const stdV5 = measureIcon("public/icons/icon-512-v5.png");
    const stdV6 = measureIcon("public/icons/icon-512-v6.png");
    expect(stdV6.aspectRatio).toBeCloseTo(221 / 172.8, 2);
    expect(stdV6.artWidth / stdV5.artWidth).toBeGreaterThan(1.08);
    expect(stdV6.artWidth / stdV5.artWidth).toBeLessThan(1.13);
    expect(Math.abs(stdV6.opticalOffsetPctX)).toBeLessThan(Math.abs(stdV5.opticalOffsetPctX));
    expect(Math.abs(stdV6.opticalOffsetPctY)).toBeLessThan(Math.abs(stdV5.opticalOffsetPctY));
    expect(stdV6.margins.left).toBeGreaterThan(30);
    expect(stdV6.margins.right).toBeGreaterThan(30);
    expect(stdV6.margins.top).toBeGreaterThan(50);
    expect(stdV6.margins.bottom).toBeGreaterThan(50);

    // Maskable V6 icon: ~9% enlargement vs V5, improved optical centering, strictly within W3C 40% safe circle.
    const maskV5 = measureIcon("public/icons/icon-512-maskable-v5.png");
    const maskV6 = measureIcon("public/icons/icon-512-maskable-v6.png");
    expect(maskV6.aspectRatio).toBeCloseTo(221 / 172.8, 2);
    expect(maskV6.artWidth / maskV5.artWidth).toBeGreaterThan(1.07);
    expect(maskV6.artWidth / maskV5.artWidth).toBeLessThan(1.12);
    expect(Math.abs(maskV6.opticalOffsetPctX)).toBeLessThan(Math.abs(maskV5.opticalOffsetPctX));
    expect(Math.abs(maskV6.opticalOffsetPctY)).toBeLessThan(Math.abs(maskV5.opticalOffsetPctY));
    expect(maxRadiusFromCenter("public/icons/icon-512-maskable-v6.png", [10, 15, 22])).toBeLessThanOrEqual(0.4);

    // Valid multi-resolution ICO (16x16, 32x32, 48x48) at both versioned and root paths.
    expect(parseIcoSizes("public/icons/favicon-v6.ico")).toEqual([16, 32, 48]);
    expect(parseIcoSizes("public/favicon.ico")).toEqual([16, 32, 48]);
    expect(fs.readFileSync(path.join(root, "public/favicon.ico")).equals(
      fs.readFileSync(path.join(root, "public/icons/favicon-v6.ico")),
    )).toBe(true);

    // Backward-compatible root static copies match V6 assets exactly.
    expect(fs.readFileSync(path.join(root, "public/icon.png")).equals(
      fs.readFileSync(path.join(root, "public/icons/icon-192-v6.png")),
    )).toBe(true);
    expect(fs.readFileSync(path.join(root, "public/apple-icon.png")).equals(
      fs.readFileSync(path.join(root, "public/icons/apple-touch-icon-180-v6.png")),
    )).toBe(true);
    expect(fs.readFileSync(path.join(root, "public/icon.svg")).equals(
      fs.readFileSync(path.join(root, "public/brand/rextora-v2-mark-v6.svg")),
    )).toBe(true);

    // No conflicting Next.js file-based icon duplicates inside app/.
    expect(fs.existsSync(path.join(root, "app/favicon.ico"))).toBe(false);
    expect(fs.existsSync(path.join(root, "app/icon.png"))).toBe(false);
    expect(fs.existsSync(path.join(root, "app/icon.svg"))).toBe(false);
    expect(fs.existsSync(path.join(root, "app/apple-icon.png"))).toBe(false);
  });

  it("manifest preserves PWA identity and references only V6 icon assets", () => {
    const data = manifest();
    expect(data.name).toBe("Rextora");
    expect(data.short_name).toBe("Rextora");
    expect(data.display).toBe("standalone");
    expect(data.start_url).toBe("/");
    expect(data.background_color).toBe("#0a0f16");
    expect(data.theme_color).toBe("#0a0f16");

    const icons = data.icons ?? [];
    const srcs = icons.map((icon) => icon.src);
    expect(srcs).toEqual([
      "/icons/icon-192-v6.png",
      "/icons/icon-512-v6.png",
      "/icons/icon-1024-v6.png",
      "/icons/icon-512-maskable-v6.png",
    ]);
    for (const obsolete of ["-v2", "-v3", "-v4", "-v5"]) {
      expect(srcs.some((s) => s.includes(obsolete))).toBe(false);
    }
    for (const icon of icons) {
      const file = path.join(root, "public", icon.src.replace(/^\//, ""));
      expect(fs.existsSync(file), icon.src).toBe(true);
      expect(fs.statSync(file).size).toBeGreaterThan(400);
    }
    const maskable = icons.filter((icon) => icon.purpose === "maskable");
    expect(maskable).toHaveLength(1);
    expect(maskable[0]?.src).toBe("/icons/icon-512-maskable-v6.png");
    expect(maskable[0]?.sizes).toBe("512x512");
    expect(icons.filter((icon) => icon.purpose === "any")).toHaveLength(3);
  });

  it("retains historical V2/V3/V4/V5 icon files for backward compatibility", () => {
    for (const relative of [
      "public/icons/icon-192-v3.png",
      "public/icons/icon-512-v3.png",
      "public/icons/icon-512-maskable-v3.png",
      "public/icons/icon-192-v4.png",
      "public/icons/icon-512-v4.png",
      "public/icons/icon-512-maskable-v4.png",
      "public/icons/icon-192-v5.png",
      "public/icons/icon-512-v5.png",
      "public/icons/icon-1024-v5.png",
      "public/icons/icon-512-maskable-v5.png",
      "public/icons/apple-touch-icon-180-v5.png",
      "public/icons/favicon-16-v5.png",
      "public/icons/favicon-32-v5.png",
      "public/icons/favicon-v5.ico",
      "public/brand/rextora-mark-v3.png",
      "public/brand/rextora-v2-mark-v5.svg",
      "public/brand/rextora-v2-horizontal-v5.svg",
    ]) {
      expect(fs.existsSync(path.join(root, relative)), relative).toBe(true);
    }
    const v2 = occupancy("public/icons/icon-512-v2.png");
    const v3 = occupancy("public/icons/icon-512-v3.png");
    expect(v3.widthRatio).toBeLessThan(v2.widthRatio);
  });

  it("brand assets and app icons are public without changing page auth", () => {
    expect(isPublicPath("/brand/rextora-logo-main.png")).toBe(true);
    expect(isPublicPath("/brand/rextora-logo-main-transparent.png")).toBe(true);
    expect(isPublicPath("/brand/rextora-icon-main.png")).toBe(true);
    expect(isPublicPath("/brand/rextora-mark-v3.png")).toBe(true);
    expect(isPublicPath("/brand/rextora-share-1200x630-v2.png")).toBe(true);
    expect(isPublicPath(FULL_LOGO_V5)).toBe(true);
    expect(isPublicPath(MARK_V5)).toBe(true);
    expect(isPublicPath(MARK_V6)).toBe(true);
    expect(isPublicPath("/icons/icon-192-v6.png")).toBe(true);
    expect(isPublicPath("/icons/icon-512-v6.png")).toBe(true);
    expect(isPublicPath("/icons/icon-1024-v6.png")).toBe(true);
    expect(isPublicPath("/icons/icon-512-maskable-v6.png")).toBe(true);
    expect(isPublicPath("/icons/apple-touch-icon-180-v6.png")).toBe(true);
    expect(isPublicPath("/icons/favicon-16-v6.png")).toBe(true);
    expect(isPublicPath("/icons/favicon-32-v6.png")).toBe(true);
    expect(isPublicPath("/icons/favicon-v6.ico")).toBe(true);
    expect(isPublicPath("/favicon.ico")).toBe(true);
    expect(isPublicPath("/icon.png")).toBe(true);
    expect(isPublicPath("/apple-icon.png")).toBe(true);
    expect(isPublicPath("/icon.svg")).toBe(true);
    expect(isPublicPath("/manifest.webmanifest")).toBe(true);
    expect(isPublicPath("/dashboard")).toBe(false);
    expect(isPublicPath("/settings")).toBe(false);
    expect(isPublicPath("/paper-trading")).toBe(false);
  });

  it("transparent full logo is RGBA and V6 SVG mark preserves exact approved silhouette", () => {
    const transparent = path.join(root, "public/brand/rextora-logo-main-transparent.png");
    const buf = fs.readFileSync(transparent);
    expect(buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe(true);
    expect(buf.readUInt32BE(16)).toBe(460);
    expect(buf.readUInt32BE(20)).toBe(128);
    expect(buf[25]).toBe(6);

    const master = read("public/brand/rextora-v2.svg");
    expect(master).not.toMatch(/<text|<image/);
    const silhouette = master.match(/id="symbol"[^>]* d="([^"]+)"/)?.[1];
    expect(silhouette).toBeTruthy();

    // Preserved horizontal V5 SVG is byte-identical to approved original.
    expect(read("public" + FULL_LOGO_V5)).toBe(read("public" + FULL_LOGO_V2));
    for (const file of [
      "public" + FULL_LOGO_V2,
      "public" + FULL_LOGO_V5,
      "public" + MARK,
      "public" + MARK_V5,
      "public" + MARK_V6,
    ]) {
      expect(read(file)).toContain(silhouette!);
    }

    const login = read("app/login/page.tsx");
    const sidebar = read("components/rextora/Sidebar.tsx");
    expect(login).toContain("/brand/rextora-v2.svg");
    expect(login).not.toContain('src="/brand/rextora-logo-main.png"');
    expect(sidebar).toContain(FULL_LOGO_V2);
    expect(sidebar.split(MARK)).toHaveLength(3);
  });

  it("mobile header uses the clean R mark and the drawer uses the full horizontal logo", () => {
    const sidebar = read("components/rextora/Sidebar.tsx");
    expect(sidebar).toContain(MARK);
    expect(sidebar).toContain('className="rextora-mobile-brand-mark"');
    expect(sidebar).toContain('className="v3-shell-mobile-drawer-logo"');
    expect(sidebar).toContain(FULL_LOGO_V2);
    for (const launcher of LAUNCHER_ASSETS) {
      expect(sidebar).not.toContain(`src="${launcher}"`);
    }
    expect(sidebar).not.toMatch(/rextora-mobile-header[\s\S]*rextora-icon-main\.png/);
  });

  it("launch and route loading screens preserve V5 horizontal SVG while icon metadata points exclusively to V6", () => {
    const layout = read("app/layout.tsx");
    const loading = read("app/loading.tsx");
    expect(layout).toContain('data-testid="rextora-launch-branding"');
    expect(layout).toContain(FULL_LOGO_V5);
    expect(layout).toContain("width={397}");
    expect(layout).toContain("height={64}");
    expect(layout).toContain("/icons/favicon-v6.ico");
    expect(layout).toContain("/icons/favicon-16-v6.png");
    expect(layout).toContain("/icons/favicon-32-v6.png");
    expect(layout).toContain("/icons/icon-192-v6.png");
    expect(layout).toContain("/icons/apple-touch-icon-180-v6.png");
    expect(layout).toContain(MARK_V6);
    expect(layout).not.toContain("favicon-v5");
    expect(layout).not.toContain("favicon-16-v5");
    expect(layout).not.toContain("favicon-32-v5");
    expect(layout).not.toContain("icon-192-v5");
    expect(layout).not.toContain("apple-touch-icon-180-v5");
    expect(layout).not.toContain(MARK_V5);
    expect(layout).not.toContain("rextora-icon-main");
    expect(layout).toContain("object-fit:contain");

    expect(loading).toContain('data-testid="rextora-route-loading-branding"');
    expect(loading).toContain(FULL_LOGO_V5);
    expect(loading).toContain("width={397}");
    expect(loading).toContain("height={64}");
    expect(loading).not.toContain("rextora-icon-main");
  });

  it("Open Graph and Twitter metadata use the 1200x630 full-logo social preview", () => {
    const layout = read("app/layout.tsx");
    const preview = pngSize(SOCIAL_PREVIEW);
    expect(preview.width).toBe(1200);
    expect(preview.height).toBe(630);
    expect(preview.width / preview.height).toBeCloseTo(1200 / 630, 5);
    expect(layout).toContain("metadataBase");
    expect(layout).toContain("https://rextora.com");
    expect(layout).toContain("openGraph");
    expect(layout).toContain("twitter");
    expect(layout).toContain("/brand/rextora-share-1200x630-v2.png");
    expect(layout).toContain("summary_large_image");
    expect(layout).not.toContain('url: "/icon.png"');
    expect(layout).not.toContain('url: "/apple-icon.png"');
    expect(layout).not.toContain("/icons/icon-512");
    expect(isPublicPath("/brand/rextora-share-1200x630-v2.png")).toBe(true);
  });
});
