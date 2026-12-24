// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { ICache } from '@api/abstract/abstract.cache';
import { CacheConf, CacheConfRedis, ConfigService } from '@config/env.config';
import { Logger } from '@config/logger.config';
import { BufferJSON } from 'baileys';
import { RedisClientType } from 'redis';

import { redisClient } from './rediscache.client';

/** For a pattern of Redis that must match only this text. */
const literal = (text: string) => text.replace(/[*?[\]\\]/g, '\\$&');

export class RedisCache implements ICache {
  private readonly logger = new Logger('RedisCache');
  private client: RedisClientType;
  private conf: CacheConfRedis;

  constructor(
    private readonly configService: ConfigService,
    private readonly module: string,
  ) {
    this.conf = this.configService.get<CacheConf>('CACHE')?.REDIS;
    this.client = redisClient.getConnection();
  }
  async get(key: string): Promise<any> {
    try {
      return JSON.parse((await this.client.get(this.buildKey(key))) as string);
    } catch (error) {
      this.logger.error(error);
    }
  }

  async hGet(key: string, field: string) {
    try {
      const data = (await this.client.hGet(this.buildKey(key), field)) as string;

      if (data) {
        return JSON.parse(data, BufferJSON.reviver);
      }

      return null;
    } catch (error) {
      this.logger.error(error);
    }
  }

  async hFields(key: string, prefix: string) {
    try {
      const match = `${literal(prefix)}*`;
      // HSCAN can return the same field more than once while the hash is rehashed.
      const fields = new Set<string>();
      for await (const entries of this.client.hScanIterator(this.buildKey(key), { MATCH: match, COUNT: 500 })) {
        for (const { field } of entries) fields.add(field.toString());
      }

      return [...fields];
    } catch (error) {
      this.logger.error(error);
      return [];
    }
  }

  async set(key: string, value: any, ttl?: number) {
    try {
      await this.client.setEx(this.buildKey(key), ttl || this.conf?.TTL, JSON.stringify(value));
    } catch (error) {
      this.logger.error(error);
    }
  }

  /** Throws when it is not stored: `CacheService` decides whether that matters. */
  async hSet(key: string, field: string, value: any) {
    const json = JSON.stringify(value, BufferJSON.replacer);

    await this.client.hSet(this.buildKey(key), field, json);
  }

  /** As `hGet`, for what cannot be taken for missing when Redis fails. */
  async hGetOrThrow(key: string, field: string) {
    const data = (await this.client.hGet(this.buildKey(key), field)) as string;

    return data ? JSON.parse(data, BufferJSON.reviver) : null;
  }

  async has(key: string) {
    try {
      return (await this.client.exists(this.buildKey(key))) > 0;
    } catch (error) {
      this.logger.error(error);
    }
  }

  async delete(key: string) {
    try {
      return await this.client.del(this.buildKey(key));
    } catch (error) {
      this.logger.error(error);
    }
  }

  async hDelete(key: string, field: string) {
    try {
      return await this.client.hDel(this.buildKey(key), field);
    } catch (error) {
      this.logger.error(error);
    }
  }

  async deleteAll(appendCriteria?: string) {
    try {
      const keys = await this.keys(appendCriteria);
      if (!keys?.length) {
        return 0;
      }

      return await this.client.del(keys);
    } catch (error) {
      this.logger.error(error);
    }
  }

  async keys(appendCriteria?: string) {
    try {
      // The criteria is the name of an instance, which can have an asterisk.
      const match = `${literal(`${this.buildKey('')}${appendCriteria ? `${appendCriteria}:` : ''}`)}*`;
      const keys: string[] = [];
      for await (const page of this.client.scanIterator({
        MATCH: match,
        COUNT: 100,
      })) {
        keys.push(...page);
      }

      return [...new Set(keys)];
    } catch (error) {
      this.logger.error(error);
    }
  }

  buildKey(key: string) {
    return `${this.conf?.PREFIX_KEY}:${this.module}:${key}`;
  }
}
