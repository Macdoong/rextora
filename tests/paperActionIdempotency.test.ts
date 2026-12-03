import { describe, expect, it } from "vitest";
import {
  clearPaperPrepareIdempotencyKey,
  paperPrepareIdempotencyKey,
} from "../src/lib/rextora/paper/paperActionIdempotency";

function storageFixture() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

describe("Paper preparation UI idempotency key", () => {
  it("retains the same key for retries and clears it only for the confirmed operation", () => {
    const storage = storageFixture();
    const first = paperPrepareIdempotencyKey("strategy:a:run:1", storage);
    expect(paperPrepareIdempotencyKey("strategy:a:run:1", storage)).toBe(first);
    expect(paperPrepareIdempotencyKey("strategy:a:run:2", storage)).not.toBe(first);

    clearPaperPrepareIdempotencyKey("strategy:a:run:1", storage);
    expect(paperPrepareIdempotencyKey("strategy:a:run:1", storage)).not.toBe(first);
    expect(paperPrepareIdempotencyKey("strategy:a:run:2", storage)).not.toBe(first);
  });

  it("uses the in-memory retry key if browser storage fails", () => {
    const unavailable = {
      getItem: () => { throw new Error("storage unavailable"); },
      setItem: () => { throw new Error("storage unavailable"); },
      removeItem: () => { throw new Error("storage unavailable"); },
    };
    const first = paperPrepareIdempotencyKey("strategy:b:run:1", unavailable);
    expect(paperPrepareIdempotencyKey("strategy:b:run:1", unavailable)).toBe(first);
  });
});
