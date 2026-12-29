import { needsLoaded } from '@api/guards/readiness';
import { PRODUCT } from '@config/product.config';
import { JSONSchema7 } from 'json-schema';

import { answers } from './answers';
import { areas } from './areas';
import { Area, Channel, Description, examples } from './description';
import { LiveRoute } from './route-list';
import { fieldsOf, formOf } from './schema';
import { webhooks } from './webhooks';

/** Pages and files, not routes of the API. */
const PAGES = ['/manager', '/assets', '/docs', '/openapi.json'];

export type Operation = Record<string, any>;
export type Document = Record<string, any> & { paths: Record<string, Record<string, Operation>> };

const isPage = ({ path }: LiveRoute) => PAGES.some((page) => path === page || path.startsWith(`${page}/`));

export const apiRoutes = (routes: LiveRoute[]) => routes.filter((route) => !isPage(route));
export const nameOf = ({ method, path }: LiveRoute) => `${method} ${path}`;

const JSON_TYPE = 'application/json';

const paramExamples: Record<string, string> = {
  instanceName: 'support',
  id: '00000000-0000-4000-8000-000000000001',
};

const NOT_DESCRIBED: Description = {
  summary: 'Not described yet',
  details: 'The server has this route, but nobody has written down what it takes or gives back.',
  returns: 'Not described yet.',
};
const OTHERS: Area = { name: 'Not described yet', description: 'Routes without a description.', routes: {} };

function security({ access }: LiveRoute) {
  if (access === 'global') return [{ globalKey: [] }];
  if (access === 'instance') return [{ instanceKey: [] }, { globalKey: [] }];
  return [];
}

function whoCanCall(route: LiveRoute, { access }: Description): string {
  if (access) return access;
  if (route.access === 'global') return 'Only with the global key.';
  if (route.access === 'instance') return 'With the key of the instance or the global key.';
  return 'Without a key.';
}

const CHANNELS: Record<Channel, string> = {
  web: 'WhatsApp Web instances only.',
  official: 'Instances of the official API only.',
};

const NOT_READY =
  'With `nothingSent: true` and `Retry-After`, the instance is not ready yet and nothing was done: repeat it after those seconds.';

const errorBody = (status: number, error: string, message: unknown[]) => ({ status, error, response: { message } });

function errorAnswers(route: LiveRoute, { errors = {}, isUpload }: Description, fields?: JSONSchema7) {
  const common: Record<string, string> = {};
  if (fields) common[400] = 'The data is not valid, or WhatsApp refused it. The answer says why.';
  if (route.access) common[401] = 'The key is missing or wrong.';
  if (isUpload) {
    common[413] =
      'The form is too large. Its file can have up to 200 MB, or what the server says in `MEDIA_MAX_MB`, and its text up to 8 MB.';
  }
  if (route.path.includes(':instanceName')) {
    common[404] = 'There is no instance with that name, or something else that you named was not found.';
    common[500] = 'Something failed, here or in WhatsApp. `message` says what.';
  }

  // A route can have its own 503, and this one is told apart by its mark.
  const starting =
    route.access && needsLoaded(route.path) && route.path.includes(':instanceName') ? NOT_READY : undefined;
  const own503 = [errors[503], starting].filter(Boolean).join(' ');

  const examplesByStatus: Record<string, unknown> = {
    401: errorBody(401, 'Unauthorized', ['Unauthorized']),
    404: errorBody(404, 'Not Found', ['The "support" instance does not exist']),
  };
  return Object.fromEntries(
    Object.entries({ ...common, ...errors, ...(own503 && { 503: own503 }) })
      .filter(([, description]) => description)
      .map(([status, description]) => {
        const isCommon = status in examplesByStatus && !errors[Number(status)];
        const content = isCommon ? { [JSON_TYPE]: { example: examplesByStatus[status] } } : undefined;
        return [status, { description, ...(content && { content }) }];
      }),
  );
}

function pathParameters({ path }: LiveRoute) {
  return [...path.matchAll(/:(\w+)/g)].map(([, name]) => ({
    name,
    in: 'path',
    required: true,
    description: name === 'instanceName' ? 'Name of the instance.' : undefined,
    schema: { type: 'string' },
    example: paramExamples[name] ?? examples.id,
  }));
}

function queryParameters(fields: JSONSchema7 | undefined, values: Description['example'] = {}) {
  return Object.entries(fields?.properties ?? {}).map(([name, field]) => {
    const { description, ...schema } = field as JSONSchema7;
    return {
      name,
      in: 'query',
      required: !!fields.required?.includes(name),
      description,
      schema,
      example: values[name],
    };
  });
}

function requestBody(fields: JSONSchema7, { example, isUpload }: Description) {
  const content: Record<string, unknown> = { [JSON_TYPE]: { schema: fields, example } };
  if (isUpload) content['multipart/form-data'] = { schema: formOf(fields) };
  return { required: true, content };
}

function answer(name: string, { returns }: Description) {
  if (!(name in answers)) return { description: returns };
  return { description: returns, content: { [JSON_TYPE]: { example: answers[name] } } };
}

function operationId({ method, path }: LiveRoute) {
  const words = path.split(/[^A-Za-z0-9]+/).filter((word) => word && word !== 'instanceName');
  const camel = words.map((word) => word[0].toUpperCase() + word.slice(1)).join('');
  return method.toLowerCase() + (camel || 'Root');
}

function operation(route: LiveRoute, description: Description, area: Area): Operation {
  const name = nameOf(route);
  const isGet = route.method === 'GET';
  const fields = fieldsOf(description);
  const inQuery = isGet
    ? fields
    : fieldsOf({ ...description, schema: undefined, unused: undefined, unchecked: description.query });
  const inBody = isGet ? undefined : fields;

  return {
    operationId: operationId(route),
    tags: [area.name],
    summary: description.summary,
    description: [
      description.details,
      description.only && `**Where it works:** ${CHANNELS[description.only]}`,
      `**Who can call it:** ${whoCanCall(route, description)}`,
    ]
      .filter(Boolean)
      .join('\n\n'),
    security: security(route),
    parameters: [...pathParameters(route), ...queryParameters(inQuery, description.example)],
    ...(inBody && { requestBody: requestBody(inBody, description) }),
    responses: {
      ...errorAnswers(route, description, fields),
      [description.status ?? 200]: answer(name, description),
    },
  };
}

/** Condition 1.b of LICENSE. The introduction starts with it. */
const notice = `**${PRODUCT.NOTICE}.** ${PRODUCT.NAME} is based on Evolution API, by Evolution Foundation, and is not affiliated with it.`;

const introduction = `${notice}

Send a message in three steps:

1. **Create an instance** with \`POST /instance/create\`, the global key and \`{ "instanceName": "support", "qrcode": true }\`. An instance is one WhatsApp account.
2. **Connect it.** The QR code comes in \`qrcode.base64\`, as an image written in text: paste the whole value in the address bar of the browser and scan it in WhatsApp, in *Linked devices*. It changes every 45 seconds: \`GET /instance/connect/{instanceName}\` gives the current one in \`base64\`. \`GET /instance/connectionState/{instanceName}\` says \`open\` when it is connected.
3. **Send:** \`POST /message/sendText/{instanceName}\`. A new WhatsApp Web instance can send 10 messages a minute, 200 a day and 3 a day to people who have not written before. \`POST /settings/sendLimits/{instanceName}\` changes it.

To receive messages, give the server a URL with \`POST /webhook/set/{instanceName}\`. What arrives there is under **Webhooks**, at the end of the page.

**The key.** Send it in the \`apikey\` header. There are two kinds:

- The **global key** opens every route. It is the \`AUTHENTICATION_API_KEY\` of the server.
- The **key of an instance** only opens the routes of that instance. \`POST /instance/create\` gives it in \`hash\`.

To try a route here, press **Authorize** and paste your key. It stays in this page and is forgotten when you reload. What you try is real: a message you send, arrives. If the calls are refused with *Not allowed by CORS*, the address of this page has to be the \`SERVER_URL\` of the server, or be in its \`CORS_ORIGIN\`.

**Numbers and addresses.** A phone number has its country code and only digits: \`${examples.phone}\`. WhatsApp names a person \`${examples.person}\`, a group \`${examples.group}\` and a channel \`${examples.channel}\`.

**Files.** A file in base64 can have the \`data:…;base64,\` that browsers and some programs put before it.

**Errors.** Almost all have this shape, and \`message\` says what happened:

\`\`\`json
{ "status": 400, "error": "Bad Request", "response": { "message": ["instance requires property \\"text\\""] } }
\`\`\`

The errors of templates and catalogs also bring what Meta or WhatsApp said, in \`details\`.

An error with \`outcomeUnknown: true\` may have been done: check before you repeat it.`;

/** The description of the API. The routes come from the router; the texts, from the areas. */
export function buildDocument(routes: LiveRoute[], title: string): Document {
  const areaOf = new Map(areas.flatMap((area) => Object.keys(area.routes).map((name) => [name, area] as const)));
  const describe = (name: string, { routes, only, errors }: Area): Description => {
    const own = routes[name] ?? NOT_DESCRIBED;
    return { ...own, only: own.only ?? only, errors: { ...errors, ...own.errors } };
  };
  const shown = apiRoutes(routes).map((route) => ({ route, area: areaOf.get(nameOf(route)) ?? OTHERS }));

  const paths: Document['paths'] = {};
  for (const { route, area } of shown) {
    const path = route.path.replace(/:(\w+)/g, '{$1}');
    paths[path] ??= {};
    paths[path][route.method.toLowerCase()] = operation(route, describe(nameOf(route), area), area);
  }

  const used = [...areas, OTHERS].filter((area) => shown.some((one) => one.area === area));
  return {
    openapi: '3.1.0',
    // The version of the server is not told to whoever has no key.
    info: { title, version: 'current', description: introduction },
    servers: [{ url: '.', description: 'This server' }],
    tags: used.map(({ name, description, only }) => ({
      name,
      description: [description, CHANNELS[only]].filter(Boolean).join(' '),
    })),
    paths,
    webhooks,
    components: {
      securitySchemes: {
        instanceKey: {
          type: 'apiKey',
          in: 'header',
          name: 'apikey',
          description: 'Key of an instance. Opens only its routes.',
        },
        globalKey: { type: 'apiKey', in: 'header', name: 'apikey', description: 'Global key. Opens every route.' },
      },
    },
  };
}
