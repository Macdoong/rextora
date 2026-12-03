import crypto from "node:crypto";

export function sha256Hex(bytes: Buffer): string {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

/** Official Binance CHECKSUM files contain the sha256 as the first hex token or anywhere on the line. */
export function checksumMatches(bytes: Buffer, checksumText: string): { ok: boolean; expected: string | null; actual: string } {
  const actual = sha256Hex(bytes);
  const tokens = checksumText.match(/[0-9a-fA-F]{64}/g) ?? [];
  const expected = tokens[0]?.toLowerCase() ?? null;
  return { ok: expected != null && expected === actual, expected, actual };
}
