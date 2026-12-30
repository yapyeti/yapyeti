#!/usr/bin/env node
import { serveStdio } from '@modelcontextprotocol/server/stdio';

import { configOf } from './config.js';
import { SentLog } from './sent-log.js';
import { serverOf } from './server.js';
import { whatsappOf } from './whatsapp.js';

// The answers go through the standard output, so what a person reads goes through the error one.
try {
  const config = configOf(process.env);
  const whatsapp = whatsappOf(config);
  await whatsapp.checkKey();

  const { sendTo, callTo } = config;
  const log = sendTo.length || callTo.length ? new SentLog(config) : undefined;
  serveStdio(() => serverOf(config, whatsapp, log), {
    onerror: ({ name }) => console.error(`The connection with the AI failed: ${name}`),
  });
  console.error(`Ready. It can write to ${sendTo.length} numbers and call ${callTo.length}.`);
} catch (error) {
  console.error(`It does not start. ${(error as Error).message}`);
  process.exitCode = 1;
}
