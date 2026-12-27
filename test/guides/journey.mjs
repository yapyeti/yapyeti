// The guides, in the order in which somebody with a new YapYeti would follow them, and what they do between two steps with
// their phone, which here is simulated.
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

import { missingIn } from './steps.mjs';

const ALEX = '15550100001';
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/**
 * The person with the phones. `whatsapp` and `voip` call the control servers of test/support/simulated-*.mjs, `folder`
 * is the one of YapYeti, `terminal` the one that is open and `port` the one of the API.
 * `publishes` puts a new version in the repository that the README downloads.
 */
export function personWith({ whatsapp, voip, folder, terminal, port, publishes }) {
  const until = async (isDone, what) => {
    for (let tries = 0; tries < 100; tries++) {
      if (await isDone()) return;
      await wait(200);
    }
    throw new Error(`It did not happen in 20 seconds: ${what}`);
  };
  return {
    publishes,
    /** With the picture of the code that the guide has saved, or typing the one of eight characters. */
    async scan(picture) {
      if (picture) {
        const file = join(folder(), picture);
        const isPicture = readFileSync(file).subarray(1, 4).toString() === 'PNG';
        rmSync(file);
        if (!isPicture) throw new Error(`There is no code in ${picture}`);
      }
      await whatsapp('scan', {});
    },
    writes(text) {
      const key = { id: `AC5A277F7F9B6C5993E${Date.now()}`, remoteJid: `${ALEX}@s.whatsapp.net`, fromMe: false };
      const message = {
        key,
        pushName: 'Alex',
        message: { conversation: text },
        messageTimestamp: Math.floor(Date.now() / 1000),
      };
      return whatsapp('emit', { event: 'messages.upsert', data: { type: 'notify', messages: [message] } });
    },
    async calls() {
      const from = `${ALEX}@s.whatsapp.net`;
      // The real one says whose number it is when it is asked.
      await whatsapp('emit', { event: 'lid-mapping.update', data: { lid: '100000000000009@lid', pn: from } });
      const id = `CALL${Date.now()}`;
      await voip('ring', { manager: (await voip('managers')) - 1, id, from });
      const mine = async () => (await voip('calls')).find((call) => call.id === id);
      await until(async () => (await mine())?.status === 'active', 'the call was answered');
      await voip('speak', { id, ms: 500 });
      await until(async () => (await mine()).heardBytes > 0, 'they heard themselves');
      await voip('hangup', { id });
    },
    savesPhoto: () => writeFileSync(join(folder(), 'photo.png'), Buffer.from(PIXEL, 'base64')),
    async runs(code) {
      const { status, output } = await terminal().run(
        code.replaceAll('localhost:8080', `localhost:${port}`),
        4 * 60_000,
      );
      const wrong = missingIn({ answers: [] }, output);
      if (status || wrong.length) throw new Error(`${code}\n${output}`);
    },
  };
}

/** What a stop in the middle of a migration that makes an index leaves behind. */
const STOPPED_HALFWAY = `docker compose exec -T evolution-postgres sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" "$POSTGRES_DB"' <<'SQL'
SET search_path TO evolution_api;
UPDATE pg_index SET indisvalid = false WHERE indexrelid = '"Message_sessionId_idx"'::regclass;
UPDATE "_prisma_migrations" SET finished_at = NULL, logs = 'stopped' WHERE migration_name = '20261223201000_add_message_session_index';
SQL
docker compose restart api`;

const HEALTHY = 'Welcome to YapYeti, it is working!';

export const journey = [
  {
    guide: 'README.md',
    sections: ['Install it with Docker'],
    says: { 'curl http://localhost:8080': `...${HEALTHY}...` },
  },
  {
    guide: 'docs/guides/link-a-number.md',
    before: {
      'connectionState/support': (person) => person.scan('qr.png'),
      'connectionState/sales': (person) => person.scan(),
    },
  },
  {
    guide: 'docs/guides/send-and-receive.md',
    before: {
      'Is my order ready?': (person) => person.writes('Is my order ready?'),
      'file=@photo.png': (person) => person.savesPhoto(),
    },
  },
  {
    guide: 'docs/guides/receive-events.md',
    before: { 'Is my order ready?': (person) => person.writes('Is my order ready?') },
  },
  {
    guide: 'docs/guides/answer-calls-with-an-ai.md',
    before: {
      'voip/history': (person) => person.calls(),
      // The guide of the agent has been followed: its connector is the one of the server.
      '{"connector": {"url": ""}}': (person) =>
        person.runs(
          "printf 'VOIP_BRIDGE_URL=ws://agent:8095/call\\nVOIP_BRIDGE_TOKEN=agent\\n' >> .env\ndocker compose up -d --wait",
        ),
    },
  },
  { guide: 'docs/guides/use-it-from-your-code.md' },
  { guide: 'docs/production.md' },
  {
    guide: 'docs/operations.md',
    sections: [
      'Know that a number is connected',
      'Make a copy',
      'Restore a copy',
      'Update',
      'Logs',
      'What fills the disk, and what stays after deleting',
    ],
    // Whoever restores writes the folder of their copy.
    changes: { 'YYYYMMDD-HHMM': '$(ls -d "$HOME"/yapyeti-backup-* | tail -1 | sed "s/.*yapyeti-backup-//")' },
    says: {
      'pg_dump -Fc': 'copy good: ...',
      'pg_restore --exit-on-error': 'restored',
      'DROP INDEX CONCURRENTLY': 'DROP INDEX',
      'migrate resolve': '...marked as rolled back...',
    },
    before: {
      'git pull': (person) => person.publishes(),
      'DROP INDEX CONCURRENTLY': (person) => person.runs(STOPPED_HALFWAY),
      // The migration was done again: with it halfway, the API would not start.
      'docker compose logs --since 1h api': (person) => person.runs('docker compose up -d --wait'),
    },
  },
  {
    // The account of the README has the name that the guides before have used.
    guide: 'README.md',
    sections: ['Send your first message', 'Receive messages', 'If it does not start'],
    before: {
      '"instanceName": "support"': (person) =>
        person.runs(
          [
            'HEADER="apikey: $(grep \'^AUTHENTICATION_API_KEY=\' .env | cut -d= -f2-)"',
            'curl -s -X DELETE http://localhost:8080/instance/delete/support -H "$HEADER"',
            // The next step creates another one with that name.
            'while curl -sf http://localhost:8080/instance/connectionState/support -H "$HEADER" > /dev/null; do sleep 1; done',
          ].join('\n'),
        ),
      'connectionState/support': (person) => person.scan('qr.png'),
      // The password of `.env` is no longer the one of the database.
      'ALTER USER': (person) =>
        person.runs(
          'sed -i.bak "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(openssl rand -hex 32)/" .env && rm .env.bak && docker compose up -d',
        ),
    },
  },
];
