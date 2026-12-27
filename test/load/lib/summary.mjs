const STEPS = [
  ['Prepare', 'prepare'],
  ['Types', 'types'],
  ['Lint', 'lint'],
  ['Build', 'build'],
  ['Unit tests', 'unit'],
  ['Integration tests', 'integration'],
  ['Image from zero', 'image'],
  ['Secrets', 'secrets'],
  ['Dependencies', 'dependencies'],
  ['Load', 'load'],
  ['Soak', 'soak'],
];

// The colours of the terminal, which the logs keep.
const plain = (text) => text.replace(/\u001b\[[0-9;]*m/g, '');

/** The line of the log of each step that says the most. */
const HIGHLIGHTS = {
  unit: /^\s*(Tests|Test Files|known|no longer failing,) .*/gm,
  integration: /^\s*(Tests|Test Files) .*/gm,
  image: /^(\d+ migrations applied|image: .*|known .*|skipped .*|RED .*|ok .*no longer fails.*)$/gm,
  secrets: /^(commits checked.*|known .*|.*(no leaks found|leaks found).*)$/gm,
  dependencies: /^(high or critical|gone) .*$/gm,
};

const highlight = (step, log) => (plain(log).match(HIGHLIGHTS[step]) ?? []).map((line) => line.trim()).join('; ');

/** What gate.sh left behind: the exit code of the step. 130 and 143, somebody stopped it: another step had already failed. */
function outcome(code) {
  if (code === '') return 'not run';
  if (code === '130' || code === '143') return 'stopped';
  return code === '0' ? 'ok' : '**RED**';
}

/**
 * What the run was not asked to do: without it, it can still be green. By hand nobody says what was asked for, so a step
 * that left something behind counts too.
 */
function leftOut({ profile, soakMinutes, read }) {
  const steps = profile === 'none' ? ['load', 'soak'] : Number(soakMinutes) ? [] : ['soak'];
  return steps.filter((step) => !read(`${step}.exit`) && !read(`${step}.log`));
}

/** One page: the verdict first, then every step, the measures and, if something failed, the end of its log. */
export function summarize({ branch, commit, bench, profile, soakMinutes, read }) {
  const skipped = leftOut({ profile, soakMinutes, read });
  const rows = STEPS.filter(([, step]) => step !== 'soak' || !skipped.includes(step)).map(([title, step]) => {
    const log = read(`${step}.log`);
    return { title, step, log, result: outcome(read(`${step}.exit`)), detail: highlight(step, log) };
  });
  const failed = rows.find(({ result }) => result === '**RED**');
  const pending = rows.filter(({ result, step }) => result !== 'ok' && !skipped.includes(step));
  // The log of the load repeats its table.
  const isLoad = ({ step }) => step === 'load' || step === 'soak';
  const tables = rows.filter(isLoad).map(({ title, step }) => ({ title, text: read(`${step}.md`) })).filter(({ text }) => text);
  const logs = rows.filter((row) => !isLoad(row)).map(({ log }) => log);
  const known = [...tables.map(({ text }) => text), ...logs].join('\n').match(/\| known failure|^known /gm)?.length ?? 0;

  const isPartial = tables.some(({ text }) => text.startsWith('Only a part'));
  let verdict = 'RED: the run did not finish';
  if (failed) verdict = `RED: ${failed.title}`;
  else if (!pending.length) {
    const notes = [skipped.includes('load') && 'without load', isPartial && 'with only a part of the load', known && `with ${known} known failures`];
    verdict = ['GREEN', ...notes.filter(Boolean)].join(', ');
  }
  const lines = [
    `# ${verdict}`,
    '',
    `Branch \`${branch}\`, commit ${commit || 'unknown'}${bench ? ` (${bench})` : ''}`,
    '',
    ...(read('changed.txt') ? [`**This branch changes the gate that judges it, review it:** ${read('changed.txt').replaceAll('\n', ', ')}`, ''] : []),
    '| Step | Result | |',
    '|---|---|---|',
    ...rows.map(({ title, result, detail }) => `| ${title} | ${result} | ${detail} |`),
  ];
  for (const { title, text } of tables) lines.push('', `## ${title}`, '', text);
  if (failed && !tables.some(({ title }) => title === failed.title)) {
    const tail = plain(failed.log).split('\n').slice(-40).join('\n');
    lines.push('', `## End of the log: ${failed.title}`, '', '```', tail, '```');
  }
  return `${lines.join('\n')}\n`;
}
