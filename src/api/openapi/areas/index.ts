import { Area } from '../description';
import { businessArea, labelArea, settingsArea, templateArea } from './account.area';
import { callArea, voipArea } from './call.area';
import { chatArea } from './chat.area';
import { chatbotAreas } from './chatbot.area';
import { communityArea } from './community.area';
import { eventArea } from './event.area';
import { groupArea } from './group.area';
import { hubArea, incomingArea } from './incoming.area';
import { instanceArea } from './instance.area';
import { lowLevelArea } from './low-level.area';
import { messageArea } from './message.area';
import { newsletterArea } from './newsletter.area';
import { serverArea } from './server.area';
import { storageArea } from './storage.area';

/** In the order of the page: first what everyone needs. */
export const areas: Area[] = [
  instanceArea,
  messageArea,
  chatArea,
  groupArea,
  eventArea,
  settingsArea,
  callArea,
  voipArea,
  newsletterArea,
  communityArea,
  labelArea,
  businessArea,
  templateArea,
  ...chatbotAreas,
  storageArea,
  incomingArea,
  hubArea,
  serverArea,
  lowLevelArea,
];
