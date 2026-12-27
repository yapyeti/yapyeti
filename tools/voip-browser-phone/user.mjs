// Makes the line of a user for PHONE_USERS: `npm run user -- ana`. It asks for the password, which is not shown nor kept.
// The password can also come by the standard input: `… | node user.mjs ana`.
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';

import { MIN_PASSWORD, userLine } from './users.mjs';

const [name = ''] = process.argv.slice(2);
const terminal = process.stdin.isTTY;
// What is typed is not written back.
const silent = new Writable({ write: (_chunk, _encoding, done) => done() });
const reader = createInterface({ input: process.stdin, output: silent, terminal: !!terminal });
const lines = reader[Symbol.asyncIterator]();
const ask = async (text) => {
  if (terminal) process.stderr.write(text);
  const { value = '' } = await lines.next();
  if (terminal) process.stderr.write('\n');
  return value;
};

try {
  const password = await ask(`Password for ${name}, ${MIN_PASSWORD} characters or more: `);
  if (terminal && (await ask('The same again: ')) !== password) throw new Error('They are not the same');
  console.log(await userLine(name, password));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  reader.close();
}
