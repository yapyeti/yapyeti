// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { ICache } from '@api/abstract/abstract.cache';
import { Logger } from '@config/logger.config';
import { BufferJSON } from 'baileys';

export class CacheService {
  private readonly logger = new Logger('CacheService');

  constructor(private readonly cache: ICache) {
    if (cache) {
      this.logger.verbose(`cacheservice created using cache engine: ${cache.constructor?.name}`);
    } else {
      this.logger.verbose(`cacheservice disabled`);
    }
  }

  async get(key: string): Promise<any> {
    if (!this.cache) {
      return;
    }
    return this.cache.get(key);
  }

  public async hGet(key: string, field: string) {
    if (!this.cache) {
      return null;
    }
    try {
      const data = await this.cache.hGet(key, field);

      if (data) {
        return JSON.parse(data, BufferJSON.reviver);
      }

      return null;
    } catch (error) {
      this.logger.error(error);
      return null;
    }
  }

  async set(key: string, value: any, ttl?: number) {
    if (!this.cache) {
      return;
    }
    // Not waited for: whoever stores something does not stop when Redis is slow.
    void this.store(key, value, ttl);
  }

  private async store(key: string, value: any, ttl?: number) {
    try {
      await this.cache.set(key, value, ttl);
    } catch (error) {
      this.logger.error(`Not stored in the cache: ${error?.message}`);
    }
  }

  public async hSet(key: string, field: string, value: any) {
    if (!this.cache) {
      return;
    }
    try {
      const json = JSON.stringify(value, BufferJSON.replacer);

      await this.cache.hSet(key, field, json);
    } catch (error) {
      this.logger.error(error);
    }
  }

  /** For what is stored nowhere else, like the keys of a session: whoever stores it must know when it is not. */
  public async hSetOrThrow(key: string, field: string, value: any) {
    if (!this.cache) throw new Error('There is no Redis to store it: check CACHE_REDIS_URI');

    await this.cache.hSet(key, field, JSON.stringify(value, BufferJSON.replacer));
  }

  /** Null only when nothing is stored. */
  public async hGetOrThrow(key: string, field: string) {
    if (!this.cache) throw new Error('There is no Redis to read it from: check CACHE_REDIS_URI');

    const data = await this.cache.hGetOrThrow(key, field);
    return data ? JSON.parse(data, BufferJSON.reviver) : null;
  }

  async has(key: string) {
    if (!this.cache) {
      return;
    }
    return this.cache.has(key);
  }

  async delete(key: string) {
    if (!this.cache) {
      return;
    }
    return this.cache.delete(key);
  }

  async hDelete(key: string, field: string) {
    if (!this.cache) {
      return false;
    }
    try {
      await this.cache.hDelete(key, field);
      return true;
    } catch (error) {
      this.logger.error(error);
      return false;
    }
  }

  async hFields(key: string, prefix: string): Promise<string[]> {
    if (!this.cache) {
      return [];
    }
    return this.cache.hFields(key, prefix);
  }

  async deleteAll(appendCriteria?: string) {
    if (!this.cache) {
      return;
    }
    return this.cache.deleteAll(appendCriteria);
  }

  async keys(appendCriteria?: string) {
    if (!this.cache) {
      return;
    }
    return this.cache.keys(appendCriteria);
  }
}
