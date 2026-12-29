/** Asks the connector that runs in this computer: `node ctl.mjs status`. */

const USE = `Use:
  node ctl.mjs status                       how it goes
  node ctl.mjs waiting                      who can be several contacts, and which ones
  node ctl.mjs decide <phone> <contact id>  this phone is of this contact
  node ctl.mjs decide <phone> new           it is none of them: create it
  node ctl.mjs record <phone>               the address of the record in the CRM
  node ctl.mjs erase <phone> [--contact]    erase a person, also their contact if the connector created it

Instead of the phone, person:12 is the person with the id 12 in what "waiting" or "erase" answers.`;

const [command, given = '', extra] = process.argv.slice(2);
const who = /^person:\d+$/.test(given) ? { person: Number(given.slice('person:'.length)) } : { phone: given };
const requests = {
  status: () => ['GET'],
  waiting: () => ['GET'],
  decide: () => ['POST', extra === 'new' ? { ...who, isNew: true } : { ...who, contactId: extra }],
  record: () => ['POST', who],
  erase: () => ['POST', { ...who, contact: extra === '--contact' }],
};

if (!Object.hasOwn(requests, command ?? '')) {
  console.error(USE);
  process.exit(1);
}

const [method, body] = requests[command]();
const { PORT = '8094', CONNECTOR_TOKEN = '' } = process.env;
try {
  const answer = await fetch(`http://127.0.0.1:${PORT}/${command}`, {
    method,
    headers: { authorization: `Bearer ${CONNECTOR_TOKEN}` },
    body: body && JSON.stringify(body),
  });
  console.log(JSON.stringify(await answer.json(), null, 2));
  if (!answer.ok) process.exitCode = 1;
} catch {
  console.error(`The connector does not answer on port ${PORT}`);
  process.exitCode = 1;
}
