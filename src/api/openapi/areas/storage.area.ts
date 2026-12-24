import { s3Schema, s3UrlSchema } from '@api/integrations/storage/s3/validate/s3.schema';

import { Area, examples } from '../description';

export const storageArea: Area = {
  name: 'Storage',
  description: 'The files of the messages, kept in S3 or MinIO. Only with `S3_ENABLED=true` on the server.',
  routes: {
    'POST /s3/getMedia/:instanceName': {
      summary: 'Find stored files',
      details:
        'By `type`, `id`, `messageId` or several of them. In a WhatsApp Web instance the types are `imageMessage`, `videoMessage`, `audioMessage`, `documentMessage`, `stickerMessage` and `ptvMessage`. In the official API, `image`, `video`, `audio` and `document`: stickers are not stored.',
      schema: s3Schema,
      example: { type: 'imageMessage' },
      status: 201,
      returns: 'The files and the messages they came in.',
      errors: { 400: 'The data is not valid, or there is no such file.' },
    },
    'POST /s3/getMediaUrl/:instanceName': {
      summary: 'Get a link to a stored file',
      details: 'The link works for 7 days, or for the seconds of `expiry`.',
      schema: s3UrlSchema,
      example: { id: examples.id, expiry: 3600 },
      returns: 'The link in `mediaUrl`, and the file.',
      errors: { 400: 'The data is not valid, or there is no such file.' },
    },
  },
};
