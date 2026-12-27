const encoder = new TextEncoder();

function compareUtf8Bytes(a: string, b: string): number {
  const aBytes = encoder.encode(a);
  const bBytes = encoder.encode(b);
  const length = Math.min(aBytes.length, bBytes.length);
  for (let i = 0; i < length; i++) {
    if (aBytes[i]! !== bBytes[i]!) return aBytes[i]! - bBytes[i]!;
  }
  return aBytes.length - bBytes.length;
}

export class MemoryKV {
  data = new Map<string, string>();

  async get(key: string, type?: string) {
    const value = this.data.get(key);
    if (value === undefined) return null;
    return type === 'json' ? JSON.parse(value) : value;
  }

  async put(key: string, value: string) {
    this.data.set(key, value);
  }

  async delete(key: string) {
    this.data.delete(key);
  }

  async list({ prefix, cursor, limit }: { prefix: string; cursor?: string; limit?: number }) {
    const names = [...this.data.keys()]
      .filter((name) => name.startsWith(prefix))
      .sort(compareUtf8Bytes);
    const start = cursor ? Number(cursor) : 0;
    const page = names.slice(start, limit ? start + limit : undefined);
    const end = start + page.length;
    return {
      keys: page.map((name) => ({ name })),
      list_complete: end >= names.length,
      cursor: String(end),
    };
  }
}

export function seed(kv: MemoryKV, key: string, value: unknown) {
  kv.data.set(key, typeof value === 'string' ? value : JSON.stringify(value));
}
