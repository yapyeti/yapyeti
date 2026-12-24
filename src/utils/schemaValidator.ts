import type { JSONSchema7 } from 'json-schema';
import { CustomProperty, Schema, Validator, ValidatorResult } from 'jsonschema';

/** The same text for two values that JSON has for equal, whatever the order of their fields. */
function textOf(value: unknown): string {
  return JSON.stringify(value, (_key, inner) =>
    inner && typeof inner === 'object' && !Array.isArray(inner)
      ? // As a list, a field named `__proto__` is one more.
        {
          fields: Object.keys(inner)
            .sort()
            .map((name) => [name, inner[name]]),
        }
      : inner,
  );
}

/** That of the library, in one pass. */
const uniqueItems: CustomProperty = (instance, schema, options, ctx) => {
  const result = new ValidatorResult(instance, schema, options, ctx);
  if (schema.uniqueItems !== true || !Array.isArray(instance) || instance.length < 2) return result;

  const refuse = (message: string) => result.addError({ name: 'uniqueItems', message, argument: undefined });
  try {
    if (new Set(instance.map(textOf)).size < instance.length) refuse('contains duplicate item');
  } catch (error) {
    // The items have so many levels that they cannot be written: it is the request that is wrong, not the server.
    if (!(error instanceof RangeError)) throw error;
    refuse('has items with too many levels');
  }
  return result;
};

/**
 * As `validate` of jsonschema, but for two rare cases of `uniqueItems`: an empty list and an empty object are not the
 * same item, and a number too big for JavaScript is the same as null.
 */
export function validate(instance: unknown, schema: JSONSchema7): ValidatorResult {
  const validator = new Validator();
  validator.attributes.uniqueItems = uniqueItems;
  return validator.validate(instance, schema as Schema);
}
