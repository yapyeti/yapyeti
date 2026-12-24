// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
export class Metadata {
  number: string;
}

export class OfferCallDto extends Metadata {
  isVideo?: boolean;
  callDuration?: number;
}

export class CallLinkDto {
  /** Unix time in seconds, for a scheduled call. */
  startTime?: number;
}
