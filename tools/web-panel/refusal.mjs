/**
 * What the page is told when something cannot be done: a status and a code from the list in API.md, never a text of others.
 * `more` goes beside the code, as what there is now of something that another person changed.
 */
export class Refusal extends Error {
  constructor(status, code, retryAfter, more) {
    super(code);
    Object.assign(this, { status, code, retryAfter, more });
  }
}
