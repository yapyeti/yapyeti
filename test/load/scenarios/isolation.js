// Two customers at once, reading and sending. No answer may carry anything of the other one.
import exec from 'k6/execution';
import { Counter } from 'k6/metrics';

import { DURATION, get, measures, onlyTheBench, plan, post, sendText, text } from './common.js';

const { tenants } = plan;
const mixed = new Counter('mixed');
const opened = new Counter('opened');
const failed = new Counter('failed');
const checked = new Counter('checked');

export const options = { scenarios: { both: { executor: 'constant-vus', vus: 10, duration: DURATION } } };

export const setup = () => void onlyTheBench();

/** What each customer asks, and what the answer must have of its own: an empty one would prove nothing. */
const ways = [
  [({ name, token }) => post(`chat/findMessages/${name}`, token, { page: 1, offset: 20 }), 'marker'],
  [({ name, token }) => post(`chat/findChats/${name}`, token, {}), 'marker'],
  [({ name, token }) => post(`chat/findContacts/${name}`, token, {}), 'marker'],
  [(own) => sendText(own, own.marker), 'marker'],
  [({ name, token }) => get(`instance/connectionState/${name}`, token), 'name'],
  [({ token }) => get('instance/fetchInstances', token), 'name'],
];
const crossings = [
  (own, other) => post(`chat/findMessages/${other.name}`, own.token, {}),
  (own, other) => post(`chat/findChats/${other.name}`, own.token, {}),
  (own, other) => post(`message/sendText/${other.name}`, own.token, text(own.marker)),
  (own, other) => get(`instance/connectionState/${other.name}`, own.token),
  (own, other) => get(`webhook/find/${other.name}`, own.token),
];

export default function visit() {
  const turn = exec.vu.idInTest % 2;
  const [own, other] = [tenants[turn], tenants[1 - turn]];
  const step = exec.vu.iterationInScenario;

  const [ask, trace] = ways[step % ways.length];
  const answer = ask(own);
  const body = answer.body ?? '';
  if ((answer.status !== 200 && answer.status !== 201) || !body.includes(own[trace])) failed.add(1);
  // Every row of the seed carries the marker of its owner.
  if ([other.marker, other.name, other.id, other.token].some((foreign) => body.includes(foreign))) mixed.add(1);
  checked.add(1);

  if (crossings[step % crossings.length](own, other).status !== 401) opened.add(1);
}

export const handleSummary = measures((value) => ({
  'isolation: answers with data of another customer': value('mixed', 'count') ?? 0,
  'isolation: another customer let in': value('opened', 'count') ?? 0,
  'isolation: failed': value('failed', 'count') ?? 0,
  'isolation: answers checked': value('checked', 'count') ?? 0,
}));
