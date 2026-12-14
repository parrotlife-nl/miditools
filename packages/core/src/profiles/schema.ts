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
import mtprogressSchema from '../../../../profiles/schemas/mtprogress.schema.json';
import mtpackSchema from '../../../../profiles/schemas/mtpack.schema.json';
import mtlibSchema from '../../../../profiles/schemas/mtlib.schema.json';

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
  'mtprogress.schema.json': mtprogressSchema,
  'mtpack.schema.json': mtpackSchema,
  'mtlib.schema.json': mtlibSchema,
  'upstream-todo.schema.json': upstreamTodoSchema,
};

const ANNOTATIONS = new Set(['$schema', '$id', '$defs', 'title', 'description', 'default', 'examples']);

/**
 * One reason a file is refused. `path` is the JSON path of the place it is about: dotted keys and `[i]` indices, such
 * as `engine.polyphony` or `sources[2].about`; a map key goes after its dot as it is, spaces and dots included
 * (`engine.cc_types.VCO 1 wave`). `null`: the problem is with the whole file.
 */
export interface ProfileProblem {
  path: string | null;
  message: string;
}

/** Problems found in `value` against the schema registered as `file` (empty when valid), each with its path. */
export function locatedSchemaProblems(value: unknown, file: string): ProfileProblem[] {
  const root = SCHEMAS[file];
  if (!root) throw new Error(`Unknown schema ${file}`);
  const out: ProfileProblem[] = [];
  check(value, root, root, '', '', out);
  return out;
}

/** The messages of `locatedSchemaProblems`, for callers that only show or count them. */
export const schemaProblems = (value: unknown, file: string): string[] => locatedSchemaProblems(value, file).map((p) => p.message);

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
const key = (dot: string, k: string) => (dot ? `${dot}.${k}` : k);

// `path` is the location as messages write it (`/a/b[0]`); `dot` the same location as a ProfileProblem path.
function check(v: unknown, s: Schema, root: Schema, path: string, dot: string, out: ProfileProblem[]): void {
  const fail = (why: string) => out.push({ path: dot || null, message: `${at(path)}: ${why}` });
  for (const [k, rule] of Object.entries(s)) {
    if (ANNOTATIONS.has(k)) continue;
    switch (k) {
      case '$ref': {
        const [target, base] = resolveRef(rule as string, root);
        check(v, target, base, path, dot, out);
        break;
      }
      case 'type': {
        const types = Array.isArray(rule) ? (rule as string[]) : [rule as string];
        if (!types.some((t) => isType(v, t))) fail(`expected ${types.join(' or ')}, got ${typeOf(v)}`);
        break;
      }
      case 'const':
        if (JSON.stringify(v) !== JSON.stringify(rule)) fail(`must be ${JSON.stringify(rule)}`);
        break;
      case 'enum':
        if (!(rule as unknown[]).some((e) => JSON.stringify(e) === JSON.stringify(v))) fail(`must be one of ${(rule as unknown[]).map((e) => JSON.stringify(e)).join(', ')}`);
        break;
      case 'pattern':
        if (typeof v === 'string' && !new RegExp(rule as string, 'u').test(v)) fail(`"${v}" does not match ${rule}`);
        break;
      case 'minLength':
        if (typeof v === 'string' && [...v].length < (rule as number)) fail(`shorter than ${rule}`);
        break;
      case 'maxLength':
        if (typeof v === 'string' && [...v].length > (rule as number)) fail(`longer than ${rule}`);
        break;
      case 'minimum':
        if (typeof v === 'number' && v < (rule as number)) fail(`below ${rule}`);
        break;
      case 'maximum':
        if (typeof v === 'number' && v > (rule as number)) fail(`above ${rule}`);
        break;
      case 'minItems':
        if (Array.isArray(v) && v.length < (rule as number)) fail(`fewer than ${rule} items`);
        break;
      case 'maxItems':
        if (Array.isArray(v) && v.length > (rule as number)) fail(`more than ${rule} items`);
        break;
      case 'items':
        if (Array.isArray(v)) v.forEach((item, i) => check(item, rule as Schema, root, `${path}[${i}]`, `${dot}[${i}]`, out));
        break;
      case 'minProperties':
        if (isType(v, 'object') && Object.keys(v as object).length < (rule as number)) fail(`fewer than ${rule} keys`);
        break;
      case 'required':
        if (isType(v, 'object')) for (const r of rule as string[]) if (!(r in (v as object))) fail(`missing ${r}`);
        break;
      case 'properties':
        if (isType(v, 'object')) {
          for (const [p, sub] of Object.entries(rule as Record<string, Schema>)) {
            if (p in (v as object)) check((v as Record<string, unknown>)[p], sub, root, `${path}/${p}`, key(dot, p), out);
          }
        }
        break;
      case 'additionalProperties':
        if (isType(v, 'object')) {
          const known = new Set(Object.keys((s.properties as object | undefined) ?? {}));
          for (const [p, val] of Object.entries(v as object)) {
            if (known.has(p)) continue;
            if (rule === false) fail(`unknown key ${p}`);
            else if (rule !== true) check(val, rule as Schema, root, `${path}/${p}`, key(dot, p), out);
          }
        }
        break;
      case 'propertyNames':
        if (isType(v, 'object')) for (const p of Object.keys(v as object)) check(p, rule as Schema, root, `${path}/${p} (key)`, key(dot, p), out);
        break;
      case 'anyOf': {
        const ok = (rule as Schema[]).some((sub) => {
          const tmp: ProfileProblem[] = [];
          check(v, sub, root, path, dot, tmp);
          return tmp.length === 0;
        });
        if (!ok) fail('matches none of the allowed forms');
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
          const bad: ProfileProblem[] = [];
          check(seg, node.propertyNames as Schema, root, '', '', bad);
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

/**
 * Thrown for any profile file that is refused; `problems` lists every reason, and the message joins theirs under its
 * first line. Thrown without problems, the message is the one reason, with path null.
 */
export class ProfileError extends Error {
  readonly problems: ProfileProblem[];
  constructor(message: string, problems: ProfileProblem[] = []) {
    super(problems.length ? `${message}\n  ${problems.map((p) => p.message).join('\n  ')}` : message);
    this.name = 'ProfileError';
    this.problems = problems.length ? problems : [{ path: null, message }];
  }
}

/** The envelope check every reader does first: the right app and kind, and exactly the schema version this build reads. */
export function checkEnvelope(value: unknown, kinds: string[], version: number, what: string): void {
  const problems = locatedSchemaProblems(value, 'envelope.schema.json');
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
  const problems = locatedSchemaProblems(value, file);
  if (problems.length) throw new ProfileError(`${what} does not match ${file}`, problems);
  return value as T;
}
