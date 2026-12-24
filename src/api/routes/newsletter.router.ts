import { FeatureRouter } from '@api/abstract/feature.router';
import {
  NewsletterCreateDto,
  NewsletterFindDto,
  NewsletterJidDto,
  NewsletterMessagesDto,
  NewsletterPublishDto,
} from '@api/dto/newsletter.dto';
import { newsletterController } from '@api/server.module';
import {
  newsletterCreateSchema,
  newsletterFindSchema,
  newsletterJidSchema,
  newsletterMessagesSchema,
  newsletterPublishSchema,
} from '@validate/validate.schema';
import { RequestHandler } from 'express';

/** /newsletter/*, see docs/channels.md. */
export class NewsletterRouter extends FeatureRouter {
  constructor(...guards: RequestHandler[]) {
    super(guards);
    this.read('find', newsletterFindSchema, NewsletterFindDto, (i, d) => newsletterController.find(i, d));
    this.read('messages', newsletterMessagesSchema, NewsletterMessagesDto, (i, d) =>
      newsletterController.messages(i, d),
    );
    this.write('create', newsletterCreateSchema, NewsletterCreateDto, (i, d) => newsletterController.create(i, d));
    this.write('follow', newsletterJidSchema, NewsletterJidDto, (i, d) => newsletterController.follow(i, d));
    this.write('unfollow', newsletterJidSchema, NewsletterJidDto, (i, d) => newsletterController.unfollow(i, d));
    this.write('publish', newsletterPublishSchema, NewsletterPublishDto, (i, d) => newsletterController.publish(i, d));
    this.remove('delete', newsletterJidSchema, NewsletterJidDto, (i, d) => newsletterController.delete(i, d));
  }
}
