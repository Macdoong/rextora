import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("authenticated shell follows client navigation", () => {
  it("keeps the arena outside the operator shell and restores providers on the next screen", () => {
    const gate = fs.readFileSync(
      path.join(process.cwd(), "components/rextora/shell/AppShellGate.tsx"),
      "utf8",
    );
    const shell = fs.readFileSync(
      path.join(process.cwd(), "components/rextora/shell/AuthenticatedShell.tsx"),
      "utf8",
    );
    const globalShell = fs.readFileSync(
      path.join(process.cwd(), "components/rextora/shell/GlobalShell.tsx"),
      "utf8",
    );

    expect(gate).toContain("<AuthenticatedShell user={user}>");
    expect(gate).toContain('if (user) redirect("/ai-desk")');
    expect(gate).not.toContain("isArena");
    expect(shell).toContain('"use client"');
    expect(shell).toContain("usePathname()");
    expect(shell).toContain('pathname === "/scalp-arena"');
    expect(shell).toContain("<AuthSessionProvider user={user}>{children}</AuthSessionProvider>");
    expect(shell).toContain("<GlobalShell user={user}>{children}</GlobalShell>");
    expect(globalShell).toContain("AgentSessionProvider");
  });
});
