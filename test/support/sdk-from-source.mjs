// The panel of tools/web-panel imports the SDK as a package. Here it is the code of this repository, not built and not
// installed: `node --import ./test/support/sdk-from-source.mjs tools/web-panel/panel.mjs`.
import { registerHooks } from 'node:module';

const source = new URL('../../sdk/typescript/src/', import.meta.url).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@yapyeti/sdk')
      return { url: `${source}index.ts`, format: 'module-typescript', shortCircuit: true };
    if (!context.parentURL?.startsWith(source) || !specifier.startsWith('./')) return nextResolve(specifier, context);
    const url = new URL(specifier.replace(/\.js$/, '.ts'), context.parentURL).href;
    return { url, format: 'module-typescript', shortCircuit: true };
  },
});
