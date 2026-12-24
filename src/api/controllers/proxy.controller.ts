// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { isIPv6 } from 'node:net';

import { InstanceDto } from '@api/dto/instance.dto';
import { ProxyDto } from '@api/dto/proxy.dto';
import { WAMonitoringService } from '@api/services/monitor.service';
import { ProxyService } from '@api/services/proxy.service';
import { configService, type Proxy as ProxyConfig } from '@config/env.config';
import { Logger } from '@config/logger.config';
import { BadRequestException, NotFoundException } from '@exceptions';
import { cleanProxy, makeProxyAgent } from '@utils/makeProxyAgent';
import { resolvePublicHost } from '@utils/outboundAddress';
import axios from 'axios';

const logger = new Logger('ProxyController');

const TEST_ANSWER_MS = 30_000;
const MAX_TIMER_MS = 2 ** 31 - 1;

export class ProxyController {
  constructor(
    private readonly proxyService: ProxyService,
    private readonly waMonitor: WAMonitoringService,
  ) {}

  public async createProxy(instance: InstanceDto, data: ProxyDto) {
    const current = this.waMonitor.waInstances[instance.instanceName];
    if (!current) {
      throw new NotFoundException(`The "${instance.instanceName}" instance does not exist`);
    }

    if (!data?.enabled) {
      data.host = '';
      data.port = '';
      data.protocol = '';
      data.username = '';
      data.password = '';
    }

    data = await this.testedProxy(data);
    // Deleted meanwhile, and the name can be of a new one.
    if (this.waMonitor.waInstances[instance.instanceName] !== current) {
      throw new NotFoundException(`The "${instance.instanceName}" instance does not exist`);
    }

    return this.proxyService.create(instance, data);
  }

  /** What is saved is what was tested, and what the connection uses. */
  public async testedProxy(proxy: ProxyDto): Promise<ProxyDto> {
    const data = cleanProxy(proxy);
    if (data.enabled && !data.host) throw new BadRequestException('Invalid proxy');

    if (data.host) {
      const testProxy = await this.testProxy(data);
      if (!testProxy) {
        throw new BadRequestException('Invalid proxy');
      }
    }

    return data;
  }

  public async findProxy(instance: InstanceDto) {
    if (!this.waMonitor.waInstances[instance.instanceName]) {
      throw new NotFoundException(`The "${instance.instanceName}" instance does not exist`);
    }

    return this.proxyService.find(instance);
  }

  public async testProxy(proxy: ProxyDto) {
    const address = await resolvePublicHost(proxy.host);
    const testedProxy = { ...proxy, host: isIPv6(address) ? `[${address}]` : address };
    // The tunnel has its own limit, which can be longer.
    const tunnelMs = configService.get<ProxyConfig>('PROXY').CONNECT_TIMEOUT_MS;
    const throughProxyMs = Math.min(Math.max(TEST_ANSWER_MS, tunnelMs + 10_000), MAX_TIMER_MS);

    try {
      const serverIp = await axios.get('https://icanhazip.com/', {
        signal: AbortSignal.timeout(TEST_ANSWER_MS),
      });
      const response = await axios.get('https://icanhazip.com/', {
        httpsAgent: makeProxyAgent(testedProxy),
        signal: AbortSignal.timeout(throughProxyMs),
      });

      const result = response?.data !== serverIp?.data;
      if (result) {
        logger.info('testProxy: proxy connection successful');
      } else {
        logger.warn("testProxy: proxy connection doesn't change the origin IP");
      }

      return result;
    } catch (error) {
      if (axios.isAxiosError(error)) {
        logger.error('testProxy error: axios error: ' + error.message);
      } else {
        logger.error('testProxy error: unexpected error: ' + error);
      }

      return false;
    }
  }
}
