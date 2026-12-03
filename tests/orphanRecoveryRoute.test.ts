import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "../app/api/rextora/internal/orphan-recovery/route";
import { authHeaders } from "./helpers/authSession";

describe("orphan recovery internal route", () => {
  it("rejects non-local boot requests", async () => {
    const response = await POST(
      new NextRequest("http://example.com/api/rextora/internal/orphan-recovery", {
        method: "POST",
        headers: { "x-rextora-boot": "1", host: "example.com" },
      }),
    );
    expect(response.status).toBe(403);
  });

  it("denies an operator access to global recovery results", async () => {
    const headers = await authHeaders("operator", "http://127.0.0.1:3100");
    const cookie = String((headers as Record<string, string>).Cookie ?? "");
    const response = await POST(
      new NextRequest("http://127.0.0.1:3100/api/rextora/internal/orphan-recovery", {
        method: "POST",
        headers: {
          cookie,
          origin: "http://127.0.0.1:3100",
          "x-rextora-boot": "1",
        },
      }),
    );
    expect(response.status).toBe(403);
  });

  it("allows an admin localhost boot request and returns recovery summary", async () => {
    const headers = await authHeaders("admin", "http://127.0.0.1:3100");
    const cookie = String((headers as Record<string, string>).Cookie ?? "");
    const response = await POST(
      new NextRequest("http://127.0.0.1:3100/api/rextora/internal/orphan-recovery", {
        method: "POST",
        headers: {
          cookie,
          origin: "http://127.0.0.1:3100",
          "x-rextora-boot": "1",
        },
      }),
    );
    expect(response.status, await response.clone().text()).toBe(200);
    const body = await response.json();
    expect(body.ok).toBe(true);
    expect(Array.isArray(body.resumed)).toBe(true);
    expect(Array.isArray(body.errors)).toBe(true);
  });
});
