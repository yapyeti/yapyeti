import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SIMULATOR = 'test/support/simulated-whatsapp.mjs';
const SOCKET = 'export default makeWASocket;';

// As much of Baileys as the simulator touches. It says when it is used, in place of reaching WhatsApp.
const BAILEYS = {
  'package.json': '{ "name": "baileys", "type": "module", "exports": "./lib/index.js" }',
  'lib/index.js': `import { WebSocketClient } from './Socket/Client/websocket.js';
    import './Utils/messages-media.js';
    import './Socket/business-graphql.js';
    const makeWASocket = () => {
      new WebSocketClient().connect();
      return { ev: { emit: (event, data) => console.log(event, data.connection) } };
    };
    ${SOCKET}`,
  'lib/Socket/Client/websocket.js': `export class WebSocketClient { connect() { console.log('WhatsApp reached'); } }`,
  'lib/Socket/business-graphql.js': `export const urls = ['https://graph.facebook.com', 'https://graph.whatsapp.com'];`,
  'lib/Utils/messages-media.js': `const upload = (hostname) => \`https://\${hostname}\`;
    const open = (url) => { let current = new URL(url.toString()); return current; };
    const read = (url) => { let current = new URL(url.toString()); return current; };`,
  'lib/WABinary/index.js': 'export const decodeBinaryNode = () => undefined;',
};
// CommonJS, as the build of the API.
const API = `const { default: makeWASocket } = require('baileys');
  makeWASocket({ auth: { creds: {} } });
  console.log('API started');`;

/** The checkout and the packages of the tests are made up, so nothing depends on how this one was installed. */
describe('the simulated WhatsApp', () => {
  let dir: string;
  let checkout: string;
  let elsewhere: string;

  const write = (path: string, text: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  const move = (path: string) => {
    mkdirSync(dirname(join(elsewhere, path)), { recursive: true });
    renameSync(join(checkout, path), join(elsewhere, path));
    symlinkSync(join(elsewhere, path), join(checkout, path));
  };
  const start = () => {
    const { status, stdout, stderr } = spawnSync(process.execPath, ['--import', `./${SIMULATOR}`, 'dist/main.js'], {
      cwd: checkout,
      env: { PATH: process.env.PATH },
      encoding: 'utf8',
      timeout: 15_000,
    });
    return { status, stdout, stderr };
  };
  const expectRefusal = (why: string) => {
    const { status, stdout, stderr } = start();
    expect({ status, stdout }).toEqual({ status: 1, stdout: '' });
    expect(stderr).toContain(
      `The simulated WhatsApp is not in place, and the API would reach the real servers: ${why}`,
    );
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'simulated-whatsapp-'));
    checkout = join(dir, 'checkout');
    elsewhere = join(dir, 'elsewhere');
    for (const [path, text] of Object.entries(BAILEYS)) write(join(checkout, 'node_modules/baileys', path), text);
    write(join(checkout, 'dist/main.js'), API);
    mkdirSync(join(checkout, dirname(SIMULATOR)), { recursive: true });
    copyFileSync(SIMULATOR, join(checkout, SIMULATOR));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('takes the place of the Baileys that is installed', () => {
    expect(start()).toEqual({ status: 0, stdout: 'API started\nconnection.update open\n', stderr: '' });
  });

  it.each(['node_modules', 'node_modules/baileys'])('stops the API before it starts when %s is a link', (path) => {
    move(path);
    expectRefusal(`it loads ${realpathSync(join(elsewhere, 'node_modules/baileys/lib'))}`);
  });

  it('stops the API when Baileys is a link to a folder with another name', () => {
    move('node_modules/baileys');
    renameSync(join(elsewhere, 'node_modules/baileys'), join(elsewhere, 'fork'));
    rmSync(join(checkout, 'node_modules/baileys'));
    symlinkSync(join(elsewhere, 'fork'), join(checkout, 'node_modules/baileys'));
    expectRefusal('only 0 of the 3 files');
  });

  it('stops the API when what it loads is the Baileys of another checkout', () => {
    for (const [path, text] of Object.entries(BAILEYS)) write(join(elsewhere, 'node_modules/baileys', path), text);
    move('dist');
    expectRefusal(`it loads ${realpathSync(join(elsewhere, 'node_modules/baileys/lib'))}`);
  });

  it.each([
    ['gives its sockets in another way', SOCKET, 'export { makeWASocket as default };', 'Baileys no longer gives'],
    [
      'asks for the catalog from another file',
      "'./Socket/business-graphql.js'",
      "'./WABinary/index.js'",
      'only 2 of the 3',
    ],
  ])('stops the API when Baileys %s', (_, old, changed, why) => {
    write(join(checkout, 'node_modules/baileys/lib/index.js'), BAILEYS['lib/index.js'].replace(old, changed));
    expectRefusal(why);
  });
});
