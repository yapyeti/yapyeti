import { JSONSchema7, JSONSchema7Definition } from 'json-schema';

export type Fields = Record<string, JSONSchema7Definition>;

export type Channel = 'web' | 'official';

export type Description = {
  summary: string;
  /** What a caller has to know and the fields do not say. Markdown. */
  details?: string;
  /** The same object the route gives to its validator: the published fields come from it. */
  schema?: JSONSchema7;
  /** Fields the route reads and its validator does not check. */
  unchecked?: Fields;
  /** Which fields the route cannot do without, when its validator does not say it. */
  required?: string[];
  /** Fields the validator knows and are not shown: the route does not use them, or they are the old name of another. `cards.title` is the `title` of each card. */
  unused?: string[];
  /** A valid request. In a GET, the values of the query. */
  example?: Record<string, unknown>;
  /** Fields read from the query by a route that also takes a body. */
  query?: Fields;
  /** The file can also be uploaded, as the `file` part of a form. */
  isUpload?: true;
  /** Status of a request that went well. 200 if it is not here, and 400 in a route that always refuses. */
  status?: number;
  /** What comes back. Only what the code or a test shows. */
  returns: string;
  /** Error answers that are not the common ones. `null` takes off a common one that the route never gives. */
  errors?: Record<number, string | null>;
  /** The only kind of instance where it works: WhatsApp Web, or the official API. A test compares it with the code. */
  only?: Channel;
  /** Only for routes without a key: what they ask for instead. */
  access?: string;
};

export type Area = {
  name: string;
  description: string;
  /** For all its routes. */
  only?: Channel;
  errors?: Description['errors'];
  routes: Record<string, Description>;
};

/** The answers of the requests to join, the same in groups and in communities. */
export const joinRequestTexts = {
  waiting:
    'Who is waiting to be approved. `jid` is the address to answer them with, `phone_number` their phone, when WhatsApp says it, and `request_method` how they came: `invite_link`, `non_admin_add` or `linked_group_join`. To know at once when somebody asks, use the event `GROUP_JOIN_REQUEST`.',
  order:
    'Use the `participant` of the event `GROUP_JOIN_REQUEST`, the `jid` of the list of requests, or a phone. It is sent once and never repeated. **The answer is `201` also when WhatsApp refuses somebody**: look at `allDone`, or at `done` for each person.',
  outcome:
    'One result per person. `done` is `true` when it is so: with `approve`, the person is in, also if they already were (`409`). `false`: it refused, and `reason` says why. `null`: it did not say, so read the requests again before repeating it. `status` is `"200"`, the code of WhatsApp or `"unknown"`.',
};

/** What the routes that ask WhatsApp for something answer when the failure is there. */
export const whatsappErrors = {
  502: 'WhatsApp failed.',
  503: 'The connection with WhatsApp was lost. It may have been done: check before repeating it.',
  504: 'WhatsApp did not answer in time. It may have been done: check before repeating it.',
};

const PHONE = '15550100001';

export const examples = {
  phone: PHONE,
  otherPhone: '15550100002',
  person: `${PHONE}@s.whatsapp.net`,
  /** The private id of the same person. */
  personLid: '100000000000002@lid',
  group: '120363000000000002@g.us',
  community: '120363000000000001@g.us',
  channel: '120363000000000003@newsletter',
  invite: 'AbCdEfGhIjKlMnOpQrStUv',
  messageId: '3EB0C5A277F7F9B6C599',
  id: 'cm0000000000000000000001',
  image: 'https://example.com/photo.jpg',
};

export const messageKey = { id: examples.messageId, remoteJid: examples.person, fromMe: false };
