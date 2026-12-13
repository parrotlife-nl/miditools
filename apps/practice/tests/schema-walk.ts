/**
 * Practice's pack files against their schema in profiles/schemas/. Core's schema checker doesn't know the .mtpack schema
 * yet, so this walks it here: types, const and enum, numbers' bounds, string patterns and lengths, list lengths, required
 * keys, every key a closed object (additionalProperties: false) doesn't list, anyOf and local $refs. A keyword outside
 * that set throws, so no part of a schema goes unchecked.
 */
import { readFileSync } from 'node:fs';

export type Schema = Record<string, unknown>;

export function readSchema(file: string): Schema {
  const url = new URL(`../../../profiles/schemas/${file}`, import.meta.url);
  return JSON.parse(readFileSync(decodeURIComponent(url.pathname).replace(/^\/([A-Za-z]:)/, '$1'), 'utf8')) as Schema;
}

const KNOWN = new Set([
  '$schema', '$id', '$defs', 'title', 'description',
  'type', 'const', 'enum', 'minimum', 'maximum', 'pattern', 'minLength', 'items', 'minItems', 'maxItems',
  'required', 'properties', 'additionalProperties', 'anyOf', '$ref',
]);

const typeOf = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
const isType = (v: unknown, t: string) => typeOf(v) === t || (t === 'number' && typeOf(v) === 'integer');

/** Every place `v` breaks `schema`, with its path; `root` is the schema its $refs point into. */
export function schemaWalk(v: unknown, schema: Schema, root: Schema = schema, at = '$'): string[] {
  const s = schema;
  for (const k of Object.keys(s)) if (!KNOWN.has(k)) throw new Error(`schema-walk does not check ${k} (at ${at})`);
  if (s.$ref) {
    const ref = s.$ref as string;
    if (!ref.startsWith('#/')) throw new Error(`only local refs: ${ref}`);
    const target = ref
      .slice(2)
      .split('/')
      .reduce<Schema>((x, k) => x[k] as Schema, root);
    return schemaWalk(v, target, root, at);
  }
  const out: string[] = [];
  if (s.type !== undefined) {
    const types = ([] as string[]).concat(s.type as string | string[]);
    if (!types.some((t) => isType(v, t))) return [`${at}: ${typeOf(v)} is not ${types.join(' or ')}`];
  }
  if ('const' in s && v !== s.const) out.push(`${at}: not ${JSON.stringify(s.const)}`);
  if (s.enum && !(s.enum as unknown[]).includes(v)) out.push(`${at}: ${JSON.stringify(v)} is not one of ${JSON.stringify(s.enum)}`);
  if (typeof v === 'number' && typeof s.minimum === 'number' && v < s.minimum) out.push(`${at}: ${v} < ${s.minimum}`);
  if (typeof v === 'number' && typeof s.maximum === 'number' && v > s.maximum) out.push(`${at}: ${v} > ${s.maximum}`);
  if (typeof v === 'string' && typeof s.pattern === 'string' && !new RegExp(s.pattern, 'u').test(v)) out.push(`${at}: ${JSON.stringify(v)} does not match ${s.pattern}`);
  if (typeof v === 'string' && typeof s.minLength === 'number' && [...v].length < s.minLength) out.push(`${at}: shorter than ${s.minLength}`);
  if (Array.isArray(v) && typeof s.minItems === 'number' && v.length < s.minItems) out.push(`${at}: fewer than ${s.minItems} items`);
  if (Array.isArray(v) && typeof s.maxItems === 'number' && v.length > s.maxItems) out.push(`${at}: more than ${s.maxItems} items`);
  if (Array.isArray(v) && s.items) v.forEach((x, i) => out.push(...schemaWalk(x, s.items as Schema, root, `${at}[${i}]`)));
  if (typeOf(v) === 'object') {
    const o = v as Record<string, unknown>;
    const props = (s.properties ?? {}) as Record<string, Schema>;
    for (const k of (s.required ?? []) as string[]) if (!(k in o)) out.push(`${at}: missing ${k}`);
    for (const [k, x] of Object.entries(o)) {
      if (k in props) out.push(...schemaWalk(x, props[k], root, `${at}.${k}`));
      else if (s.additionalProperties === false) out.push(`${at}: ${k} is not allowed`);
      else if (typeof s.additionalProperties === 'object') out.push(...schemaWalk(x, s.additionalProperties as Schema, root, `${at}.${k}`));
    }
  }
  if (s.anyOf) {
    const each = (s.anyOf as Schema[]).map((b) => schemaWalk(v, b, root, at));
    if (!each.some((p) => !p.length)) out.push(`${at}: matches none of anyOf (${each.map((p) => p.join(', ')).join(' | ')})`);
  }
  return out;
}
