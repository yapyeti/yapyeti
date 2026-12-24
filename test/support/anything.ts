/** Answers any call and any property. Not a promise, so `await` returns it as it is. */
export const anything: any = new Proxy(function () {}, {
  get: (_, name) => {
    if (name === Symbol.iterator) return function* () {};
    if (name === Symbol.toPrimitive) return () => 'anything';
    return name === 'then' || typeof name === 'symbol' ? undefined : anything;
  },
  apply: () => anything,
  construct: () => anything,
});
