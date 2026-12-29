import { withoutSecrets } from './src/redact.mjs';
import { readCrm } from './src/settings.mjs';

/**
 * Whether the CRM answers with this key, before anything is logged: `node --env-file=.env check.mjs`. It only reads: it
 * creates and changes nothing, and it does not show what it reads.
 */

let clean = (text) => text;
try {
  const { secrets, create } = await readCrm(process.env);
  clean = withoutSecrets(secrets);
  const adapter = create();
  const account = await adapter.accountId().catch(() => undefined);
  const results = await adapter.check();

  console.log(`${adapter.name} (${adapter.account}, account ${account ?? 'not known'}), only reading:`);
  for (const { what, problem } of results) console.log(clean(problem ? `  NO  ${what}: ${problem}` : `  ok  ${what}`));
  console.log('Nothing was written, so it is not known whether this key can write.');
  if (results.some(({ problem }) => problem)) process.exitCode = 1;
} catch (error) {
  console.error(clean(`It cannot be checked: ${error.message}`));
  process.exitCode = 1;
}
