/** Parses JSON stored in a column; `fallback` for NULL, empty or invalid text. The shape is not checked. */
export function parseJson<T>(json: string | null, fallback: T): T {
  if (!json) {
    return fallback;
  }
  try {
    return JSON.parse(json) as T;
  } catch {
    return fallback;
  }
}

/** A JSON array of strings stored in a column (other items are dropped); `[]` for anything else. */
export function parseStringArray(json: string | null): string[] {
  const parsed = parseJson<unknown>(json, null);
  return Array.isArray(parsed) ? parsed.filter((v: unknown): v is string => typeof v === 'string') : [];
}

/** `Array.isArray()` that types the items as `unknown` instead of `any`. */
export const isUnknownArray = (value: unknown): value is unknown[] => Array.isArray(value);

/** A parsed JSON object (not `null`, not an array), so its properties can be read as `unknown`. */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A `{ name, value }` pair of strings, e.g. a saved HTTP header. */
export const isNameValue = (value: unknown): value is { name: string; value: string } =>
  isRecord(value) && typeof value['name'] === 'string' && typeof value['value'] === 'string';
