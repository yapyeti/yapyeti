import type { JSONSchema7, JSONSchema7Definition } from 'json-schema';

import type { Document, Operation } from '../../src/api/openapi/document';

// Writes src/generated.ts from the description of the API: `npm run sdk:generate`.

/** The first part of the path names the area, except in these. */
const AREAS: Record<string, string> = {
  instance: 'instances',
  message: 'messages',
  chat: 'chats',
  group: 'groups',
  community: 'communities',
  newsletter: 'newsletters',
  call: 'calls',
  voip: 'calls',
  label: 'labels',
  template: 'templates',
  s3: 'storage',
};

/** Ways of getting the events: all of them have a `set` and a `find`. */
const EVENTS = /^\/(webhook|websocket|rabbitmq|nats|pusher|sqs|kafka)\/(set|find)\//;

/** Paths that do not say enough by themselves, or that several methods share. */
const NAMES: Record<string, string> = {
  'GET /': 'server.info',
  'POST /verify-creds': 'server.verifyKey',
  'GET /metrics': 'server.metrics',
  'GET /settings/sendLimits/{instanceName}': 'settings.getSendLimits',
  'POST /settings/sendLimits/{instanceName}': 'settings.setSendLimits',
  'GET /settings/accountLimits/{instanceName}': 'settings.getAccountLimits',
  'GET /group/acceptInviteCode/{instanceName}': 'groups.acceptInviteCodeByGet',
  'GET /group/joinRules/{instanceName}': 'groups.getJoinRules',
  'POST /group/joinRules/{instanceName}': 'groups.setJoinRules',
  'POST /openai/creds/{instanceName}': 'openai.createCreds',
  'GET /openai/creds/{instanceName}': 'openai.findCreds',
  'DELETE /openai/creds/{openaiCredsId}/{instanceName}': 'openai.deleteCreds',
  'GET /evohub/channels/{id}': 'evohub.channel',
  'POST /webhook/evolution': 'incoming.receiveEvolution',
  'POST /webhook/evolution/secret/{instanceName}': 'incoming.createEvolutionSecret',
  'DELETE /webhook/evolution/secret/{instanceName}': 'incoming.deleteEvolutionSecret',
  'GET /webhook/meta': 'incoming.verifyMeta',
  'POST /webhook/meta': 'incoming.receiveMeta',
  'GET /webhook/evohub': 'incoming.verifyEvohub',
  'POST /webhook/evohub': 'incoming.receiveEvohub',
  'POST /chatwoot/webhook/{instanceName}': 'incoming.receiveChatwoot',
};

/** They answer with a text. The document does not say it: it only has no example of their answer. */
const TEXTS = ['GET /metrics', 'GET /webhook/meta', 'GET /webhook/evohub'];

/**
 * What only reads, and is asked for again when it fails. A new route is not here until somebody writes it: the method
 * does not tell, because some GET change things (`acceptInviteCode`, `connect`) and some POST only read.
 */
const READS = [
  /^GET \/$/,
  /^GET \/metrics$/,
  /^GET \/instance\/(connectionState|historyStatus|fetchInstances)\b/,
  /^GET \/chat\/(findChatByRemoteJid|fetchPrivacySettings)\b/,
  /^POST \/chat\/(findContacts|findMessages|findStatusMessage|findChats|findChannels)\b/,
  /^POST \/voip\/(status|history|recording)\b/,
  /^GET \/group\/(findGroupInfos|fetchAllGroups|participants|inviteCode|inviteInfo|joinRequests|joinRules)\b/,
  /^GET \/community\/(find|fetchAll|linkedGroups|participants|inviteCode|inviteInfo|joinRequests)\b/,
  /^GET \/newsletter\/(find|messages)\b/,
  /^GET \/settings\/(find|sendLimits|accountLimits)\b/,
  /^GET \/\w+\/(find|fetch|fetchSettings|fetchSessions|findLabels)\//,
  /^GET \/openai\/(creds|getModels)\b/,
  /^GET \/evohub\//,
];

export type Method = { area: string; name: string; route: string; ids: string[]; operation: Operation };

const capital = (word: string) => word[0].toUpperCase() + word.slice(1);
const camel = (words: string[]) => words.map((word, i) => (i ? capital(word) : word)).join('');

function nameOf(route: string, path: string): [string, string] {
  if (NAMES[route]) return NAMES[route].split('.') as [string, string];
  const [, transport, verb] = EVENTS.exec(path) ?? [];
  if (transport) return ['events', verb + capital(transport)];

  const [area, ...rest] = path
    .replace(/{\w+}/g, '')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
  return [AREAS[area] ?? area, camel(rest)];
}

/** Every route of the document, with the method of the client that calls it. */
export function methodsOf(document: Document): Method[] {
  const methods = Object.entries(document.paths).flatMap(([path, operations]) =>
    Object.entries(operations).map(([verb, operation]) => {
      const route = `${verb.toUpperCase()} ${path}`;
      const [area, name] = nameOf(route, path);
      const ids = [...path.matchAll(/{(\w+)}/g)].map(([, id]) => id);
      return { area, name, route, ids, operation };
    }),
  );

  const seen = new Map<string, string>();
  for (const { area, name, route } of methods) {
    const full = `${area}.${name}`;
    if (!name) throw new Error(`${route} needs a name in NAMES, in sdk/typescript/generate.ts`);
    if (seen.has(full)) {
      throw new Error(`${route} and ${seen.get(full)} are both ${full}: give them names in sdk/typescript/generate.ts`);
    }
    seen.set(full, route);
  }
  return methods;
}

const comment = (text = '') => {
  const lines = text.trim().replaceAll('*/', '*\\/').split('\n');
  if (!lines[0]) return '';
  return lines.length === 1 ? `/** ${lines[0]} */\n` : `/**\n${lines.map((line) => ` * ${line}`).join('\n')}\n */\n`;
};
const literal = (value: unknown) => JSON.stringify(value);
const fieldName = (name: string) => (/^[A-Za-z_$][\w$]*$/.test(name) ? name : literal(name));
const either = (types: string[]) => [...new Set(types)].join(' | ');
const listOf = (type: string) => (/^\w+$/.test(type) ? `${type}[]` : `Array<${type}>`);

/** They limit a value, and a type cannot say it: the server checks them. */
const LIMITS = ['pattern', 'format', 'default', 'title', 'uniqueItems']
  .concat(['minItems', 'maxItems', 'minLength', 'maxLength', 'minimum', 'maximum'])
  .concat(['minProperties', 'description', 'additionalProperties']);
const KNOWN = [...LIMITS, 'type', 'enum', 'properties', 'required', 'items', 'oneOf', 'allOf'];
const TYPES: Record<string, string> = {
  string: 'string',
  number: 'number',
  integer: 'number',
  boolean: 'boolean',
  null: 'null',
};

/** The type of what a field takes. */
function typeOf(schema: JSONSchema7Definition | undefined, at: string): string {
  if (!schema || typeof schema === 'boolean') return 'unknown';
  const strange = Object.keys(schema).filter((key) => !KNOWN.includes(key));
  if (strange.length) throw new Error(`${at}: sdk/typescript/generate.ts does not know what to do with ${strange}`);

  if (schema.enum) return either(schema.enum.map(literal));
  if (schema.oneOf) return either(schema.oneOf.map((option) => typeOf(option, at)));
  if (Array.isArray(schema.type)) return either(schema.type.map((type) => typeOf({ ...schema, type }, at)));
  if (schema.type === 'array') return listOf(typeOf(schema.items as JSONSchema7, `${at}[]`));
  if (schema.type === 'object' || schema.properties) return objectOf(schema, at);
  return TYPES[schema.type ?? ''] ?? 'unknown';
}

function objectOf({ properties = {}, required = [] }: JSONSchema7, at: string): string {
  const fields = Object.entries(properties).map(([name, field]) => {
    const text = typeof field === 'object' ? comment(field.description) : '';
    const optional = required.includes(name) ? '' : '?';
    return `${text}${fieldName(name)}${optional}: ${typeOf(field, `${at}.${name}`)};`;
  });
  return fields.length ? `{\n${fields.join('\n')}\n}` : 'Record<string, unknown>';
}

/**
 * The type of an answer, from the example of the document, which is one answer that was recorded. Another one can lack
 * a field, have it as `null`, or bring one more: all of them are optional, and the ones that are not here are `unknown`.
 * So is what the example has as `null` or as an empty list.
 */
function typeLike(examples: unknown[]): string {
  const known = examples.filter((example) => example !== null && example !== undefined);
  if (!known.length) return 'unknown';
  if (known.every(Array.isArray)) return listOf(typeLike(known.flat()));
  if (known.some((example) => typeof example !== 'object')) return either(known.map((example) => typeof example));

  const names = [...new Set(known.flatMap((example) => Object.keys(example as object)))];
  const fields = names.map((name) => {
    const values = known.map((example) => (example as Record<string, unknown>)[name]);
    const type = typeLike(values);
    return `${fieldName(name)}?: ${type === 'unknown' ? type : either([type, 'null'])};`;
  });
  return `{\n${[...fields, '[field: string]: unknown;'].join('\n')}\n}`;
}

const JSON_TYPE = 'application/json';
const queryOf = ({ parameters }: Operation) => parameters.filter((one: { in: string }) => one.in === 'query');

/** What a method takes: the fields of the body and the ones of the address, together. */
function dataOf({ route, operation }: Method): JSONSchema7 | undefined {
  const body: JSONSchema7 | undefined = operation.requestBody?.content[JSON_TYPE].schema;
  const query = queryOf(operation);
  if (!body && !query.length) return undefined;
  // `allOf` only says which fields do not go together.
  if (body?.oneOf || body?.anyOf)
    throw new Error(`${route}: sdk/typescript/generate.ts expects one object as its body`);

  const inQuery = query.map(({ name, description, schema }: any) => [name, { ...schema, description }]);
  const needed = query.filter((one: { required: boolean }) => one.required).map((one: { name: string }) => one.name);
  return {
    type: 'object',
    properties: { ...body?.properties, ...Object.fromEntries(inQuery) },
    required: [...(body?.required ?? []), ...needed],
  };
}

function answerOf({ route, operation }: Method): string {
  if (TEXTS.includes(route)) return 'string';
  const ok = Object.keys(operation.responses).find((status) => Number(status) < 400);
  // These always refuse.
  if (!ok) return 'never';
  const { content, description } = operation.responses[ok];
  const example = content?.[JSON_TYPE]?.example;
  if (example === undefined) return 'unknown';
  // What the example cannot show is in the text: "The bot, or `null` if", "Empty if". "The link to the picture, or `null`"
  // is of one field, and all of them can be null.
  return either([
    typeLike([example]),
    ...(/^The \w+, or `null` if/.test(description) ? ['null'] : []),
    ...(/\bEmpty if/.test(description) ? ['undefined'] : []),
  ]);
}

function declaration(name: string, type: string) {
  return /^{.*}$/s.test(type) ? `export interface ${name} ${type}` : `export type ${name} = ${type};`;
}

function writeMethod(method: Method) {
  const { area, name, route, ids, operation } = method;
  const typeName = capital(area) + capital(name);
  const data = dataOf(method);
  const params = [
    // The instance goes first in all of them, whatever its place in the path.
    ...[...ids]
      .sort((a, b) => Number(b === 'instanceName') - Number(a === 'instanceName'))
      .map((id) => `${id}: string`),
    ...(data ? [`data${data.required?.length ? '' : '?'}: ${typeName}Data`] : []),
    'options?: RequestOptions',
  ];
  const ok = Object.entries<{ description: string }>(operation.responses).find(([status]) => Number(status) < 400);
  const text = [
    `${operation.summary}.`,
    operation.description,
    `\`${route}\``,
    [`@returns ${ok?.[1].description ?? 'Nothing: it always refuses.'}`, name.endsWith('ByGet') && '@deprecated']
      .filter(Boolean)
      .join('\n'),
  ];

  return {
    types: [
      ...(data ? [declaration(`${typeName}Data`, typeOf(data, route))] : []),
      declaration(`${typeName}Answer`, answerOf(method)),
    ],
    signature: `${comment(text.join('\n\n'))}${name}(${params.join(', ')}): Promise<${typeName}Answer>;`,
    entry: `${name}: ${literal({
      route,
      ...(data && { data: true }),
      // In a GET, all of it goes in the address.
      ...(data && !route.startsWith('GET ') && queryOf(operation).length
        ? { query: queryOf(operation).map((one: { name: string }) => one.name) }
        : {}),
      ...(READS.some((read) => read.test(route)) && { reads: true }),
      ...(TEXTS.includes(route) && { text: true }),
    })},`,
  };
}

/** The whole of src/generated.ts, without format. `events` are the names that a webhook brings. */
export function generate(document: Document, events: string[]): string {
  const methods = methodsOf(document);
  const areas = [...new Set(methods.map(({ area }) => area))];
  const written = areas.map((area) => ({ area, methods: methods.filter((one) => one.area === area).map(writeMethod) }));
  const received = document.webhooks.event.post.requestBody.content[JSON_TYPE].example.data;

  return `// Written by \`npm run sdk:generate\` from the description of the API, src/api/openapi. Do not edit it.
import type { RequestOptions, Route } from './request.js';

${written.flatMap(({ methods }) => methods.flatMap(({ types }) => types)).join('\n\n')}

/** The methods of the client, by area. */
export interface Api {
${written
  .map(({ area, methods }) => `readonly ${area}: {\n${methods.map(({ signature }) => signature).join('\n')}\n};`)
  .join('\n')}
}

/** The name of an event, as it arrives. */
export type WebhookEventName = ${either(events.map(literal))};

/** A message that arrived. All the fields can be missing. */
export interface ReceivedMessage ${typeLike([received])}

export const routes: { readonly [Area in keyof Api]: { readonly [Name in keyof Api[Area]]: Route } } = {
${written.map(({ area, methods }) => `${area}: {\n${methods.map(({ entry }) => entry).join('\n')}\n},`).join('\n')}
};
`;
}
