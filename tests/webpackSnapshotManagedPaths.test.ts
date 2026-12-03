import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";

describe("webpack snapshot managed-path regexes", () => {
  it("provides the required captured absolute prefix for runtime-data roots", async () => {
    const config = await nextConfig.webpack?.(
      {
        watchOptions: { ignored: [] },
        snapshot: { managedPaths: [] },
      } as never,
      {} as never,
    );
    const patterns = (config?.snapshot?.managedPaths ?? [])
      .filter((value): value is RegExp => value instanceof RegExp);
    const fixtures = [
      {
        pathname: "/workspace/rextora/data/rextora/strategy-search/jobs/job.json",
        rootSuffix: "/data/rextora/",
      },
      {
        pathname: "/workspace/rextora/.validation/artifacts/run.json",
        rootSuffix: "/.validation/",
      },
      {
        pathname: "/workspace/rextora/tmp/evidence.json",
        rootSuffix: "/tmp/",
      },
    ];

    for (const fixture of fixtures) {
      const match = patterns.map((pattern) => {
        pattern.lastIndex = 0;
        return pattern.exec(fixture.pathname);
      }).find(Boolean);
      expect(match?.[1], fixture.pathname).toBeTruthy();
      const rootEnd = fixture.pathname.indexOf(fixture.rootSuffix) + fixture.rootSuffix.length;
      expect(match?.[1]).toBe(fixture.pathname.slice(0, rootEnd));
    }
  });
});
