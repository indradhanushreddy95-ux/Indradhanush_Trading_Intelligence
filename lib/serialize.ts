/**
 * Serialization helpers shared by API routes so we can return raw debug
 * payloads (tool outputs, errors) without crashing on circular refs,
 * BigInts, functions, or `Error` instances.
 */

export function serializeError(err: unknown): unknown {
  if (err instanceof Error) {
    const base: Record<string, unknown> = {
      name: err.name,
      message: err.message,
      stack: err.stack,
    };
    for (const key of Object.getOwnPropertyNames(err)) {
      if (!(key in base)) {
        base[key] = (err as unknown as Record<string, unknown>)[key];
      }
    }
    if ('cause' in err && (err as { cause?: unknown }).cause !== undefined) {
      base.cause = serializeError((err as { cause?: unknown }).cause);
    }
    return base;
  }
  return err;
}

/** Round-trip through JSON to strip circular refs / non-serializable values. */
export function safeClone(value: unknown): unknown {
  if (value === undefined) return undefined;
  try {
    return JSON.parse(
      JSON.stringify(value, (_key, v) => {
        if (v instanceof Error) return serializeError(v);
        if (typeof v === 'bigint') return v.toString();
        if (typeof v === 'function') return `[Function ${v.name || 'anonymous'}]`;
        return v;
      }),
    );
  } catch (err) {
    return {
      __unserializable: true,
      reason: err instanceof Error ? err.message : String(err),
      preview: String(value).slice(0, 500),
    };
  }
}
