import { YapYeti } from '@yapyeti/sdk';
import { Connector } from './src/connector.mjs';
import { createControl } from './src/control.mjs';
import { readSettings } from './src/settings.mjs';

const MB = 1024 * 1024;

async function settingsOrExit() {
  try {
    return await readSettings(process.env);
  } catch (error) {
    console.error(`The connector cannot start: ${error.message}`);
    process.exit(1);
  }
}

const settings = await settingsOrExit();
const yapyeti = new YapYeti({ ...settings.yapyeti, maxAnswerBytes: 16 * MB, timeoutMs: 60_000 });
const connector = new Connector({ settings, yapyeti, adapter: settings.createAdapter() });
const control = createControl(connector, settings);

control.listen(settings.port, settings.host, () => {
  const address = control.address();
  const port = typeof address === 'object' ? address?.port : address;
  connector.log(`CRM connector of "${settings.instance}" with ${connector.adapter.name}, listening on ${port}`);
});

for (const signal of ['SIGTERM', 'SIGINT'])
  process.once(signal, () => {
    connector.stop();
    control.close();
    control.closeAllConnections();
  });

await connector.start();
