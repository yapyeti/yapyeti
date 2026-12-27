// Reads with 200,000 messages in the database, most of them in one instance.
import { Counter, Trend } from 'k6/metrics';

import { DURATION, measures, onlyTheBench, plan, post, summaryTrendStats } from './common.js';

const { name, token, chats } = plan.seeded;
const times = {
  chats: new Trend('chats', true),
  page: new Trend('page', true),
  latest: new Trend('latest', true),
  one: new Trend('one', true),
};
const wrong = new Counter('wrong');

const reader = (run) => ({ executor: 'constant-vus', vus: 2, duration: DURATION, exec: run });
export const options = {
  summaryTrendStats,
  scenarios: { chats: reader('readChats'), messages: reader('readMessages') },
};

export const setup = () => void onlyTheBench();

function measured(metric, path, body, isRight) {
  const answer = post(`chat/${path}/${name}`, token, body);
  metric.add(answer.timings.duration);
  // An answer with another shape would throw, and k6 goes on as if nothing had happened.
  let right = false;
  try {
    right = answer.status === 200 && isRight(answer.json());
  } finally {
    if (!right) wrong.add(1);
  }
}
const jid = () => `1555020${String(1 + Math.floor(Math.random() * chats)).padStart(4, '0')}@s.whatsapp.net`;

export function readChats() {
  // Without `take` the API answers with every chat, which is what most clients ask for.
  measured(times.chats, 'findChats', {}, (list) => list.length >= chats);
  measured(times.page, 'findChats', { take: 50, skip: 0 }, (list) => list.length === 50);
}
export function readMessages() {
  const remoteJid = jid();
  const isPage = ({ messages }) => messages.records.length === 50;
  const isChat = ({ messages }) => messages.records.length > 0 && messages.records.every((m) => m.key.remoteJid === remoteJid);
  measured(times.latest, 'findMessages', { page: 1, offset: 50 }, isPage);
  measured(times.one, 'findMessages', { where: { key: { remoteJid } }, page: 1, offset: 50 }, isChat);
}

export const handleSummary = measures((value) => ({
  'read, all the chats: p95': value('chats', 'p(95)'),
  'read, 50 chats: p95': value('page', 'p(95)'),
  'read, latest messages: p95': value('latest', 'p(95)'),
  'read, messages of a chat: p95': value('one', 'p(95)'),
  'read: wrong answers': value('wrong', 'count') ?? 0,
}));
