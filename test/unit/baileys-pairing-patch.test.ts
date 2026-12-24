import { readFileSync } from 'fs';
import { createRequire } from 'module';
import { dirname, join } from 'path';
import { describe, expect, it } from 'vitest';

// Baileys 7.2.0 cannot link a device with a phone-number code: it sends the nonce as the text "0",
// reads the early reference-only notification as the key exchange ("Invalid buffer") and logs in
// with the temporary identity on reconnect. Baileys now includes #3104 upstream.
const socketDir = join(dirname(createRequire(__filename).resolve('baileys/package.json')), 'lib', 'Socket');
const read = (file: string) => readFileSync(join(socketDir, file), 'utf8');

describe('Baileys pairing-code patch (#3104)', () => {
  it('waits for the primary_hello notification before reading the phone keys', () => {
    const source = read('messages-recv.js');
    const handler = source.slice(source.indexOf("case 'link_code_companion_reg':"));
    expect(handler.indexOf("stage !== 'primary_hello'")).toBeGreaterThan(-1);
    expect(handler.indexOf("stage !== 'primary_hello'")).toBeLessThan(handler.indexOf('primary_identity_pub'));
  });

  it('sends the pairing nonce as one zero byte', () => {
    const source = read('socket.js');
    const nonce = source.match(/\{\s*tag: 'link_code_pairing_nonce',\s*attrs: \{\},\s*content: [^}]+\}/)?.[0];
    expect(nonce).toContain('content: Buffer.alloc(1)');
  });

  it('registers again, instead of logging in, while a requested code is still pending', () => {
    expect(read('socket.js')).toContain('if (!creds.me || pendingPairing) {');
  });
});
