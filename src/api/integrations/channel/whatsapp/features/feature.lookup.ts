import { WAMonitoringService } from '@api/services/monitor.service';
import { BadRequestException, NotFoundException } from '@exceptions';

import type { AccountLimitsService } from './account-limits.service';
import type { CommunityService } from './community.service';
import type { ExtrasService } from './extras.service';
import type { JoinRequestService } from './join-request.service';
import type { JoinRuleService } from './join-rule.service';
import type { NewsletterService } from './newsletter.service';

type Features = {
  communities: CommunityService;
  newsletters: NewsletterService;
  extras: ExtrasService;
  joinRequests: JoinRequestService;
  joinRules: JoinRuleService;
  accountLimits: AccountLimitsService;
};

/** The other channels (Cloud API, Evolution, EvoHub) have none of these functions. */
export function featureOf<K extends keyof Features>(
  waMonitor: WAMonitoringService,
  instanceName: string,
  name: K,
): Features[K] {
  const instance = waMonitor.waInstances[instanceName];
  if (!instance) throw new NotFoundException(`The "${instanceName}" instance does not exist`);
  if (!instance[name]) throw new BadRequestException('Only available on Baileys (WhatsApp Web) instances');
  return instance[name];
}
