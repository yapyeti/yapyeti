// Where the load may go. Shared by k6 and Node, so it uses no API of either.

/** `api` and `sink` are the names of the containers of test/load/compose.yaml. */
const ALLOWED = /^http:\/\/(127\.0\.0\.1|localhost|api|sink)(:[0-9]{1,5})?$/;

/** Returns the address when the load may go there; throws otherwise. No address outside the bench is ever valid. */
export function assertBenchTarget(url) {
  if (typeof url !== 'string' || !ALLOWED.test(url)) {
    throw new Error(`Refusing to load ${JSON.stringify(url)}: only 127.0.0.1, localhost or the bench itself`);
  }
  return url;
}

/** The server that says it is the bench must be the one that gets the load. */
export function assertSameServer(api, bench) {
  const host = (url) => assertBenchTarget(url).split(':')[1];
  if (host(api) !== host(bench)) throw new Error(`Refusing to load ${api}: the bench is ${bench}`);
}
