// Writes the notices of the npm packages that are in the image: name, version, licence, where its code is and the licence
// files that the package brings. Most licences ask for their text to travel with the program: for a package that brings
// none, npm-texts.json names those of ./licenses that go with it. What is left without any is marked, so that
// check-texts.sh stops the publication.
//
//   node Docker/image/notices.mjs <node_modules> <file to write>
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [modules, target] = process.argv.slice(2);
const found = new Map();
const kept = JSON.parse(readFileSync(new URL('./npm-texts.json', import.meta.url), 'utf8'));
const keptFolder = fileURLToPath(new URL('./licenses/', import.meta.url));

// A key that ends in / or - stands for the whole family: the packages of each platform, above all.
const keptFor = (name) =>
  Object.entries(kept)
    .filter(([key]) => (/[/-]$/.test(key) ? name.startsWith(key) : name === key))
    .flatMap(([, files]) => files)
    .filter((file) => existsSync(join(keptFolder, file)));

function walk(folder) {
  if (!existsSync(folder)) return;
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const path = join(folder, entry.name);
    if (entry.name.startsWith('@')) walk(path);
    else {
      const manifest = join(path, 'package.json');
      if (existsSync(manifest)) add(path, JSON.parse(readFileSync(manifest, 'utf8')));
      walk(join(path, 'node_modules'));
    }
  }
}

// What has the name of a licence can be a folder, with those of what the package carries inside.
const filesOf = (path) =>
  statSync(path).isDirectory() ? readdirSync(path).flatMap((name) => filesOf(join(path, name))) : [path];

function add(path, { name, version, license, licenses, repository, homepage, author }) {
  const files = readdirSync(path).filter(
    (file) => /^(licen[cs]e|copying|notice|third.?party)/i.test(file) && !/\.(js|ts|json)$/i.test(file),
  );
  const texts = files
    .flatMap((file) => filesOf(join(path, file)))
    .sort()
    .map((file) => readFileSync(file, 'utf8').trim());
  found.set(`${name}@${version}`, {
    licence: license?.type ?? license ?? licenses?.map(({ type }) => type).join(' OR ') ?? 'not said in package.json',
    source: repository?.url ?? repository ?? homepage ?? `https://www.npmjs.com/package/${name}/v/${version}`,
    author: author?.name ?? author,
    texts,
    with: keptFor(name),
    // A NOTICE goes with the licence: it is not the licence.
    licensed: files.some((file) => !/^notice/i.test(file)),
  });
}

walk(modules);
const sections = [...found]
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([id, { licence, source, author, texts, licensed, with: files }]) =>
    [
      `## ${id}`,
      `Licence: ${licence}`,
      `Source: ${source}`,
      ...(author ? [`Author: ${author}`] : []),
      ...files.map((file) => `Licence text: texts/${file}`),
      ...(licensed || files.length ? [] : ['No licence text found for this package.']),
      ...texts.map((text) => `\n\`\`\`\n${text}\n\`\`\``),
    ].join('\n'),
  );
writeFileSync(target, `# npm packages in this image (${found.size})\n\n${sections.join('\n\n')}\n`);
