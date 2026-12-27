// What a person does with a guide, taken out of its Markdown. The guides carry no marks for this: they are read as a
// person reads them.
//   ```bash                       commands that they paste in the terminal
//   ```json or ```text after it   what they should see. `...` is a value that changes, and other fields can come too
//   ```js or ```python            a file that they save, with the name that its first line says
//   ```yaml                       their docker-compose.override.yaml
//   ```env                        lines that they change in `.env`

/** The blocks of code of a guide, with the line where each one starts and the headings that it is under. */
export function blocksOf(markdown) {
  const blocks = [];
  let open;
  let headings = [];
  markdown.split('\n').forEach((text, index) => {
    const fence = /^( *)```(\w*)$/.exec(text);
    if (open && fence) {
      blocks.push({ ...open, code: open.lines.map((line) => line.slice(open.indent)).join('\n') });
      open = undefined;
    } else if (open) {
      open.lines.push(text);
    } else if (fence) {
      open = { language: fence[2], indent: fence[1].length, line: index + 1, headings, lines: [] };
    } else {
      const heading = /^(#+) (.+)$/.exec(text);
      if (heading) headings = [...headings.slice(0, heading[1].length - 1), heading[2]];
    }
  });
  if (open) throw new Error(`The block of the line ${open.line} does not end`);
  return blocks.map(({ language, line, headings, code }) => ({ language, line, headings, code }));
}

const nameOf = (code) => /^(?:\/\/|#) ([\w.-]+)$/.exec(code.split('\n')[0])?.[1];

/** The steps of a guide, in order, or of some of its sections: `{ kind: 'run' | 'save' | 'settings', line, headings, … }`. */
export function stepsOf(markdown, sections) {
  const steps = [];
  for (const { language, line, headings, code } of blocksOf(markdown)) {
    if (sections && !headings.some((heading) => sections.includes(heading))) continue;
    const at = { line, headings };
    const last = steps.at(-1);
    if (language === 'bash') steps.push({ kind: 'run', ...at, code, answers: [] });
    else if (language === 'env') steps.push({ kind: 'settings', ...at, code });
    else if (language === 'yaml') steps.push({ kind: 'save', ...at, name: 'docker-compose.override.yaml', code });
    else if (['js', 'python'].includes(language) && nameOf(code))
      steps.push({ kind: 'save', ...at, name: nameOf(code), code });
    else if (['json', 'text'].includes(language) && last?.kind === 'run') last.answers.push({ language, code });
    else throw new Error(`Line ${line}: a reader cannot tell what this block of "${language}" is for`);
  }
  return steps;
}

const wildcard = (text) => text.split('...').map((part) => part.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&'));
const like = (text, seen) => new RegExp(`^${wildcard(text).join('.*')}$`, 's').test(seen);

/** If what came has everything that the guide shows, and the same where it does not say `...`. */
export function fits(shown, came) {
  if (shown === '...') return came !== undefined && came !== null && came !== '';
  if (typeof shown === 'string') return typeof came === 'string' && like(shown, came);
  if (Array.isArray(shown)) return Array.isArray(came) && shown.every((item, index) => fits(item, came[index]));
  if (!shown || typeof shown !== 'object') return shown === came;
  return !!came && typeof came === 'object' && Object.entries(shown).every(([key, value]) => fits(value, came[key]));
}

/** The JSON values of an output, where `curl` writes one next to the other and without an end of line. */
export function jsonIn(output) {
  const values = [];
  for (let start = 0; start < output.length; start++) {
    if (!'{['.includes(output[start])) continue;
    let depth = 0;
    let quoted = false;
    for (let end = start; end < output.length; end++) {
      const char = output[end];
      if (quoted) {
        if (char === '\\') end++;
        else if (char === '"') quoted = false;
      } else if (char === '"') quoted = true;
      else if ('{['.includes(char)) depth++;
      else if ('}]'.includes(char) && --depth === 0) {
        try {
          values.push(JSON.parse(output.slice(start, end + 1)));
          start = end;
        } catch {
          // Something else between brackets.
        }
        break;
      }
    }
  }
  return values;
}

/** What the guide says that is seen after a step, and was not. Without an answer in the guide, that nothing failed. */
export function missingIn(step, output) {
  const values = jsonIn(output);
  if (!step.answers.length) {
    return values
      .filter((value) => value.status >= 400)
      .map((value) => `no error, and it came ${JSON.stringify(value)}`);
  }
  const lines = output.split('\n').map((line) => line.trim());
  return step.answers.flatMap(({ language, code }) => {
    if (language === 'json') return values.some((value) => fits(JSON.parse(code), value)) ? [] : [code];
    return code.split('\n').filter((line) => line && !lines.some((seen) => like(line.trim(), seen)));
  });
}
