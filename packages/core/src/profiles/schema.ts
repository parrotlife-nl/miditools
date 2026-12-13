/**
 * Validation against the JSON Schemas in profiles/schemas/, which stay the single contract for TypeScript and Python.
 * A small checker for the subset of draft 2020-12 those schemas use, instead of a validator library: user-made profiles
 * are checked in the browser, and a generic validator would weigh more than all profile data together. A schema
 * keyword outside the subset throws, so a schema can never silently go unchecked.
 */
import envelopeSchema from '../../../../profiles/schemas/envelope.schema.json';
import extensionSchema from '../../../../profiles/schemas/device-extension.schema.json';
import profileSchema from '../../../../profiles/schemas/device-profile.schema.json';
import indexSchema from '../../../../profiles/schemas/device-profile-index.schema.json';
import vocabularySchema from '../../../../profiles/schemas/vocabulary.schema.json';
import mtprojSchema from '../../../../profiles/schemas/mtproj.schema.json';
import mtrunSchema from '../../../../profiles/schemas/mtrun.schema.json';
import analyzerSessionSchema from '../../../../profiles/schemas/analyzer-session.schema.json';
import analyzerBarsSchema from '../../../../profiles/schemas/analyzer-bars.schema.json';
import analyzerMarkersSchema from '../../../../profiles/schemas/analyzer-markers.schema.json';
import shelfSchema from '../../../../profiles/schemas/shelf.schema.json';
import setupsSchema from '../../../../profiles/schemas/setups.schema.json';
import upstreamTodoSchema from '../../../../profiles/schemas/upstream-todo.schema.json';

type Schema = Record<string, unknown>;

const SCHEMAS: Record<string, Schema> = {
  'envelope.schema.json': envelopeSchema,
  'device-extension.schema.json': extensionSchema,
  'device-profile.schema.json': profileSchema,
  'vocabulary.schema.json': vocabularySchema,
  'device-profile-index.schema.json': indexSchema,
  'mtproj.schema.json': mtprojSchema,
  'mtrun.schema.json': mtrunSchema,
  'analyzer-session.schema.json': analyzerSessionSchema,
  'analyzer-bars.schema.json': analyzerBarsSchema,
  'analyzer-markers.schema.json': analyzerMarkersSchema,
  'shelf.schema.json': shelfSchema,
  'setups.schema.json': setupsSchema,
  'upstream-todo.schema.json': upstreamTodoSchema,
};

const ANNOTATIONS = new Set(['$schema', '$id', '$defs', 'title', 'description', 'default', 'examples']);

/** Problems found in `value` against the schema registered as `file` (empty when valid). */
export function schemaProblems(value: unknown, file: string): string[] {
  const root = SCHEMAS[file];
  if (!root) throw new Error(`Unknown schema ${file}`);
  const out: string[] = [];
  check(value, root, root, '', out);
  return out;
}

function resolveRef(ref: string, root: Schema): [Schema, Schema] {
  const [file, pointer = ''] = ref.split('#');
  const base = file ? SCHEMAS[file] : root;
  if (!base) throw new Error(`Unknown schema in $ref ${ref}`);
  let node: unknown = base;
  for (const part of pointer.split('/').filter(Boolean)) node = (node as Schema)[part];
  if (!node || typeof node !== 'object') throw new Error(`Unresolvable $ref ${ref}`);
  return [node as Schema, base];
}

const typeOf = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
const isType = (v: unknown, t: string) => typeOf(v) === t || (t === 'number' && typeOf(v) === 'integer');
const at = (path: string) => path || '(root)';

function check(v: unknown, s: Schema, root: Schema, path: string, out: string[]): void {
  for (const [k, rule] of Object.entries(s)) {
    if (ANNOTATIONS.has(k)) continue;
    switch (k) {
      case '$ref': {
        const [target, base] = resolveRef(rule as string, root);
        check(v, target, base, path, out);
        break;
      }
      case 'type': {
        const types = Array.isArray(rule) ? (rule as string[]) : [rule as string];
        if (!types.some((t) => isType(v, t))) out.push(`${at(path)}: expected ${types.join(' or ')}, got ${typeOf(v)}`);
        break;
      }
      case 'const':
        if (JSON.stringify(v) !== JSON.stringify(rule)) out.push(`${at(path)}: must be ${JSON.stringify(rule)}`);
        break;
      case 'enum':
        if (!(rule as unknown[]).some((e) => JSON.stringify(e) === JSON.stringify(v))) out.push(`${at(path)}: must be one of ${(rule as unknown[]).map((e) => JSON.stringify(e)).join(', ')}`);
        break;
      case 'pattern':
        if (typeof v === 'string' && !new RegExp(rule as string, 'u').test(v)) out.push(`${at(path)}: "${v}" does not match ${rule}`);
        break;
      case 'minLength':
        if (typeof v === 'string' && [...v].length < (rule as number)) out.push(`${at(path)}: shorter than ${rule}`);
        break;
      case 'minimum':
        if (typeof v === 'number' && v < (rule as number)) out.push(`${at(path)}: below ${rule}`);
        break;
      case 'maximum':
        if (typeof v === 'number' && v > (rule as number)) out.push(`${at(path)}: above ${rule}`);
        break;
      case 'minItems':
        if (Array.isArray(v) && v.length < (rule as number)) out.push(`${at(path)}: fewer than ${rule} items`);
        break;
      case 'maxItems':
        if (Array.isArray(v) && v.length > (rule as number)) out.push(`${at(path)}: more than ${rule} items`);
        break;
      case 'items':
        if (Array.isArray(v)) v.forEach((item, i) => check(item, rule as Schema, root, `${path}[${i}]`, out));
        break;
      case 'minProperties':
        if (isType(v, 'object') && Object.keys(v as object).length < (rule as number)) out.push(`${at(path)}: fewer than ${rule} keys`);
        break;
      case 'required':
        if (isType(v, 'object')) for (const r of rule as string[]) if (!(r in (v as object))) out.push(`${at(path)}: missing ${r}`);
        break;
      case 'properties':
        if (isType(v, 'object')) {
          for (const [p, sub] of Object.entries(rule as Record<string, Schema>)) {
            if (p in (v as object)) check((v as Record<string, unknown>)[p], sub, root, `${path}/${p}`, out);
          }
        }
        break;
      case 'additionalProperties':
        if (isType(v, 'object')) {
          const known = new Set(Object.keys((s.properties as object | undefined) ?? {}));
          for (const [p, val] of Object.entries(v as object)) {
            if (known.has(p)) continue;
            if (rule === false) out.push(`${at(path)}: unknown key ${p}`);
            else if (rule !== true) check(val, rule as Schema, root, `${path}/${p}`, out);
          }
        }
        break;
      case 'propertyNames':
        if (isType(v, 'object')) for (const p of Object.keys(v as object)) check(p, rule as Schema, root, `${path}/${p} (key)`, out);
        break;
      case 'anyOf': {
        const ok = (rule as Schema[]).some((sub) => {
          const tmp: string[] = [];
          check(v, sub, root, path, tmp);
          return tmp.length === 0;
        });
        if (!ok) out.push(`${at(path)}: matches none of the allowed forms`);
        break;
      }
      default:
        throw new Error(`Schema keyword ${k} is not supported by the profile validator`);
    }
  }
}

/** The object schemas `node` can be once `$ref`s are followed, `anyOf` branches opened and arrays entered into their items. */
function objectForms(node: Schema, root: Schema): [Schema, Schema][] {
  if (typeof node.$ref === 'string') {
    const [target, base] = resolveRef(node.$ref, root);
    return objectForms(target, base);
  }
  if (Array.isArray(node.anyOf)) return (node.anyOf as Schema[]).flatMap((sub) => objectForms(sub, root));
  if (node.items && typeof node.items === 'object') return objectForms(node.items as Schema, root);
  return node.properties || (node.additionalProperties && typeof node.additionalProperties === 'object') ? [[node, root]] : [];
}

// A leaf (a number, a string list) still exists as a place: it becomes an empty form that no further segment matches.
const step = (node: Schema, root: Schema): [Schema, Schema][] => {
  const forms = objectForms(node, root);
  return forms.length ? forms : [[{}, root]];
};

/**
 * Problems with one `sources[].about` path (empty when it names a place in device-profile.schema.json). Every segment
 * must be a property at that point; under a map (an object with `additionalProperties`) a segment is a key, checked
 * against `propertyNames`; a path goes on through an array into its items.
 */
export function sourcePathProblems(path: string): string[] {
  const profile = SCHEMAS['device-profile.schema.json'];
  let forms: [Schema, Schema][] = [[profile, profile]];
  let walked = '';
  for (const seg of path.split('.')) {
    if (!seg) return [`"${path}": empty segment`];
    const next: [Schema, Schema][] = [];
    for (const [node, root] of forms) {
      const props = node.properties as Record<string, Schema> | undefined;
      if (props && seg in props) {
        next.push(...step(props[seg], root));
        continue;
      }
      const extra = node.additionalProperties;
      if (extra && typeof extra === 'object') {
        if (node.propertyNames) {
          const bad: string[] = [];
          check(seg, node.propertyNames as Schema, root, '', bad);
          if (bad.length) continue;
        }
        next.push(...step(extra as Schema, root));
      }
    }
    if (!next.length) return [`"${path}": ${walked ? walked : 'a profile'} has no ${walked ? 'property or key' : 'section'} ${seg}`];
    forms = next;
    walked = walked ? `${walked}.${seg}` : seg;
  }
  return [];
}

/** Thrown for any profile file that is refused; `problems` lists every reason. */
export class ProfileError extends Error {
  constructor(message: string, readonly problems: string[] = []) {
    super(problems.length ? `${message}\n  ${problems.join('\n  ')}` : message);
    this.name = 'ProfileError';
  }
}

/** The envelope check every reader does first: the right app and kind, and exactly the schema version this build reads. */
export function checkEnvelope(value: unknown, kinds: string[], version: number, what: string): void {
  const problems = schemaProblems(value, 'envelope.schema.json');
  if (problems.length) throw new ProfileError(`${what} is not a Miditools file`, problems);
  const e = value as { kind: string; schemaVersion: number };
  if (!kinds.includes(e.kind)) throw new ProfileError(`${what} is a ${e.kind} file, expected ${kinds.join(' or ')}`);
  if (e.schemaVersion !== version) {
    throw new ProfileError(`${what} uses ${e.kind} schema version ${e.schemaVersion}; this version of Miditools reads version ${version} only`);
  }
}

/** Envelope, then the full schema; throws ProfileError listing every problem. */
export function validateFile<T>(value: unknown, file: string, kinds: string[], what: string): T {
  // The schema is the one place a file's version is written down.
  const version = (SCHEMAS[file]?.properties as { schemaVersion?: { const?: number } } | undefined)?.schemaVersion?.const;
  if (version === undefined) throw new Error(`${file} names no schemaVersion const`);
  checkEnvelope(value, kinds, version, what);
  const problems = schemaProblems(value, file);
  if (problems.length) throw new ProfileError(`${what} does not match ${file}`, problems);
  return value as T;
}
