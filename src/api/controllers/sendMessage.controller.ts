// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { InstanceDto } from '@api/dto/instance.dto';
import {
  PinMessageDto,
  SendAlbumDto,
  SendAudioDto,
  SendButtonsDto,
  SendCarouselDto,
  SendContactDto,
  SendEventResponseDto,
  SendListDto,
  SendLocationDto,
  SendMediaDto,
  SendPollDto,
  SendPollVoteDto,
  SendProductDto,
  SendPtvDto,
  SendReactionDto,
  SendStatusDto,
  SendStickerDto,
  SendTemplateDto,
  SendTextDto,
} from '@api/dto/sendMessage.dto';
import { featureOf } from '@api/integrations/channel/whatsapp/features/feature.lookup';
import { WAMonitoringService } from '@api/services/monitor.service';
import { BadRequestException } from '@exceptions';
import { withoutDataUrl, withUpload } from '@utils/mediaFile';
import { assertPublicMediaUrl } from '@utils/outboundAddress';
import { isBase64, isURL } from 'class-validator';
import emojiRegex from 'emoji-regex';

const regex = emojiRegex();

function isEmoji(str: string) {
  if (str === '') return true;

  const match = str.match(regex);
  return match?.length === 1 && match[0] === str;
}

export class SendMessageController {
  constructor(private readonly waMonitor: WAMonitoringService) {}

  public async sendTemplate({ instanceName }: InstanceDto, data: SendTemplateDto) {
    return await this.waMonitor.waInstances[instanceName].templateMessage(data);
  }

  public async sendText({ instanceName }: InstanceDto, data: SendTextDto) {
    return await this.waMonitor.waInstances[instanceName].textMessage(data);
  }

  public async sendMedia({ instanceName }: InstanceDto, request: SendMediaDto, file?: any) {
    const data = file ? request : withUpload(request);
    if (isBase64(data?.media) && !data?.fileName && data?.mediatype === 'document') {
      throw new BadRequestException('For base64 the file name must be informed.');
    }

    if (file || isURL(data?.media) || isBase64(data?.media)) {
      if (!file) await assertPublicMediaUrl(data?.media);
      return await this.waMonitor.waInstances[instanceName].mediaMessage(data, file);
    }
    throw new BadRequestException('Owned media must be a url or base64');
  }

  public async sendAlbum({ instanceName }: InstanceDto, data: SendAlbumDto) {
    return await featureOf(this.waMonitor, instanceName, 'extras').sendAlbum(data);
  }

  public async pinMessage({ instanceName }: InstanceDto, data: PinMessageDto) {
    return await featureOf(this.waMonitor, instanceName, 'extras').pinMessage(data);
  }

  public async sendPtv({ instanceName }: InstanceDto, request: SendPtvDto, file?: any) {
    const data = { ...request, video: withoutDataUrl(request.video) };
    if (file || isURL(data?.video) || isBase64(data?.video)) {
      if (!file) await assertPublicMediaUrl(data?.video);
      return await this.waMonitor.waInstances[instanceName].ptvMessage(data, file);
    }
    throw new BadRequestException('Owned media must be a url or base64');
  }

  public async sendSticker({ instanceName }: InstanceDto, request: SendStickerDto, file?: any) {
    const data = { ...request, sticker: withoutDataUrl(request.sticker) };
    if (file || isURL(data.sticker) || isBase64(data.sticker)) {
      if (!file) await assertPublicMediaUrl(data.sticker);
      return await this.waMonitor.waInstances[instanceName].mediaSticker(data, file);
    }
    throw new BadRequestException('Owned media must be a url or base64');
  }

  public async sendWhatsAppAudio({ instanceName }: InstanceDto, request: SendAudioDto, file?: any) {
    const data = { ...request, audio: withoutDataUrl(request.audio) };
    if (file?.buffer || isURL(data.audio) || isBase64(data.audio)) {
      // Si file existe y tiene buffer, o si es una URL o Base64, continúa
      if (!file?.buffer) await assertPublicMediaUrl(data.audio);
      return await this.waMonitor.waInstances[instanceName].audioWhatsapp(data, file);
    } else {
      console.error('El archivo no tiene buffer o el audio no es una URL o Base64 válida');
      throw new BadRequestException('Owned media must be a url, base64, or valid file with buffer');
    }
  }

  public async sendButtons({ instanceName }: InstanceDto, data: SendButtonsDto) {
    return await this.waMonitor.waInstances[instanceName].buttonMessage(data);
  }

  public async sendLocation({ instanceName }: InstanceDto, data: SendLocationDto) {
    return await this.waMonitor.waInstances[instanceName].locationMessage(data);
  }

  public async sendList({ instanceName }: InstanceDto, data: SendListDto) {
    return await this.waMonitor.waInstances[instanceName].listMessage(data);
  }

  public async sendCarousel({ instanceName }: InstanceDto, data: SendCarouselDto) {
    return await this.waMonitor.waInstances[instanceName].carouselMessage(data);
  }

  public async sendContact({ instanceName }: InstanceDto, data: SendContactDto) {
    return await this.waMonitor.waInstances[instanceName].contactMessage(data);
  }

  public async sendPollVote({ instanceName }: InstanceDto, data: SendPollVoteDto) {
    return await this.waMonitor.waInstances[instanceName].pollVoteMessage(data);
  }

  public async sendEventResponse({ instanceName }: InstanceDto, data: SendEventResponseDto) {
    return await this.waMonitor.waInstances[instanceName].eventResponseMessage(data);
  }

  public async sendReaction({ instanceName }: InstanceDto, data: SendReactionDto) {
    if (!isEmoji(data.reaction)) {
      throw new BadRequestException('Reaction must be a single emoji or empty string');
    }
    return await this.waMonitor.waInstances[instanceName].reactionMessage(data);
  }

  public async sendPoll({ instanceName }: InstanceDto, data: SendPollDto) {
    return await this.waMonitor.waInstances[instanceName].pollMessage(data);
  }

  public async sendProduct({ instanceName }: InstanceDto, request: SendProductDto) {
    const data = { ...request, productImage: withoutDataUrl(request.productImage) };
    if (!isURL(data?.productImage) && !isBase64(data?.productImage)) {
      throw new BadRequestException('productImage must be a URL or base64 string');
    }
    await assertPublicMediaUrl(data.productImage);
    return await this.waMonitor.waInstances[instanceName].productMessage(data);
  }

  public async sendStatus({ instanceName }: InstanceDto, request: SendStatusDto, file?: any) {
    const isText = request.type === 'text';
    const data = { ...request, content: isText ? request.content : withoutDataUrl(request.content) };
    if (!file && !isText) await assertPublicMediaUrl(data.content);
    return await this.waMonitor.waInstances[instanceName].statusMessage(data, file);
  }
}
