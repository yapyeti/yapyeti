import { JSONSchema7, JSONSchema7Definition } from 'json-schema';

import { Description, Fields } from './description';
import { fieldNotes } from './field-notes';

/** What only makes sense while validating: random ids, and the text a caller gets when a number is wrong. */
const NOISE = ['$id', 'if', 'then', 'else'];
const MESSAGES = /^Invalid format$|cannot be empty$/;

const mapValues = (fields: Fields, change: (field: JSONSchema7Definition, name: string) => JSONSchema7Definition) =>
  Object.fromEntries(Object.entries(fields).map(([name, field]) => [name, change(field, name)]));

/** The schema a validator uses, as a reader wants it. The original is not touched. */
function readable(field: JSONSchema7Definition, name?: string): JSONSchema7Definition {
  if (typeof field === 'boolean') return field;

  const schema = Object.fromEntries(Object.entries(field).filter(([key]) => !NOISE.includes(key))) as JSONSchema7;
  if (schema.type === 'boolean') delete schema.enum;
  if (schema.type !== 'string') delete schema.minLength;
  if (MESSAGES.test(schema.description)) delete schema.description;
  if (name && !schema.description && fieldNotes[name]) schema.description = fieldNotes[name];

  // Some fields are only known to the rule that says they cannot be empty.
  const conditional = typeof field.then === 'object' ? (field.then.properties ?? {}) : {};
  const properties = { ...conditional, ...schema.properties };
  if (Object.keys(properties).length) schema.properties = mapValues(properties, readable);

  if (Array.isArray(schema.items)) schema.items = schema.items.map((item) => readable(item));
  else if (schema.items) schema.items = readable(schema.items);
  for (const key of ['oneOf', 'anyOf', 'allOf'] as const) {
    if (schema[key]) schema[key] = schema[key].map((option) => readable(option));
  }
  return schema;
}

function merged(schema: JSONSchema7, fields: Fields): JSONSchema7 {
  const properties = { ...schema.properties };
  for (const [name, field] of Object.entries(fields)) {
    const known = properties[name];
    if (typeof known !== 'object' || typeof field !== 'object') {
      properties[name] = field;
      continue;
    }
    // What the route adds to a field that the validator knows.
    const both = { ...known, ...field };
    const [items, knownItems] = [field.items, known.items] as JSONSchema7[];
    if (items?.properties && knownItems) both.items = merged(knownItems, items.properties);
    properties[name] = field.properties ? merged({ ...both, properties: known.properties }, field.properties) : both;
  }
  return { ...schema, properties };
}

/** `where.id` is the field `id` of `where`, or of each one if `where` is a list. */
function without(schema: JSONSchema7, path: string): JSONSchema7 {
  if (schema.type === 'array') return { ...schema, items: without(schema.items as JSONSchema7, path) };
  const [name, ...rest] = path.split('.');
  const { [name]: field, ...others } = schema.properties ?? {};
  if (rest.length) {
    const inner = typeof field === 'object' ? without(field, rest.join('.')) : field;
    return { ...schema, properties: { ...schema.properties, [name]: inner } };
  }
  return { ...schema, properties: others, required: schema.required?.filter((required) => required !== name) };
}

/** Fields a route takes, or nothing if it takes none. */
export function fieldsOf({ schema, unchecked = {}, required = [], unused = [] }: Description): JSONSchema7 | undefined {
  const base = readable(schema ?? { type: 'object' }) as JSONSchema7;
  const named = mapValues(unchecked, readable);
  const fields = unused.reduce(without, merged(base, named));
  fields.required = [...(fields.required ?? []), ...required];
  if (!fields.required.length) delete fields.required;
  return Object.keys(fields.properties).length || fields.anyOf || fields.oneOf ? fields : undefined;
}

/** What the file replaces, or already says. An empty text in one of them would break the message. */
const NOT_IN_FORM = ['media', 'audio', 'video', 'sticker', 'content', 'mimetype', 'gifPlayback', 'gifAttribution'];
/** They are not texts, but the route reads them from one. */
const READ_FROM_TEXT: Record<string, string> = {
  allContacts: '`true` or `false`.',
  statusJidList: 'Separated by commas.',
};
const asText = (name: string, field: JSONSchema7): JSONSchema7 =>
  name in READ_FROM_TEXT ? { type: 'string', description: `${field.description} ${READ_FROM_TEXT[name]}` } : field;

/** The fields a form can carry, which only has text, and the file. */
export function formOf(fields: JSONSchema7): JSONSchema7 {
  const isText = (field: JSONSchema7Definition) =>
    typeof field === 'object' && [field, ...(field.oneOf ?? [])].some((one) => (one as JSONSchema7).type === 'string');
  const texts = Object.entries(fields.properties)
    .filter(([name, field]) => (isText(field) || name in READ_FROM_TEXT) && !NOT_IN_FORM.includes(name))
    // Without a value of its own, the page fills them with "string", and that is what would be sent.
    .map(([name, field]) => {
      const text = asText(name, field as JSONSchema7);
      return [name, fields.required?.includes(name) ? text : { ...text, default: '' }];
    });
  const file: JSONSchema7 = { type: 'string', format: 'binary', description: 'The file, instead of its URL.' };
  return {
    type: 'object',
    properties: { ...Object.fromEntries(texts), file },
    required: [...(fields.required ?? []).filter((name) => !NOT_IN_FORM.includes(name)), 'file'],
  };
}
