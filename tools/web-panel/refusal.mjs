/** What the page is told when something cannot be done: a status and a code from the list in API.md, never a text of others. */
export class Refusal extends Error {
  constructor(status, code, retryAfter) {
    super(code);
    Object.assign(this, { status, code, retryAfter });
  }
}
