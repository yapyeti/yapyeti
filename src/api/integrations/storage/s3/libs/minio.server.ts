// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { ConfigService, S3 } from '@config/env.config';
import { Logger } from '@config/logger.config';
import { BadRequestException } from '@exceptions';
import * as MinIo from 'minio';
import { join } from 'path';
import { Readable, Transform } from 'stream';

const logger = new Logger('S3 Service');

const BUCKET = new ConfigService().get<S3>('S3');

interface Metadata extends MinIo.ItemBucketMetadata {
  'Content-Type': string;
}

const minioClient = (() => {
  if (BUCKET?.ENABLE) {
    return new MinIo.Client({
      endPoint: BUCKET.ENDPOINT,
      port: BUCKET.PORT,
      useSSL: BUCKET.USE_SSL,
      accessKey: BUCKET.ACCESS_KEY,
      secretKey: BUCKET.SECRET_KEY,
      region: BUCKET.REGION,
    });
  }
})();

const bucketName = BUCKET.BUCKET_NAME;

const bucketExists = async () => {
  if (minioClient) {
    try {
      const list = await minioClient.listBuckets();
      return list.find((bucket) => bucket.name === bucketName);
    } catch {
      return false;
    }
  }
};

// The bucket stays private: files are served with signed URLs. The policy of an existing bucket is left as it is.
const createBucket = async () => {
  if (minioClient) {
    try {
      const exists = await bucketExists();
      if (!exists) {
        await minioClient.makeBucket(bucketName);
      }
      logger.info(`S3 Bucket ${bucketName} - ON`);
      return true;
    } catch (error) {
      logger.error('S3 ERROR:');
      logger.error(error);
      return false;
    }
  }
};

createBucket();

const uploadFile = async (fileName: string, file: Buffer | Transform | Readable, size: number, metadata: Metadata) => {
  if (minioClient) {
    const objectName = join('evolution-api', fileName);
    try {
      metadata['custom-header-application'] = 'evolution-api';
      return await minioClient.putObject(bucketName, objectName, file, size, metadata);
    } catch (error) {
      logger.error(error);
      return error;
    }
  }
};

const getObjectUrl = async (fileName: string, expiry?: number) => {
  if (minioClient) {
    try {
      const objectName = join('evolution-api', fileName);
      if (expiry) {
        return await minioClient.presignedGetObject(bucketName, objectName, expiry);
      }
      return await minioClient.presignedGetObject(bucketName, objectName);
    } catch (error) {
      throw new BadRequestException(error?.message);
    }
  }
};

const uploadTempFile = async (
  folder: string,
  fileName: string,
  file: Buffer | Transform | Readable,
  size: number,
  metadata: Metadata,
) => {
  if (minioClient) {
    const objectName = join(folder, fileName);
    try {
      metadata['custom-header-application'] = 'evolution-api';
      return await minioClient.putObject(bucketName, objectName, file, size, metadata);
    } catch (error) {
      logger.error(error);
      return error;
    }
  }
};

const deleteFile = async (folder: string, fileName: string) => {
  if (minioClient) {
    const objectName = join(folder, fileName);
    try {
      return await minioClient.removeObject(bucketName, objectName);
    } catch (error) {
      logger.error(error);
      return error;
    }
  }
};

/** With the slash: without it, it is also the start of others. */
const instanceFolder = (instanceId: string) => `evolution-api/${instanceId}/`;

/** Deletes everything kept under the folder of an instance, and nothing else. Returns how many files there were. */
const deleteInstanceFiles = async (instanceId: string): Promise<number> => {
  if (!minioClient) return 0;
  // An empty id, or a part of a path, would be the folder of the others.
  if (!/^[\w-]+$/.test(instanceId ?? '')) throw new Error('Not the id of an instance');

  let deleted = 0;
  let names: string[] = [];
  const flush = async () => {
    if (!names.length) return;
    // Only the ones it could not delete, each one as { Key, Code, Message }: the type of the library says otherwise.
    const failed = (await minioClient.removeObjects(bucketName, names)) as { Code?: string }[];
    if (failed.length) throw new Error(`${failed.length} files were refused: ${failed[0]?.Code}`);
    deleted += names.length;
    names = [];
  };
  for await (const { name } of minioClient.listObjectsV2(bucketName, instanceFolder(instanceId), true)) {
    names.push(name);
    if (names.length >= 1000) await flush();
  }
  await flush();
  return deleted;
};

export { BUCKET, deleteFile, deleteInstanceFiles, getObjectUrl, uploadFile, uploadTempFile };
