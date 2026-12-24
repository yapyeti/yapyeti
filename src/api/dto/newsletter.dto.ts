export class NewsletterJidDto {
  newsletterJid: string;
}

export class NewsletterCreateDto {
  name: string;
  description?: string;
}

/** One of the two. */
export class NewsletterFindDto {
  newsletterJid?: string;
  inviteCode?: string;
}

export class NewsletterMessagesDto extends NewsletterJidDto {
  count?: number;
  /** Unix time in seconds. Needs `after`: gives the views and reactions that changed, not the posts. */
  since?: number;
  /** `serverId` of a post. */
  after?: number;
}

/** Either `text`, or `mediatype` with `media`. */
export class NewsletterPublishDto extends NewsletterJidDto {
  text?: string;
  mediatype?: 'image' | 'video';
  /** URL or base64. */
  media?: string;
  caption?: string;
}
