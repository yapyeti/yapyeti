import { validate } from 'jsonschema';
import { expect, it } from 'vitest';

import { presenceOnlySchema } from '@validate/validate.schema';

it('the presence of the account is only online or offline', () => {
  const isValid = (presence: string) => validate({ presence }, presenceOnlySchema).valid;
  expect(['available', 'unavailable', 'composing', 'recording', 'paused'].map(isValid)).toEqual([true, true, false, false, false]);
});
