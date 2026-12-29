import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import http from 'node:http';
import { setTimeout as sleepFor } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { twenty } from '../../tools/crm-connector/src/adapters/twenty.mjs';
import { withoutSecrets } from '../../tools/crm-connector/src/redact.mjs';

/**
 * Tries the adapter of Twenty with a real one, that nobody uses: it makes a workspace of its own, and writes and deletes
 * there. `twenty-with-docker.sh` starts that Twenty, and deletes it later. **Never with one that somebody uses.**
 *
 * The first steps, which make the workspace and its keys, are what the panel of Twenty asks for. They come from reading
 * its version 2.75.0, and are not of its documented API.
 */

/** Of the requests that are not of the connector. With its own, they stay under the 100 a minute of Twenty. */
const GAP_MS = 1_300;
const PHONE = '34600100200';
const START = Date.parse('2026-03-10T09:00:00Z');
/** What somebody wrote and nothing of Twenty has to keep. Only letters, which no editor writes in another way. */
const SECRET = 'Zarzaparrilla';

/** Makes sure of something, and says what there was if it is not so. */
function expect(isRight, what, found) {
  if (!isRight) throw new Error(`${what}. There was: ${JSON.stringify(found)?.slice(0, 500)}`);
}

/** What the panel of Twenty asks for. */
async function ask(url, query, variables, token) {
  const headers = {
    'content-type': 'application/json',
    origin: url,
    ...(token && { authorization: `Bearer ${token}` }),
  };
  const answer = await fetch(`${url}/metadata`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ query, variables }),
  });
  const { data, errors } = await answer.json();
  if (errors?.length) throw new Error(`${query.trim().split('(')[0]}: ${errors[0].message}`);
  return data;
}

/**
 * A workspace that nobody uses, and its keys: one that works, one of three seconds, and one that was taken back. And how
 * to make another one, with a role of its own that can be changed.
 */
export async function openWorkspace(url) {
  const person = { email: 'rehearsal@example.com', password: randomBytes(16).toString('hex') };
  const { signUp } = await ask(
    url,
    `mutation SignUp($email: String!, $password: String!) {
      signUp(email: $email, password: $password) { tokens { accessOrWorkspaceAgnosticToken { token } } }
    }`,
    person,
  );
  const { signUpInNewWorkspace: made } = await ask(
    url,
    `mutation NewWorkspace($input: SignUpInNewWorkspaceInput) {
      signUpInNewWorkspace(input: $input) { loginToken { token } workspace { id } }
    }`,
    { input: { displayName: 'Rehearsal' } },
    signUp.tokens.accessOrWorkspaceAgnosticToken.token,
  );
  const { getAuthTokensFromLoginToken: entered } = await ask(
    url,
    `mutation Enter($loginToken: String!, $origin: String!) {
      getAuthTokensFromLoginToken(loginToken: $loginToken, origin: $origin) {
        tokens { accessOrWorkspaceAgnosticToken { token } }
      }
    }`,
    { loginToken: made.loginToken.token, origin: url },
  );
  const session = entered.tokens.accessOrWorkspaceAgnosticToken.token;
  await ask(url, 'mutation Activate { activateWorkspace(data: {}) { id } }', {}, session);
  const { getApiKeyRoles: roles } = await ask(
    url,
    'query Roles { getApiKeyRoles { id label canDestroyAllObjectRecords } }',
    {},
    session,
  );
  const role = roles.find(({ canDestroyAllObjectRecords }) => canDestroyAllObjectRecords);
  expect(role, 'there has to be a role for a key that can destroy', roles);

  /** A key, that stops working after this time. */
  async function keyFor(ms, roleId = role.id) {
    const { createApiKey } = await ask(
      url,
      'mutation CreateKey($input: CreateApiKeyInput!) { createApiKey(input: $input) { id } }',
      { input: { name: 'YapYeti', roleId, expiresAt: new Date(Date.now() + 3_600_000).toISOString() } },
      session,
    );
    const { generateApiKeyToken } = await ask(
      url,
      `mutation KeyToken($apiKeyId: UUID!, $expiresAt: String!) {
        generateApiKeyToken(apiKeyId: $apiKeyId, expiresAt: $expiresAt) { token }
      }`,
      { apiKeyId: createApiKey.id, expiresAt: new Date(Date.now() + ms).toISOString() },
      session,
    );
    return { id: createApiKey.id, token: generateApiKeyToken.token };
  }

  const key = await keyFor(3_600_000);
  const short = await keyFor(3_000);
  const revoked = await keyFor(3_600_000);
  const taken = 'mutation Revoke($input: RevokeApiKeyInput!) { revokeApiKey(input: $input) { id } }';
  await ask(url, taken, { input: { id: revoked.id } }, session);

  /** @returns {Promise<Role>} */
  async function openRole() {
    const all = {
      ...{ canReadAllObjectRecords: true, canUpdateAllObjectRecords: true },
      ...{ canSoftDeleteAllObjectRecords: true, canDestroyAllObjectRecords: true },
    };
    const { createOneRole } = await ask(
      url,
      'mutation NewRole($input: CreateRoleInput!) { createOneRole(createRoleInput: $input) { id } }',
      { input: { label: 'Rehearsal', canBeAssignedToApiKeys: true, ...all } },
      session,
    );
    const { objects } = await ask(
      url,
      'query Objects { objects(paging: { first: 200 }) { edges { node { id nameSingular } } } }',
      {},
      session,
    );
    const { token } = await keyFor(3_600_000, createOneRole.id);
    // Twenty forgets what is not in the last request: each one has all of them.
    const own = new Map();
    return {
      token,
      async destroysAll(canDestroyAllObjectRecords) {
        await ask(
          url,
          'mutation ChangeRole($input: UpdateRoleInput!) { updateOneRole(updateRoleInput: $input) { id } }',
          { input: { id: createOneRole.id, update: { canDestroyAllObjectRecords } } },
          session,
        );
      },
      async allow(name, { reads, destroys }) {
        const found = objects.edges.find(({ node }) => node.nameSingular === name);
        expect(found, `there has to be an object ${name}`, objects.edges.length);
        const rest = { canUpdateObjectRecords: reads, canSoftDeleteObjectRecords: reads };
        const can = { canReadObjectRecords: reads, canDestroyObjectRecords: destroys, ...rest };
        own.set(name, { objectMetadataId: found.node.id, ...can });
        await ask(
          url,
          `mutation ChangeObject($input: UpsertObjectPermissionsInput!) {
            upsertObjectPermissions(upsertObjectPermissionsInput: $input) { objectMetadataId }
          }`,
          { input: { roleId: createOneRole.id, objectPermissions: [...own.values()] } },
          session,
        );
      },
    };
  }

  const keys = { key: key.token, expiredKey: short.token, revokedKey: revoked.token };
  return { workspaceId: made.workspace.id, ...keys, openRole };
}

/**
 * A key with a role of its own. `allow`: what it can do with one object, such as `note`. To read is also to write.
 * @typedef {{ token: string, destroysAll: (can: boolean) => Promise<void>,
 *   allow: (name: string, can: { reads: boolean, destroys: boolean }) => Promise<void> }} Role
 */

/** Between the connector and Twenty, to cut where it is told. `cut` says what to answer, and if Twenty gets it before. */
async function startCutter(url) {
  const cutter = { url: '', host: '', cut: undefined, stop: undefined };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const cut = cutter.cut?.(req);
    let status = cut?.status ?? 504;
    let text = cut?.text ?? '';
    if (!cut || cut.isDone) {
      const { authorization } = req.headers;
      const headers = { authorization, ...(chunks.length && { 'content-type': 'application/json' }) };
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const answer = await fetch(url + req.url, { method: req.method, headers, body });
      text = await answer.text();
      if (!cut) status = answer.status;
    }
    res.writeHead(status, { 'content-type': 'application/json' }).end(text);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cutter.host = `127.0.0.1:${server.address().port}`;
  cutter.url = `http://${cutter.host}`;
  cutter.stop = () => new Promise((resolve) => server.close(resolve).closeAllConnections());
  return cutter;
}

/** The fields of something that have anything, without its id nor its dates. */
const filled = (row) =>
  Object.fromEntries(
    Object.entries(row).filter(([name, value]) => !/^id$|At$/.test(name) && value !== null && value !== ''),
  );

/** The text of a note as it is on the screen, and whatever in it is more than plain text. */
export function readNote({ bodyV2 }) {
  const extras = [];
  const { content: blocks = [] } = JSON.parse(bodyV2?.tiptap ?? '{}');
  const texts = blocks.map(({ type, content = [] }) => {
    if (type !== 'paragraph') extras.push(type);
    return content
      .map((one) => {
        if (one.type === 'hardBreak') return '\n';
        if (one.type !== 'text' || one.marks?.length) extras.push(one);
        return one.text ?? '';
      })
      .join('');
  });
  return { lines: texts.join('\n').split('\n').filter(Boolean), extras };
}

/**
 * Each step, with what Twenty did. It goes on after one that goes wrong, to know all of them in one go.
 * @param {{ url: string, workspaceId: string, key: string, expiredKey: string, revokedKey: string,
 *   openRole: () => Promise<Role>, log?: (line: string) => void, now?: () => number,
 *   sleep?: (ms: number) => Promise<unknown> }} options
 * @returns {Promise<number>} How many went wrong.
 */
export async function rehearse(options) {
  const { url, workspaceId, key, expiredKey, revokedKey, openRole } = options;
  const { log = console.log, now = Date.now, sleep = sleepFor } = options;
  const secrets = [key, expiredKey, revokedKey];
  const cutter = await startCutter(url);
  const adapterWith = (token = key) =>
    twenty({ token, url: cutter.url, allowedHosts: [cutter.host], timeoutMs: 20_000, now, sleep });
  const adapter = adapterWith();
  let wrong = 0;

  async function step(name, run) {
    const startedAt = now();
    try {
      const said = await run();
      log(withoutSecrets(secrets)(`ok  ${name}${said ? `: ${said}` : ''} (${now() - startedAt} ms)`));
    } catch (error) {
      wrong++;
      log(`NO  ${name}: ${withoutSecrets(secrets)(error.message)}`);
    } finally {
      cutter.cut = undefined;
    }
  }

  /** Asks Twenty without the connector, to see what it left. */
  async function rest(method, path, body, token = key) {
    await sleep(GAP_MS);
    const headers = { authorization: `Bearer ${token}`, ...(body && { 'content-type': 'application/json' }) };
    const answer = await fetch(`${url}/rest/${path}`, { method, headers, body: body && JSON.stringify(body) });
    return { status: answer.status, headers: answer.headers, ...(await answer.json().catch(() => ({}))) };
  }
  const query = (fields) => new URLSearchParams({ depth: '0', limit: '60', ...fields });
  const linksOf = async (noteId) =>
    (await rest('GET', `noteTargets?${query({ filter: `noteId[eq]:"${noteId}"` })}`)).data.noteTargets.map(
      ({ targetPersonId }) => targetPersonId,
    );
  const noteOf = async (id) => (await rest('GET', `notes/${id}?depth=0`)).data?.note;
  /** Asks again until it is so. Twenty writes the timeline later, and remembers a role for a moment. */
  async function until(what, look, seen = () => '') {
    let found;
    for (let tries = 0; tries < 15; tries++) {
      found = await look();
      if (found) return found;
    }
    throw new Error(`${what}, and it was not so. ${seen()}`.trim());
  }
  /** All the lines of the timeline of the workspace, with all their fields. */
  async function allLines() {
    const { data, pageInfo } = await rest('GET', `timelineActivities?${query({ limit: '200' })}`);
    expect(data?.timelineActivities && !pageInfo?.hasNextPage, 'all the lines have to be in one page', pageInfo);
    return data.timelineActivities;
  }
  const failureOf = (promise) =>
    promise.then(
      () => expect(false, 'this had to fail', undefined),
      (error) => error,
    );
  const person = async (phone, name = 'Ana') => (await adapter.findOrCreateContact({ phone, name })).contact;
  const entryOf = (ref, ...lines) => ({
    ref,
    title: 'WhatsApp conversation',
    lines: [...lines, '', `Ref. ${ref}`],
    startedAt: START,
    endedAt: START,
  });
  const isLink = ({ method, url: path }) => method === 'POST' && path.startsWith('/rest/noteTargets');

  await step('the check reads the three things that it needs, and knows the workspace', async () => {
    const results = await adapter.check();
    expect(results.length === 3 && results.every(({ problem }) => !problem), 'all has to be read', results);
    const account = await adapter.accountId();
    expect(account === workspaceId, 'the key has to say its workspace', account);
  });

  await step('a person is created with their number in two parts, and found right after', async () => {
    const created = await person(PHONE);
    expect(created?.created, 'nobody had this number', created);
    const again = await person(PHONE);
    expect(again.id === created.id && !again.created, 'it has to be the same person', again);
    const { phones, name } = (await rest('GET', `people/${created.id}?depth=0`)).data.person;
    const isRight = phones.primaryPhoneNumber === '600100200' && phones.primaryPhoneCallingCode === '+34';
    expect(isRight && name.firstName === 'Ana', 'the number and the name', { phones, name });
  });

  await step('a person is found by a number that is not their main one', async () => {
    const additionalPhones = [{ number: '600100302', callingCode: '+34', countryCode: 'ES' }];
    const phones = { primaryPhoneNumber: '+34600100301', additionalPhones };
    const { data, ...answer } = await rest('POST', 'people', { name: { firstName: 'Two numbers' }, phones });
    expect(data?.createPerson?.id, 'Twenty had to create them', answer);
    const found = await person('34600100302');
    expect(found?.id === data.createPerson.id, 'it has to be the same person', found);
  });

  await step('two people with the same number are for somebody to choose', async () => {
    for (const firstName of ['Same', 'Number'])
      await rest('POST', 'people', { name: { firstName }, phones: { primaryPhoneNumber: '+34600100400' } });
    const { candidates } = await adapter.findOrCreateContact({ phone: '34600100400', name: 'Ana' });
    expect(candidates?.length === 2, 'there are two', candidates);
  });

  for (const [phone, where] of [
    ['5215512345678', 'Mexico, with the 1 of WhatsApp'],
    ['5511987654321', 'Brazil'],
    ['5491123456789', 'Argentina'],
    ['2250707123456', 'Ivory Coast'],
  ])
    await step(`a number of ${where} is taken, and found again`, async () => {
      const created = await person(phone);
      const again = await person(phone);
      expect(created?.created && again?.id === created.id, 'it has to be the same person', { created, again });
    });

  const said = [
    '10 Mar 2026, 09:00 to 09:02 (UTC)',
    '09:00 ← Ana: <b>hi</b><script>alert("x")</script> &amp; &lt; a|b',
    '↳ [pay here](https://example.com) ![](https://example.com/a.png) https://example.com www.example.com',
    '↳ # 1. *one* _two_ `three` ~~four~~ \\ {five} $six$ a@example.com',
    '↳ [Ref]: https://example.com',
    '09:02 → Us: ñ ü 你好 👍🏻 e\u0301',
  ];
  await step('a note says what was written, and nothing in it is a link, a title or an image', async () => {
    const { id } = await person(PHONE);
    const entry = await adapter.logConversation(
      { id },
      entryOf('yy-text', ...said, '---', '1. one', '- two', '# three'),
    );
    const { lines, extras } = readNote(await noteOf(entry.id));
    const expected = [...said, '---', '1. one', '- two', '# three', 'Ref. yy-text'];
    expect(JSON.stringify(lines) === JSON.stringify(expected), 'the text has to be the same', lines);
    expect(!extras.length, 'it has to be plain text', extras);
    const links = await linksOf(entry.id);
    expect(links.length === 1 && links[0] === id, 'it has to be of the person, once', links);
  });

  await step('to log the same again leaves it once', async () => {
    const { id } = await person(PHONE);
    const [one, two] = [
      await adapter.logCall({ id }, entryOf('yy-repeated', 'Answered')),
      await adapter.logCall({ id }, entryOf('yy-repeated', 'Answered'), { mayExist: true }),
    ];
    expect(one.id === two.id, 'it has to be the same note', { one, two });
    const links = await linksOf(one.id);
    expect(links.length === 1, 'it has to have one link', links);
  });

  for (const [how, isDone] of [
    ['before Twenty has the link', false],
    ['after Twenty has the link', true],
  ])
    await step(`a cut between the note and its link, ${how}, leaves one of each`, async () => {
      const { id } = await person(PHONE);
      const entry = entryOf(`yy-cut-${isDone}`, 'Answered');
      cutter.cut = (request) => (isLink(request) ? { isDone } : undefined);
      const error = await failureOf(adapter.logCall({ id }, entry));
      expect(error.mayBeWritten, 'it has to say that something may be written', error.message);
      cutter.cut = undefined;
      const { id: noteId } = await adapter.logCall({ id }, entry, { mayExist: true });
      const links = await linksOf(noteId);
      expect(links.length === 1 && links[0] === id, 'it has to be of the person, once', links);
    });

  await step('a person who is deleted between the note and its link is said to be gone', async () => {
    const { id } = await person('34600100500');
    await rest('DELETE', `people/${id}`);
    const error = await failureOf(adapter.logCall({ id }, entryOf('yy-gone', 'Answered')));
    expect(error.reason === 'gone' && error.mayBeWritten, 'it is gone, and the note is there', error);
    const next = await person('34600100500');
    expect(next.created, 'the person has to be new', next);
    const { id: noteId } = await adapter.logCall(next, entryOf('yy-gone', 'Answered'), { mayExist: true });
    const links = await linksOf(noteId);
    expect(links.length === 1 && links[0] === next.id, 'the note has to be of the new one', links);
  });

  await step('a person in the bin is said to be gone, and nothing is written', async () => {
    const { id } = await person('34600100600');
    await rest('DELETE', `people/${id}?soft_delete=true`);
    const error = await failureOf(adapterWith().logCall({ id }, entryOf('yy-bin', 'Answered')));
    expect(error.reason === 'gone' && !error.mayBeWritten, 'it is gone', error);
  });

  await step('to erase deletes the note for ever, also from the bin, and what the timeline kept of it', async () => {
    const contact = await person('34600100700');
    // The last one, somebody deletes for ever by hand before.
    const refs = ['yy-erased', 'yy-of-the-bin', 'yy-by-hand'];
    const ids = [];
    for (const ref of refs) ids.push((await adapter.logConversation(contact, entryOf(ref, `Ana: ${SECRET}`))).id);
    const { id: keptId } = await adapter.logConversation(contact, entryOf('yy-kept', 'Answered'));
    const linesOf = (lines, noteIds) =>
      lines.filter(({ linkedRecordId, targetNoteId }) =>
        [linkedRecordId, targetNoteId].some((id) => noteIds.includes(id)),
      );

    // What the connector writes leaves in it a title that is the same for everybody.
    const written = await until('each note has to be in the timeline of the person', async () => {
      const lines = linesOf(await allLines(), ids);
      return ids.every((id) => lines.some(({ linkedRecordId }) => linkedRecordId === id)) && lines;
    });
    expect(!JSON.stringify(written).includes(SECRET), 'the timeline must not have the text yet', written);
    const titles = new Set(written.map(({ linkedRecordCachedName }) => linkedRecordCachedName).filter(Boolean));
    expect([...titles].join() === 'WhatsApp conversation', 'the title has to be the only one', [...titles]);

    // Somebody edits them in Twenty: only the text of two, and also the title of the other.
    await rest('PATCH', `notes/${ids[0]}`, { bodyV2: { markdown: 'Corrected' } });
    await rest('PATCH', `notes/${ids[1]}`, { title: `About ${SECRET}`, bodyV2: { markdown: 'Corrected' } });
    await rest('PATCH', `notes/${ids[2]}`, { bodyV2: { markdown: 'Corrected' } });
    // The last one: when its line is there, Twenty has written also the ones before.
    await rest('PATCH', `notes/${keptId}`, { bodyV2: { markdown: 'Corrected' } });
    const keptIsEdited = async () =>
      (await allLines()).some((line) => line.targetNoteId === keptId && JSON.stringify(line).includes('Answered'));
    await until('the timeline has to have the last edition', keptIsEdited);
    const edited = await until('the timeline has to keep what was edited', async () => {
      const lines = linesOf(await allLines(), ids).filter((line) => JSON.stringify(line).includes(SECRET));
      return ids.every((id) => linesOf(lines, [id]).length) && lines.some((line) => line.targetPersonId) && lines;
    });
    const fields = edited.flatMap((line) => Object.keys(line).filter((f) => JSON.stringify(line[f]).includes(SECRET)));

    const all = await allLines();
    const before = linesOf(all, ids.slice(0, 2)).map(({ id }) => id);
    // The ones that lose what says of which note they are, when the note is deleted by hand.
    const own = all.filter(({ targetNoteId }) => targetNoteId === ids[2]).map(({ id }) => id);
    await rest('DELETE', `notes/${ids[1]}?soft_delete=true`);
    await rest('DELETE', `notes/${ids[2]}`);
    const remains = [];
    for (const ref of refs)
      if ((await adapter.removeEntry(contact, { ref, kind: 'conversation' })).mayRemain) remains.push(ref);
    expect(remains.join() === 'yy-by-hand', 'it has to say that only of the last one something can remain', remains);
    // Its id is free again only if Twenty does not keep it.
    for (const id of ids) {
      const { status } = await rest('POST', 'notes', { id, title: 'The same id' });
      expect(status === 201, 'the id has to be free', status);
    }
    await sleep(3_000);
    const after = await allLines();
    const stay = after.filter((line) => before.includes(line.id) || JSON.stringify(line).includes(SECRET));
    expect(!stay.length, 'nothing of the notes has to be in the timeline', stay);
    expect(linesOf(after, [keptId]).length, 'the lines of the other note have to stay', after.length);
    const left = after.filter(({ targetPersonId }) => targetPersonId === contact.id).map(filled);
    const orphans = after.filter(({ id }) => own.includes(id)).map(filled);

    await adapter.removeContact(contact);
    const { status } = await rest('GET', `people/${contact.id}?depth=0`);
    expect(status === 404, 'the person has to be gone', status);
    const again = await rest('POST', 'people', { id: contact.id, name: { firstName: 'The same id' } });
    expect(again.status === 400, 'the person has to be in the bin, with their id', again.status);
    const kept = `Of the one deleted by hand, it keeps ${orphans.length} lines and shows ${JSON.stringify(orphans)}`;
    const where = [...new Set(fields)].join(', ');
    return `${before.length} lines, with the text in ${where}. ${kept}. The person has now ${JSON.stringify(left)}`;
  });

  await step('a note that Twenty says is not there, and has its link, is not taken for deleted', async () => {
    const contact = await person('34600100800');
    const entry = { ref: 'yy-hidden', kind: 'call' };
    const { id } = await adapter.logCall(contact, entryOf(entry.ref, 'Answered'));
    const text = JSON.stringify({ error: 'NotFoundException', messages: ['Record not found'] });
    cutter.cut = ({ method, url: path }) =>
      method === 'DELETE' && path.startsWith('/rest/notes/') ? { status: 404, text } : undefined;
    const error = await failureOf(adapter.removeEntry(contact, entry));
    expect(error.reason === 'refused' && /cannot see it/.test(error.message), 'it has to be said', error.message);
    cutter.cut = undefined;
    expect(await noteOf(id), 'the note has to be there', id);
    await adapter.removeEntry(contact, entry);
    expect(!(await noteOf(id)), 'the note has to be gone', id);
    return error.message;
  });

  await step('a key that loses a part of its role says so, and leaves the note', async () => {
    const role = await openRole();
    secrets.push(role.token);
    const own = adapterWith(role.token);
    const said = [];
    /** Tries to erase a note after a change of the role. `asks` is what shows that Twenty already knows of it. */
    async function tryWith(what, ref, change, asks, expected, restore) {
      const { contact } = await own.findOrCreateContact({ phone: '34600100900', name: 'Ana' });
      const { id } = await own.logCall(contact, entryOf(ref, 'Answered'));
      await change();
      const { status } = await until(`Twenty has to know that the key ${what}`, async () => {
        const answer = await rest(...asks(id));
        return answer.status >= 400 && answer;
      });
      const error = await failureOf(own.removeEntry(contact, { ref, kind: 'call' }));
      const isSaid = error.reason === 'refused' && error.status === 403 && expected.test(error.message);
      expect(isSaid, `it has to be refused, as ${expected}`, error.message);
      expect(await noteOf(id), 'the note has to be there', id);
      said.push(`${what}: it is answered ${status}, and says "${error.message}"`);
      await restore();
      let last = '';
      await until(
        'with its role again, it has to be erased',
        () =>
          own.removeEntry(contact, { ref, kind: 'call' }).then(
            () => true,
            ({ message }) => void (last = message),
          ),
        () => `${last}. Before: ${said.join('; ')}`,
      );
      expect(!(await noteOf(id)), 'the note has to be gone', id);
    }
    const nobody = '00000000-0000-4000-8000-000000000000';
    await tryWith(
      ...['cannot see the notes', 'yy-role-notes', () => role.allow('note', { reads: false, destroys: false })],
      (id) => ['GET', `notes/${id}?depth=0`, undefined, role.token],
      /cannot destroy notes$/,
      () => role.allow('note', { reads: true, destroys: true }),
    );
    await tryWith(
      ...['can destroy only the notes', 'yy-role-timeline', () => role.destroysAll(false)],
      () => ['DELETE', `timelineActivities?filter=id[eq]:"${nobody}"`, undefined, role.token],
      /timelineActivities/,
      async () => {
        const why = await role.allow('timelineActivity', { reads: true, destroys: true }).then(
          () => undefined,
          ({ message }) => message,
        );
        said.push(why ? `it needs to destroy everything: ${why}` : 'it is enough to destroy also the timeline');
        if (why) await role.destroysAll(true);
      },
    );
    return said.join('; ');
  });

  await step('to erase what is no longer there is not an error', async () => {
    await adapter.removeEntry({ id: '' }, { ref: 'yy-never', kind: 'call' });
  });

  for (const [what, token] of [
    ['that is not of Twenty', 'not-a-key'],
    ['that expired', expiredKey],
    ['that was taken back', revokedKey],
  ])
    await step(`a key ${what} is a problem of the key`, async () => {
      if (token === expiredKey) await sleep(3_000);
      const error = await failureOf(adapterWith(token).findOrCreateContact({ phone: PHONE }));
      expect(error.reason === 'key', 'it has to be a problem of the key', { ...error, message: error.message });
      return error.message;
    });

  // The last one: it uses all the requests of a minute.
  await step('when the requests are used up, Twenty says how long to wait', async () => {
    const ask = () => fetch(`${url}/rest/people?limit=1&depth=0`, { headers: { authorization: `Bearer ${key}` } });
    const useUp = async () => {
      const statuses = [];
      for (let i = 0; i < 130 && statuses.at(-1) !== 429; i++) {
        const answer = await ask();
        await answer.text();
        statuses.push(answer.status);
      }
      expect(statuses.at(-1) === 429, 'there has to be a limit', statuses.length);
    };
    // Twenty gives one more each 0.6 seconds, and on a slow computer it is there before the connector asks.
    let refusal;
    for (let i = 0; i < 5 && !refusal; i++) {
      await useUp();
      refusal = await adapterWith()
        .findOrCreateContact({ phone: PHONE })
        .then(
          () => undefined,
          (error) => error,
        );
    }
    expect(refusal, 'the connector has to be refused', undefined);
    const { reason, retryAfterMs, message } = refusal;
    expect(reason === 'wait' && retryAfterMs > 0 && retryAfterMs <= 60_000, 'it has to wait', { reason, retryAfterMs });
    return `${message}, ${retryAfterMs / 1000} s`;
  });

  await cutter.stop();
  return wrong;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const url = process.env.TWENTY_URL;
  try {
    const workspace = await openWorkspace(url);
    console.log('the workspace and its keys are ready');
    const wrong = await rehearse({ url, ...workspace });
    console.log(wrong ? `${wrong} steps went wrong` : 'everything went well');
    process.exitCode = wrong ? 1 : 0;
  } catch (error) {
    console.error(`It could not begin: ${error.message}`);
    process.exitCode = 1;
  }
}
