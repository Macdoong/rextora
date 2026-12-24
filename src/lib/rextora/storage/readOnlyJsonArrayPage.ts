import fs from "node:fs";

const READ_CHUNK_BYTES = 16 * 1024;
const MAX_ARRAY_ITEM_BYTES = 256 * 1024;
const MAX_PAGE_ITEMS = 200;
export const MAX_READ_ONLY_INDEX_BYTES = 4 * 1024 * 1024;

export class ReadOnlyArrayPageError extends Error {
  readonly status: 400 | 409 | 413 | 422;

  constructor(message: string, status: 400 | 409 | 413 | 422 = 422) {
    super(message);
    this.name = "ReadOnlyArrayPageError";
    this.status = status;
  }
}

export type ReadOnlyArrayPageEntry<T> = {
  value: T;
  cursorAfter: string;
};

export type ReadOnlyArrayPage<T> = {
  entries: ReadOnlyArrayPageEntry<T>[];
  nextCursor: string | null;
  hasMore: boolean;
  bytesRead: number;
  readOperations: number;
  recordsInspected: number;
};

type Cursor = {
  version: 1;
  arrayKey: string;
  offset: number;
  fileSize: number;
  modifiedAtMs: number;
};

class JsonByteReader {
  private chunkStart = -1;
  private chunk = Buffer.alloc(0);
  bytesRead = 0;
  readOperations = 0;

  constructor(
    private readonly fd: number,
    readonly fileSize: number,
    private readonly maxBytes: number,
  ) {}

  byteAt(offset: number): number {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= this.fileSize) return -1;
    if (offset < this.chunkStart || offset >= this.chunkStart + this.chunk.length) {
      this.chunkStart = offset;
      const remaining = this.fileSize - offset;
      const budgetRemaining = this.maxBytes - this.bytesRead;
      if (budgetRemaining <= 0) {
        throw new ReadOnlyArrayPageError("인덱스 읽기 예산을 초과했습니다. 목록을 새로고침한 뒤 더 작은 페이지를 요청하세요.", 413);
      }
      this.chunk = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, remaining, budgetRemaining));
      const read = fs.readSync(this.fd, this.chunk, 0, this.chunk.length, offset);
      if (read <= 0) throw new ReadOnlyArrayPageError("인덱스 파일을 끝까지 읽지 못했습니다.");
      this.chunk = this.chunk.subarray(0, read);
      this.bytesRead += read;
      this.readOperations += 1;
    }
    return this.chunk[offset - this.chunkStart] ?? -1;
  }

  textRange(start: number, end: number): string {
    if (end < start || end - start > MAX_ARRAY_ITEM_BYTES) {
      throw new ReadOnlyArrayPageError("인덱스 항목 크기가 허용 범위를 초과했습니다.");
    }
    const output = Buffer.allocUnsafe(end - start);
    let written = 0;
    while (written < output.length) {
      const at = start + written;
      this.byteAt(at);
      const chunkOffset = at - this.chunkStart;
      const count = Math.min(output.length - written, this.chunk.length - chunkOffset);
      if (count <= 0) throw new ReadOnlyArrayPageError("인덱스 파일을 끝까지 읽지 못했습니다.");
      this.chunk.copy(output, written, chunkOffset, chunkOffset + count);
      written += count;
    }
    return output.toString("utf8");
  }
}

function isWhitespace(byte: number): boolean {
  return byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d;
}

function skipWhitespace(reader: JsonByteReader, start: number): number {
  let offset = start;
  while (isWhitespace(reader.byteAt(offset))) offset += 1;
  return offset;
}

function readString(reader: JsonByteReader, start: number): { value: string; end: number } {
  if (reader.byteAt(start) !== 0x22) throw new ReadOnlyArrayPageError("JSON 문자열이 필요합니다.");
  let offset = start + 1;
  let escaped = false;
  while (offset < start + MAX_ARRAY_ITEM_BYTES) {
    const byte = reader.byteAt(offset);
    if (byte < 0) break;
    if (escaped) {
      escaped = false;
    } else if (byte === 0x5c) {
      escaped = true;
    } else if (byte === 0x22) {
      const end = offset + 1;
      const raw = reader.textRange(start, end);
      try {
        return { value: JSON.parse(raw) as string, end };
      } catch {
        throw new ReadOnlyArrayPageError("JSON 문자열이 손상되었습니다.");
      }
    }
    offset += 1;
  }
  throw new ReadOnlyArrayPageError("JSON 문자열이 완성되지 않았습니다.");
}

function valueEnd(reader: JsonByteReader, start: number): number {
  const first = reader.byteAt(start);
  if (first === 0x22) return readString(reader, start).end;
  if (first !== 0x7b && first !== 0x5b) {
    let offset = start;
    while (offset < reader.fileSize) {
      if (offset - start > MAX_ARRAY_ITEM_BYTES) {
        throw new ReadOnlyArrayPageError("인덱스 항목 크기가 허용 범위를 초과했습니다.");
      }
      const byte = reader.byteAt(offset);
      if (byte === 0x2c || byte === 0x5d || byte === 0x7d || isWhitespace(byte)) break;
      offset += 1;
    }
    if (offset === start) throw new ReadOnlyArrayPageError("JSON 값이 비어 있습니다.");
    return offset;
  }

  const closing: number[] = [first === 0x7b ? 0x7d : 0x5d];
  let inString = false;
  let escaped = false;
  for (let offset = start + 1; offset < reader.fileSize; offset += 1) {
    if (offset - start > MAX_ARRAY_ITEM_BYTES) {
      throw new ReadOnlyArrayPageError("인덱스 항목 크기가 허용 범위를 초과했습니다.");
    }
    const byte = reader.byteAt(offset);
    if (inString) {
      if (escaped) escaped = false;
      else if (byte === 0x5c) escaped = true;
      else if (byte === 0x22) inString = false;
      continue;
    }
    if (byte === 0x22) inString = true;
    else if (byte === 0x7b) closing.push(0x7d);
    else if (byte === 0x5b) closing.push(0x5d);
    else if (byte === 0x7d || byte === 0x5d) {
      if (closing.pop() !== byte) throw new ReadOnlyArrayPageError("JSON 괄호 구조가 손상되었습니다.");
      if (closing.length === 0) return offset + 1;
    }
  }
  throw new ReadOnlyArrayPageError("JSON 항목이 끝나지 않았습니다.");
}

function skipValue(reader: JsonByteReader, start: number): number {
  return valueEnd(reader, start);
}

function findArrayStart(
  reader: JsonByteReader,
  arrayKey: string,
  expectedVersion?: number,
): number {
  let offset = skipWhitespace(reader, 0);
  if (reader.byteAt(offset) !== 0x7b) throw new ReadOnlyArrayPageError("인덱스 JSON 객체가 아닙니다.");
  offset += 1;
  let versionSeen = expectedVersion == null;
  while (offset < reader.fileSize) {
    offset = skipWhitespace(reader, offset);
    if (reader.byteAt(offset) === 0x7d) break;
    const key = readString(reader, offset);
    offset = skipWhitespace(reader, key.end);
    if (reader.byteAt(offset) !== 0x3a) throw new ReadOnlyArrayPageError("인덱스 속성 구분자가 잘못되었습니다.");
    offset = skipWhitespace(reader, offset + 1);
    if (key.value === "version" && expectedVersion != null) {
      const end = valueEnd(reader, offset);
      const rawVersion = reader.textRange(offset, end);
      versionSeen = Number(rawVersion) === expectedVersion;
      if (!versionSeen) throw new ReadOnlyArrayPageError("지원하지 않는 인덱스 버전입니다.");
      offset = end;
    } else if (key.value === arrayKey) {
      if (!versionSeen) throw new ReadOnlyArrayPageError("인덱스 버전이 없습니다.");
      if (reader.byteAt(offset) !== 0x5b) throw new ReadOnlyArrayPageError("인덱스 배열이 아닙니다.");
      return offset + 1;
    } else {
      offset = skipValue(reader, offset);
    }
    offset = skipWhitespace(reader, offset);
    if (reader.byteAt(offset) === 0x2c) offset += 1;
    else if (reader.byteAt(offset) !== 0x7d) throw new ReadOnlyArrayPageError("인덱스 객체 구분자가 잘못되었습니다.");
  }
  throw new ReadOnlyArrayPageError(`인덱스 배열을 찾을 수 없습니다: ${arrayKey}`);
}

function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

function decodeCursor(value: string, arrayKey: string, fileSize: number, modifiedAtMs: number): number {
  if (value.length > 2048) throw new ReadOnlyArrayPageError("cursor가 너무 깁니다.", 400);
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
  } catch {
    throw new ReadOnlyArrayPageError("cursor 형식이 잘못되었습니다.", 400);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ReadOnlyArrayPageError("cursor 형식이 잘못되었습니다.", 400);
  }
  const cursor = parsed as Partial<Cursor>;
  if (
    cursor.version !== 1 || cursor.arrayKey !== arrayKey ||
    !Number.isSafeInteger(cursor.offset) || cursor.offset! < 0 || cursor.offset! > fileSize ||
    typeof cursor.fileSize !== "number" || typeof cursor.modifiedAtMs !== "number"
  ) throw new ReadOnlyArrayPageError("cursor 값이 잘못되었습니다.", 400);
  if (cursor.fileSize !== fileSize || cursor.modifiedAtMs !== modifiedAtMs) {
    throw new ReadOnlyArrayPageError("목록이 바뀌어 cursor가 만료되었습니다. 목록을 새로고침하세요.", 409);
  }
  return cursor.offset!;
}

export function readOnlyJsonArrayPage<T>(input: {
  filePath: string;
  arrayKey: string;
  cursor?: string | null;
  maxItems: number;
  expectedVersion?: number;
  /** Callers may impose a stricter budget; the global maximum cannot be raised. */
  maxBytes?: number;
}): ReadOnlyArrayPage<T> {
  if (!Number.isInteger(input.maxItems) || input.maxItems < 1 || input.maxItems > MAX_PAGE_ITEMS) {
    throw new ReadOnlyArrayPageError("페이지 크기가 허용 범위를 벗어났습니다.", 400);
  }
  const maxBytes = input.maxBytes ?? MAX_READ_ONLY_INDEX_BYTES;
  if (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_READ_ONLY_INDEX_BYTES) {
    throw new ReadOnlyArrayPageError("읽기 예산이 허용 범위를 벗어났습니다.", 400);
  }
  let fd: number | undefined;
  try {
    fd = fs.openSync(input.filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    const before = fs.fstatSync(fd);
    if (!before.isFile()) throw new ReadOnlyArrayPageError("인덱스 파일이 아닙니다.");
    const reader = new JsonByteReader(fd, before.size, maxBytes);
    let offset = input.cursor
      ? decodeCursor(input.cursor, input.arrayKey, before.size, before.mtimeMs)
      : findArrayStart(reader, input.arrayKey, input.expectedVersion);

    const entries: ReadOnlyArrayPageEntry<T>[] = [];
    while (entries.length < input.maxItems) {
      offset = skipWhitespace(reader, offset);
      if (reader.byteAt(offset) === 0x2c) offset = skipWhitespace(reader, offset + 1);
      if (reader.byteAt(offset) === 0x5d) break;
      if (reader.byteAt(offset) < 0) throw new ReadOnlyArrayPageError("인덱스 배열이 끝나지 않았습니다.");
      const end = valueEnd(reader, offset);
      if (end - offset > MAX_ARRAY_ITEM_BYTES) throw new ReadOnlyArrayPageError("인덱스 항목 크기가 허용 범위를 초과했습니다.");
      let value: T;
      const raw = reader.textRange(offset, end);
      try {
        value = JSON.parse(raw) as T;
      } catch {
        throw new ReadOnlyArrayPageError("인덱스 항목 JSON이 손상되었습니다.");
      }
      offset = end;
      entries.push({
        value,
        cursorAfter: encodeCursor({
          version: 1,
          arrayKey: input.arrayKey,
          offset,
          fileSize: before.size,
          modifiedAtMs: before.mtimeMs,
        }),
      });
    }

    const afterOffset = skipWhitespace(reader, offset);
    const afterDelimiter = reader.byteAt(afterOffset) === 0x2c
      ? skipWhitespace(reader, afterOffset + 1)
      : afterOffset;
    const hasMore = reader.byteAt(afterDelimiter) !== 0x5d && reader.byteAt(afterDelimiter) >= 0;
    const after = fs.fstatSync(fd);
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
      throw new ReadOnlyArrayPageError("조회 중 인덱스가 바뀌었습니다. 다시 조회하세요.", 409);
    }
    return {
      entries,
      nextCursor: hasMore ? entries.at(-1)?.cursorAfter ?? null : null,
      hasMore,
      bytesRead: reader.bytesRead,
      readOperations: reader.readOperations,
      recordsInspected: entries.length,
    };
  } catch (error) {
    if (error instanceof ReadOnlyArrayPageError) throw error;
    throw new ReadOnlyArrayPageError("읽기 전용 인덱스를 확인할 수 없습니다.");
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
