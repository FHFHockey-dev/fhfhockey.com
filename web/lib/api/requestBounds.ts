import { z } from "zod";

/** The longest single list, and the most list items plus object values, a request body may hold. */
export type RequestBounds = { items: number; values: number };

const MAX_DEPTH = 64;

/** Counts a body's lists and values, nested ones included, and stops at the first excess. */
export function withinRequestBounds(body: unknown, bounds: RequestBounds): boolean {
  const open: Array<[value: unknown, depth: number]> = [[body, 0]];
  let values = 0;
  while (open.length) {
    const [value, depth] = open.pop()!;
    if (value === null || typeof value !== "object") continue;
    if (depth > MAX_DEPTH) return false;
    if (Array.isArray(value)) {
      if (value.length > bounds.items) return false;
      values += value.length;
      if (values > bounds.values) return false;
      for (const item of value) if (item !== null && typeof item === "object") open.push([item, depth + 1]);
    } else {
      for (const key in value) {
        values += 1;
        if (values > bounds.values) return false;
        const item = (value as Record<string, unknown>)[key];
        if (Array.isArray(item) && item.length > bounds.items) return false;
        if (item !== null && typeof item === "object") open.push([item, depth + 1]);
      }
    }
  }
  return true;
}

/** A part this small is validated in one step; a larger one is opened and checked piece by piece. */
const ONE_STEP: RequestBounds = { items: 500, values: 1_000 };

function check(schema: z.ZodTypeAny, value: unknown, path: Array<string | number>): void {
  if (!withinRequestBounds(value, ONE_STEP) && open(schema, value, path)) return;
  const result = schema.safeParse(value);
  if (result.success) return;
  const [first] = result.error.issues;
  throw new z.ZodError([{ ...first, path: [...path, ...first.path] }]);
}

/** Checks a large value's parts in the schema's own order. False when it has no parts to open. */
function open(schema: z.ZodTypeAny, value: unknown, path: Array<string | number>): boolean {
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable) return open(schema.unwrap(), value, path);
  // Rules on the whole value run in the final parse, once every part is known to be valid.
  if (schema instanceof z.ZodEffects && schema._def.effect.type !== "preprocess") return open(schema.innerType(), value, path);
  if (Array.isArray(value)) {
    if (schema instanceof z.ZodArray) {
      const { maxLength, type } = schema._def;
      if (maxLength && value.length > maxLength.value) {
        throw new z.ZodError([{ code: "too_big", maximum: maxLength.value, type: "array", inclusive: true, exact: false, path,
          message: maxLength.message ?? `Array must contain at most ${maxLength.value} element(s)` }]);
      }
      value.forEach((item, index) => check(type, item, [...path, index]));
      return true;
    }
    if (schema instanceof z.ZodTuple && value.length === schema.items.length) {
      value.forEach((item, index) => check(schema.items[index], item, [...path, index]));
      return true;
    }
    return false;
  }
  const record = value as Record<string, unknown>;
  if (schema instanceof z.ZodDiscriminatedUnion) {
    const option = schema.optionsMap.get(record[schema.discriminator] as z.Primitive);
    return option ? open(option, value, path) : false;
  }
  if (schema instanceof z.ZodObject) {
    for (const [key, part] of Object.entries(schema.shape as z.ZodRawShape)) check(part, record[key], [...path, key]);
    return true;
  }
  if (schema instanceof z.ZodRecord) {
    for (const key in record) {
      check(schema.keySchema, key, [...path, key]);
      check(schema.valueSchema, record[key], [...path, key]);
    }
    return true;
  }
  return false;
}

/** `schema.parse`, except that an invalid body is refused at its first problem instead of collecting them all. */
export function parseBounded<Schema extends z.ZodTypeAny>(schema: Schema, body: unknown): z.output<Schema> {
  check(schema, body, []);
  return schema.parse(body);
}
