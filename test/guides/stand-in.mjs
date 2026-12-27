// Takes the place of `docker` when the guides are run without it. What would be a container is a program of this
// computer, with the variables and the files that the command gives it. It only knows the commands of `knows`: the others
// are run with the real one, by test/guides/with-docker.sh.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

const KNOWN = [/^compose up -d( --build)?( --wait)?$/, /^run -d --name /, /^logs \S+$/, /^rm -f \S+$/];
export const knows = (command) => KNOWN.some((known) => known.test(command));

const REPOSITORY = fileURLToPath(new URL('../../', import.meta.url));

function programs(state) {
  const file = (name, kind) => join(state, `${name}.${kind}`);
  const pidOf = (name) => Number(readFileSync(file(name, 'pid'), 'utf8'));
  const isAlive = (pid) => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  return {
    exists: (name) => existsSync(file(name, 'pid')),
    logOf: (name) => readFileSync(file(name, 'log'), 'utf8'),
    isRunning: (name) => isAlive(pidOf(name)),
    start(name, command, { cwd, env }) {
      const log = openSync(file(name, 'log'), 'a');
      // If the test is stopped, they do not stay: the next one would talk with them.
      const NODE_OPTIONS = `--import ${new URL('owner.mjs', import.meta.url)}`;
      const all = { ...env, NODE_OPTIONS, GUIDES_OWNER: process.env.GUIDES_OWNER };
      const child = spawn(command[0], command.slice(1), { cwd, env: all, detached: true, stdio: ['ignore', log, log] });
      writeFileSync(file(name, 'pid'), String(child.pid));
      child.unref();
    },
    async stop(name) {
      const pid = pidOf(name);
      if (isAlive(pid)) process.kill(-pid, 'SIGTERM');
      for (let tries = 0; isAlive(pid) && tries < 150; tries++) await wait(100);
      if (isAlive(pid)) process.kill(-pid, 'SIGKILL');
      rmSync(file(name, 'pid'));
    },
  };
}

/** Stops everything that the commands of a guide left running. */
export async function stopAll(state, names) {
  const { exists, stop } = programs(state);
  for (const name of names) if (exists(name)) await stop(name);
}

async function startApi({ exists, start, stop, isRunning, logOf }) {
  const settings = { ...parseEnv(readFileSync('.env', 'utf8')), ...JSON.parse(process.env.GUIDES_API) };
  const answers = () =>
    fetch(`http://127.0.0.1:${settings.SERVER_PORT}/`).then(
      ({ ok }) => ok,
      () => false,
    );
  if (exists('api')) await stop('api');
  if (await answers()) throw new Error(`Another program answers on the port ${settings.SERVER_PORT}`);
  const hooks = ['test/guides/names.mjs', 'test/support/simulated-whatsapp.mjs', 'test/support/simulated-voip.mjs'];
  start('api', [process.execPath, ...hooks.flatMap((hook) => ['--import', `./${hook}`]), 'dist/main.js'], {
    cwd: REPOSITORY,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, GUIDES_PORTS: process.env.GUIDES_PORTS, ...settings },
  });
  for (let tries = 0; tries < 600; tries++) {
    if (!isRunning('api')) break;
    if (await answers()) return;
    await wait(200);
  }
  throw new Error(`The API did not start:\n${logOf('api').slice(-3000)}`);
}

/** `docker run -d --name <name> --network <network> -e … -v <file>:<file in the container>:ro <image> <command>` */
function startProgram({ exists, start }, args, state) {
  const given = { e: {}, v: [] };
  let name;
  while (args[0]?.startsWith('-')) {
    const [option, value] = args.splice(0, args[0] === '-d' ? 1 : 2);
    if (option === '--name') name = value;
    if (option === '-e')
      given.e[value.split('=')[0]] = value.includes('=') ? value.slice(value.indexOf('=') + 1) : process.env[value];
    if (option === '-v') given.v.push(value.split(':'));
  }
  if (exists(name)) throw new Error(`Conflict. The container name "/${name}" is already in use`);
  const [address, port] = Object.entries(JSON.parse(process.env.GUIDES_PORTS)).find(([key]) =>
    key.startsWith(`${name}:`),
  );
  // Its files are the ones of this computer, and its packages the ones that this repository has: nothing is downloaded.
  const app = join(state, `${name}-app`);
  const inside = (text) =>
    given.v
      .reduce((all, [here, there]) => all.replaceAll(there, resolve(here)), text)
      .replaceAll('/app', app)
      .replaceAll('npm install', `ln -s '${join(REPOSITORY, 'node_modules')}' node_modules`);
  mkdirSync(join(state, name), { recursive: true });
  start(name, args.slice(1).map(inside), {
    cwd: join(state, name),
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ...given.e, HOST: '127.0.0.1', PORT: String(port) },
  });
  writeFileSync(join(state, `${name}.address`), `${port} ${address.split(':')[1]}`);
}

async function main(args) {
  const command = args.join(' ');
  if (!knows(command)) throw new Error(`The stand-in of docker does not know "${command}"`);
  const state = process.env.GUIDES_STATE;
  const all = programs(state);
  if (args[0] === 'compose') return startApi(all);
  if (args[0] === 'run') return startProgram(all, args.slice(1), state);
  const name = args.at(-1);
  if (!all.exists(name)) throw new Error(`No such container: ${name}`);
  if (args[0] === 'rm') {
    await all.stop(name);
    return rmSync(join(state, `${name}.log`));
  }
  // With the port that it would have in its container.
  const [port, inContainer] = readFileSync(join(state, `${name}.address`), 'utf8').split(' ');
  process.stdout.write(all.logOf(name).replaceAll(port, inContainer));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
