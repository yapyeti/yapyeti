import fs from 'fs';

const { version } = JSON.parse(fs.readFileSync('./package.json', 'utf8'));

/** The names that people see. The ones that programs use (routes, variables, tables, prefixes, events) do not change. */
export const PRODUCT = {
  NAME: 'YapYeti',
  VERSION: version as string,
  /** What was written for this version works with this one. */
  COMPATIBLE_WITH: 'Evolution API 2.4.0',
  /**
   * Condition 1.b of LICENSE: whoever runs the system has to see it. It is in `GET /`, at the top of `/docs` and in the
   * log at start. Do not remove it from any of them.
   */
  NOTICE: 'This system uses Evolution API',
};

/** Straight to the output: with LOG_LEVEL=ERROR the log would leave it out. */
export function announce() {
  console.log(`${PRODUCT.NAME} v${PRODUCT.VERSION}. ${PRODUCT.NOTICE}.`);
}
