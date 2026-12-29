import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

/**
 * Leaves the client of `sdk/typescript` where Node looks for a package. It is not published yet, and to install it
 * from its folder needs the compiler. When it is published, it will be a dependency like any other.
 */

const from = new URL('../../sdk/typescript/', import.meta.url);
const to = new URL('./node_modules/@yapyeti/sdk/', import.meta.url);

mkdirSync(new URL('dist/', to), { recursive: true });
for (const name of readdirSync(new URL('src/', from))) {
  const source = readFileSync(new URL(`src/${name}`, from), 'utf8');
  writeFileSync(new URL(`dist/${name.replace(/\.ts$/, '.js')}`, to), stripTypeScriptTypes(source));
}
cpSync(new URL('package.json', from), new URL('package.json', to));
