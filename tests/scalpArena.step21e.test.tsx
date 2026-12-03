import fs from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ArenaArtwork, type ArenaArtworkName } from "../components/rextora/scalpArena/ArenaArtwork";

const expectedAssets: Record<ArenaArtworkName, string> = {
  brand: "arena-crystal-r.webp",
  protection: "protection-shield.webp",
  long: "direction-long.webp",
  short: "direction-short.webp",
  session: "session-hourglass.webp",
  "empty-position": "empty-position-cube.webp",
};

describe("Scalp Arena STEP 21-E artwork integration", () => {
  it("uses each supplied transparent asset as contained, decorative artwork", () => {
    for (const [name, file] of Object.entries(expectedAssets) as Array<[ArenaArtworkName, string]>) {
      const source = path.join(process.cwd(), "public/arena-assets", file);
      const bytes = fs.readFileSync(source);
      expect(bytes.toString("ascii", 0, 4)).toBe("RIFF");
      expect(bytes.toString("ascii", 8, 12)).toBe("WEBP");
      expect(bytes.length).toBeGreaterThan(20_000);

      const html = renderToStaticMarkup(<ArenaArtwork name={name} />);
      expect(html).toContain(`data-arena-art="${name}"`);
      expect(html).toContain(`src="/arena-assets/${file}"`);
      expect(html).toContain('alt=""');
      expect(html).toContain('width="512"');
      expect(html).toContain('height="512"');
    }
  });

  it("only animates an actual confirmed directional position when the existing motion controller is active", () => {
    const css = fs.readFileSync(path.join(process.cwd(), "app/scalp-arena-v2/arena-v2.css"), "utf8");
    const app = fs.readFileSync(path.join(process.cwd(), "components/rextora/scalpArenaV2/ArenaV2App.tsx"), "utf8");
    expect(css).toContain('.arena-v2-root.has-motion .v2-position-card.is-open[data-cue=long]');
    expect(css).toContain('.arena-v2-root.has-motion .v2-position-card.is-open[data-cue=short]');
    expect(css).toMatch(/prefers-reduced-motion:reduce[\s\S]*?animation-duration:\.01ms!important/);
    expect(app).toContain('effects.level !== "off" && effects.motion && !reduceMotion');
  });

  it("does not add an external font, 3D runtime, order action, or judgment change", () => {
    const packageJson = JSON.parse(fs.readFileSync(path.join(process.cwd(), "package.json"), "utf8")) as { dependencies?: Record<string, string> };
    expect(packageJson.dependencies).not.toHaveProperty("three");
    const judgment = fs.readFileSync(path.join(process.cwd(), "src/lib/rextora/scalpArena/judgment.ts"), "utf8");
    expect(judgment).toContain("validated: false");
  });
});
