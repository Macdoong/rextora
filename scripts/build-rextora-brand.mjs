// Compile all lockups from the traced login master. Run from the repository root.
import { readFile, writeFile } from "node:fs/promises";
import sharp from "sharp";

const master = await readFile("public/brand/rextora-v2.svg", "utf8");
const symbol = master.slice(master.indexOf("  <defs>"), master.indexOf('  <g id="wordmark"'));
const word = master.slice(master.indexOf('  <g id="wordmark"'), master.indexOf("</svg>"));
if (!symbol.includes('id="symbol"') || !word.includes('id="wordmark"')) throw Error("Invalid brand master");

const svg = (box, body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box}" role="img" aria-label="REXTORA">
${body}</svg>\n`;
const mark = svg("39.5 0 221 172.8", symbol);
const horizontal = svg("0 0 397 64", symbol.replace("translate(-66 -42)", "scale(.37) translate(-105.5 -42)") +
  word.replace("translate(-63.2 -101)", "translate(33.8 -290.35)"));
const icon = svg("0 0 300 300", symbol.replace("translate(-66 -42)", "translate(-66 21.6)"));
await writeFile("public/brand/rextora-v2-mark.svg", mark);
await writeFile("public/brand/rextora-v2-horizontal.svg", horizontal);
await writeFile("app/icon.svg", icon);
for (const [file, size, art] of [
  ["app/apple-icon.png", 180, icon], ["app/icon.png", 192, icon],
  ["public/icons/icon-192-v4.png", 192, icon], ["public/icons/icon-512-v4.png", 512, icon],
  ["public/icons/icon-512-maskable-v4.png", 512, svg("-30 -30 360 360", icon.slice(icon.indexOf("  <defs>"), icon.indexOf("</svg>")))]
]) {
  await sharp(Buffer.from(art), {density: 256}).resize(size).flatten({background:"#080d13"}).png().toFile(file);
}
const overlay = await sharp(Buffer.from(horizontal), {density:256}).resize(840).png().toBuffer();
await sharp({create:{width:1200,height:630,channels:3,background:"#080d13"}})
  .composite([{input:overlay}]).png().toFile("public/brand/rextora-share-1200x630-v2.png");
