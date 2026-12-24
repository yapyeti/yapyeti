// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { DataValidate, RouterBroker } from '@api/abstract/abstract.router';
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
import { sendMessageController } from '@api/server.module';
import { cancelWithCaller, inOrder } from '@api/services/send-pace';
import { createJid } from '@utils/createJid';
import { cutPeople, readFile, readStatusForm } from '@utils/requestBody';
import {
  albumSchema,
  audioMessageSchema,
  buttonsMessageSchema,
  carouselMessageSchema,
  contactMessageSchema,
  eventResponseMessageSchema,
  listMessageSchema,
  locationMessageSchema,
  mediaMessageSchema,
  pinMessageSchema,
  pollMessageSchema,
  pollVoteMessageSchema,
  productMessageSchema,
  ptvMessageSchema,
  reactionMessageSchema,
  statusMessageSchema,
  stickerMessageSchema,
  templateMessageSchema,
  textMessageSchema,
} from '@validate/validate.schema';
import { RequestHandler, Router } from 'express';

import { HttpStatus } from './index.router';

export class MessageRouter extends RouterBroker {
  constructor(...guards: RequestHandler[]) {
    super();
    this.router
      .post(this.routerPath('sendTemplate'), ...guards, async (req, res) => {
        const response = await this.dataValidate<SendTemplateDto>({
          request: req,
          schema: templateMessageSchema,
          ClassRef: SendTemplateDto,
          execute: (instance, data) => sendMessageController.sendTemplate(instance, data),
        });

        return res.status(HttpStatus.CREATED).json(response);
      })
      .post(this.routerPath('sendText'), ...guards, async (req, res) => {
        const response = await this.dataValidate<SendTextDto>({
          request: req,
          schema: textMessageSchema,
          ClassRef: SendTextDto,
          execute: (instance, data) => sendMessageController.sendText(instance, data),
        });

        return res.status(HttpStatus.CREATED).json(response);
      })
      .post(this.routerPath('sendMedia'), ...guards, readFile, async (req, res) => {
        const bodyData = req.body;

        const response = await this.dataValidate<SendMediaDto>({
          request: req,
          schema: mediaMessageSchema,
          ClassRef: SendMediaDto,
          execute: (instance) => sendMessageController.sendMedia(instance, bodyData, req.file as any),
        });

        return res.status(HttpStatus.CREATED).json(response);
      })
      .post(this.routerPath('sendAlbum'), ...guards, async (req, res) => {
        const response = await this.dataValidate<SendAlbumDto>({
          request: req,
          schema: albumSchema,
          ClassRef: SendAlbumDto,
          execute: (instance, data) => sendMessageController.sendAlbum(instance, data),
        });

        return res.status(HttpStatus.CREATED).json(response);
      })
      .post(this.routerPath('pinMessage'), ...guards, async (req, res) => {
        const response = await this.dataValidate<PinMessageDto>({
          request: req,
          schema: pinMessageSchema,
          ClassRef: PinMessageDto,
          execute: (instance, data) => sendMessageController.pinMessage(instance, data),
        });

        return res.status(HttpStatus.CREATED).json(response);
      })
      .post(this.routerPath('sendPtv'), ...guards, readFile, async (req, res) => {
        const bodyData = req.body;

        const response = await this.dataValidate<SendPtvDto>({
          request: req,
          schema: ptvMessageSchema,
          ClassRef: SendPtvDto,
          execute: (instance) => sendMessageController.sendPtv(instance, bodyData, req.file as any),
        });

        return res.status(HttpStatus.CREATED).json(response);
      })
      .post(this.routerPath('sendWhatsAppAudio'), ...guards, readFile, async (req, res) => {
        const bodyData = req.body;

        const response = await this.dataValidate<SendAudioDto>({
          request: req,
          schema: audioMessageSchema,
          ClassRef: SendMediaDto,
          execute: (instance) => sendMessageController.sendWhatsAppAudio(instance, bodyData, req.file as any),
        });

        return res.status(HttpStatus.CREATED).json(response);
      })
      // TODO: Revisar funcionamento do envio de Status
      .post(this.routerPath('sendStatus'), ...guards, readFile, async (req, res) => {
        const bodyData = req.body;
        if (req.file) readStatusForm(bodyData);
        cutPeople(bodyData);

        const response = await this.dataValidate<SendStatusDto>({
          request: req,
          schema: statusMessageSchema,
          ClassRef: SendStatusDto,
          execute: (instance) => sendMessageController.sendStatus(instance, bodyData, req.file as any),
        });

        return res.status(HttpStatus.CREATED).json(response);
      })
      .post(this.routerPath('sendSticker'), ...guards, readFile, async (req, res) => {
        const bodyData = req.body;

        const response = await this.dataValidate<SendStickerDto>({
          request: req,
          schema: stickerMessageSchema,
          ClassRef: SendStickerDto,
          execute: (instance) => sendMessageController.sendSticker(instance, bodyData, req.file as any),
        });

        return res.status(HttpStatus.CREATED).json(response);
      })
      .post(this.routerPath('sendLocation'), ...guards, async (req, res) => {
        const response = await this.dataValidate<SendLocationDto>({
          request: req,
          schema: locationMessageSchema,
          ClassRef: SendLocationDto,
          execute: (instance, data) => sendMessageController.sendLocation(instance, data),
        });

        return res.status(HttpStatus.CREATED).json(response);
      })
      .post(this.routerPath('sendContact'), ...guards, async (req, res) => {
        const response = await this.dataValidate<SendContactDto>({
          request: req,
          schema: contactMessageSchema,
          ClassRef: SendContactDto,
          execute: (instance, data) => sendMessageController.sendContact(instance, data),
        });

        return res.status(HttpStatus.CREATED).json(response);
      })
      .post(this.routerPath('sendReaction'), ...guards, async (req, res) => {
        const response = await this.dataValidate<SendReactionDto>({
          request: req,
          schema: reactionMessageSchema,
          ClassRef: SendReactionDto,
          execute: (instance, data) => sendMessageController.sendReaction(instance, data),
        });

        return res.status(HttpStatus.CREATED).json(response);
      })
      .post(this.routerPath('sendPollVote'), ...guards, async (req, res) => {
        const response = await this.dataValidate<SendPollVoteDto>({
          request: req,
          schema: pollVoteMessageSchema,
          ClassRef: SendPollVoteDto,
          execute: (instance, data) => sendMessageController.sendPollVote(instance, data),
        });

        return res.status(HttpStatus.CREATED).json(response);
      })
      .post(this.routerPath('sendEventResponse'), ...guards, async (req, res) => {
        const response = await this.dataValidate<SendEventResponseDto>({
          request: req,
          schema: eventResponseMessageSchema,
          ClassRef: SendEventResponseDto,
          execute: (instance, data) => sendMessageController.sendEventResponse(instance, data),
        });

        return res.status(HttpStatus.CREATED).json(response);
      })
      .post(this.routerPath('sendPoll'), ...guards, async (req, res) => {
        const response = await this.dataValidate<SendPollDto>({
          request: req,
          schema: pollMessageSchema,
          ClassRef: SendPollDto,
          execute: (instance, data) => sendMessageController.sendPoll(instance, data),
        });

        return res.status(HttpStatus.CREATED).json(response);
      })
      .post(this.routerPath('sendProduct'), ...guards, async (req, res) => {
        const response = await this.dataValidate<SendProductDto>({
          request: req,
          schema: productMessageSchema,
          ClassRef: SendProductDto,
          execute: (instance, data) => sendMessageController.sendProduct(instance, data),
        });

        return res.status(HttpStatus.CREATED).json(response);
      })
      .post(this.routerPath('sendList'), ...guards, async (req, res) => {
        const response = await this.dataValidate<SendListDto>({
          request: req,
          schema: listMessageSchema,
          ClassRef: SendListDto,
          execute: (instance, data) => sendMessageController.sendList(instance, data),
        });

        return res.status(HttpStatus.CREATED).json(response);
      })
      .post(this.routerPath('sendButtons'), ...guards, async (req, res) => {
        const response = await this.dataValidate<SendButtonsDto>({
          request: req,
          schema: buttonsMessageSchema,
          ClassRef: SendButtonsDto,
          execute: (instance, data) => sendMessageController.sendButtons(instance, data),
        });

        return res.status(HttpStatus.CREATED).json(response);
      })
      .post(this.routerPath('sendCarousel'), ...guards, async (req, res) => {
        const response = await this.dataValidate<SendCarouselDto>({
          request: req,
          schema: carouselMessageSchema,
          ClassRef: SendCarouselDto,
          execute: (instance, data) => sendMessageController.sendCarousel(instance, data),
        });

        return res.status(HttpStatus.CREATED).json(response);
      });
  }

  public async dataValidate<T>(args: DataValidate<T>) {
    const { params, body } = args.request;
    const run = () => super.dataValidate(args);
    // Without a number there is no chat to keep in order, or the validation refuses it.
    const send =
      typeof body?.number === 'string' ? () => inOrder(`${params.instanceName}:${createJid(body.number)}`, run) : run;
    return cancelWithCaller(args.request, send);
  }

  public readonly router: Router = Router();
}
