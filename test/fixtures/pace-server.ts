// Child process of send-pace.integration.test.ts: the real guard, database and stop signal around a fake
// transport that only prints. The real API cannot be used here, because it has no WhatsApp session.
import { guardedSend } from '@api/services/send-limits';
import { onStopSignal } from '@config/shutdown.config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { postgresSchemaFrom } from '@utils/postgresSchema';
import http from 'http';
import type { AddressInfo } from 'net';

const db = new PrismaClient({ adapter: new PrismaPg(process.env.DATABASE_CONNECTION_URI, { schema: postgresSchemaFrom(process.env.DATABASE_CONNECTION_URI) }) });
const print = (line: string) => process.stdout.write(line + '\n');
const socket = {
  sendPresenceUpdate: async (state: string) => print(state),
  presenceSubscribe: async () => undefined,
  readMessages: async () => undefined,
};

const server = http.createServer((_req, res) => {
  const send = async () => print('SENT');
  guardedSend(db as any, process.env.PACE_INSTANCE, socket as any, '1001@s.whatsapp.net', send, async () => undefined, false, {
    text: 'x'.repeat(100),
  }).then(
    () => res.writeHead(201).end(),
    (error) => res.writeHead(400).end(error.message),
  );
});
onStopSignal(server);
// The system chooses a free port.
server.listen(0, '127.0.0.1', () => print(`READY ${(server.address() as AddressInfo).port}`));
