import { writeFileSync } from 'node:fs';

/**
 * Tells the failures that already have an owner from the rest.
 *
 * `failures`: `[{ test: 'file > name', messages }]`. `known`: `{ 'file > name': { id, message } }`. Every error of the
 * test must carry that message: if it also breaks for another reason, it is a new failure. Any error has an empty message
 * in it, so a known failure without one is refused.
 */
export function reviewTests(failures, known) {
  const silent = Object.keys(known).filter((test) => !known[test].message?.trim());
  if (silent.length) throw new Error(`A known failure needs its message: ${silent.join(', ')}`);
  const isKnown = ({ test, messages }) =>
    !!known[test] && messages.length > 0 && messages.every((message) => message.includes(known[test].message));
  return { fresh: failures.filter((failure) => !isKnown(failure)), accepted: failures.filter(isKnown) };
}

/** Vitest reporter. The JSON one leaves out why a test ran out of time, and the errors outside the tests. */
export default class FailuresReporter {
  onTestRunEnd(modules, unhandled) {
    const failures = modules.flatMap((module) => {
      const file = module.moduleId.replace(`${process.cwd()}/`, '');
      const texts = (errors) => errors.map(({ message }) => message);
      const broken = [module, ...module.children.allSuites()].filter((suite) => suite.errors().length);
      return [
        ...broken.map((suite) => ({ test: file, messages: texts(suite.errors()) })),
        ...[...module.children.allTests('failed')].map((test) => ({ test: `${file} > ${test.fullName}`, messages: texts(test.result().errors) })),
      ];
    });
    failures.push(...unhandled.map(({ message }) => ({ test: 'outside the tests', messages: [message] })));
    writeFileSync(process.env.TEST_FAILURES, JSON.stringify(failures));
  }
}
