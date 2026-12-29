/**
 * What a field means, by its name. Only for names that mean the same in every route and say little by themselves.
 * A note of the validator or of the route wins over the one here.
 */
export const fieldNotes: Record<string, string> = {
  // Who and what
  number: 'Phone number with its country code, digits only, or the full address of a chat.',
  numbers: 'Phone numbers with their country code, digits only.',
  participants: 'Phone numbers with their country code, digits only.',
  remoteJid: 'Address of the chat.',
  fromMe: 'Whether the account of the instance sent it.',
  participant: 'In a group, address of who wrote the message.',
  groupJid: 'Address of the group.',
  communityJid: 'Address of the community.',
  newsletterJid: 'Address of the channel.',
  inviteCode: 'Last part of the invite link, without the link.',
  callId: 'Id of the call.',

  // Messages
  delay: 'Wait before sending, in milliseconds. Meanwhile, the person sees "typing…".',
  quoted: 'Message to reply to. Give its `key`, or the whole message if this server does not store messages.',
  mentionsEveryOne: 'Mention everyone in the group.',
  mentioned: 'Phone numbers to mention.',
  linkPreview: 'Show a preview of the first link of the text.',
  mimetype: 'Type of the file, for example `application/pdf`.',
  jidMode:
    'Which address of the account answers: its number (`pn`), its private id (`lid`), or the right one for the chat (`auto`).',
  statusJidList: 'People who can see it.',
  allContacts: 'The contacts stored on this server that have a name can see it.',
  selectableCount: 'How many options each person can choose. `0` is any number.',
  extraGuestCount: 'How many more people come along.',
  priceAmount1000: 'Price multiplied by 1000: `12500` is 12.50.',
  currencyCode: 'Three-letter code, for example `EUR`.',
  callDuration: 'How long it rings, in seconds.',
  messageTimestamp: 'When it was sent, in unix seconds.',
  promoteParticipants: 'Make them administrators.',

  // Instance settings
  qrcode: 'Start connecting and give back the QR code.',
  businessId: 'Id of the business account. Only for the official API of WhatsApp.',
  rejectCall: 'Hang up on whoever calls.',
  msgCall: 'Message for whoever was hung up on.',
  groupsIgnore: 'Ignore what happens in groups.',
  alwaysOnline: 'Show the account as online all the time.',
  readStatus: 'Also receive the statuses of the contacts.',
  syncFullHistory: 'Ask WhatsApp for the whole history when linking the account.',
  wavoipToken: 'Token of Wavoip, to call through its service.',

  // Events
  events: 'Which events to send.',
  byEvents: 'Send each event to its own path after the URL.',
  base64:
    'Put the files inside the event. In instances of kind `EVOLUTION`, only the ones you send, when the server has no S3.',
  headers: 'Headers that go with every event.',

  // Voice
  record: 'Record the call.',
  bridge: 'Hand the call to the voice connector.',
  maxDurationSeconds:
    'Hang up after this long. It cannot go over `VOIP_MAX_CALL_SECONDS` of the server, 300 if nobody changed it.',
  autoAnswer: 'Answer calls without anyone doing it.',
  autoAnswerMode: '`list`: only the numbers of `autoAnswerNumbers`. `all`: anyone.',
  autoAnswerDelayMs: 'How long it rings before it is answered.',
  sharePeer: 'Tell the connector the number and name of the other person.',
  allowedDestinations:
    'Who can be called: full numbers, beginnings such as `1555*`, or `*` for anyone. Empty is nobody.',
  maxConcurrentCalls: 'Calls at the same time.',
  instanceCanChange:
    'Whether the key of the instance can change `allowedDestinations` and `maxConcurrentCalls`. Only the global key can say so.',
  instanceMaxConcurrentCalls:
    'The most that the key of the instance can set `maxConcurrentCalls` to. If it is not sent when the instance is allowed, it is what there is then. With the global key, to lower it also lowers `maxConcurrentCalls`, and a `maxConcurrentCalls` below it becomes the most.',
  maxCallsPerDay: 'Calls placed in 24 hours.',
  maxAnswersPerDay: 'Calls answered in 24 hours.',
  maxAnswersPerCaller: 'Calls answered to the same person in 24 hours.',
  maxCallSeconds:
    'Longest call, in seconds. It cannot go over `VOIP_MAX_CALL_SECONDS` of the server, 300 if nobody changed it.',
  target: 'Who takes the call: `whatsapp`, called from the instance, or `phone`, dialled by the voice connector.',
  transferDestinations:
    'Who a call can be transferred to: `type` (`whatsapp` or `phone`) and full `number`. Empty is nobody.',
  maxTransfersPerDay: 'Transfers in 24 hours. They count neither as placed nor as answered.',
  maxTransfersPerCaller: 'Transfers of calls with the same person in 24 hours.',

  // Bots
  triggerType:
    '`keyword`: the text matches. `advanced`: a condition. `all`: any message that no other trigger takes, and `none` does the same.',
  triggerOperator: 'How the text is compared with `triggerValue`.',
  triggerValue:
    'Text, or condition, that wakes the bot. Up to 10,000 characters, or 500 if `triggerOperator` is `regex`.',
  expire: 'Minutes without messages after which the conversation ends. `0` is never.',
  keywordFinish: 'Text with which the person ends the conversation.',
  delayMessage: 'Pause before each message, in milliseconds.',
  unknownMessage: 'Answer to a message the bot cannot read. Only Typebot uses it.',
  listeningFromMe: 'Messages sent from the account also wake the bot.',
  stopBotFromMe: 'Pause the bot when someone writes from the account.',
  keepOpen: 'Keep a conversation that expires or is closed, instead of deleting it.',
  debounceTime: 'Seconds to wait for more messages, to answer them together.',
  ignoreJids: 'Chats that bots do not answer. `@g.us` is all groups and `@s.whatsapp.net` all people.',
  splitMessages: 'Send each paragraph as a message.',
  timePerChar: 'Pause per character between those messages, in milliseconds.',
  stopReply: 'Do not send an answer that was on its way.',
  openaiCredsId: 'Id of the saved key of OpenAI.',
  functionUrl: 'URL that runs the functions the assistant asks for.',
  speechToText: 'Turn voice notes into text.',

  // Chatwoot
  signMsg: 'Put the name of the agent before each message.',
  signDelimiter: 'What separates that name from the message.',
  reopenConversation: 'Go on with the last conversation of the contact instead of opening another.',
  conversationPending: 'New conversations start as pending.',
  nameInbox: 'Name of the inbox. Without it, the one of the instance.',
  autoCreate: 'Create the inbox.',
  secureWebhook: 'Put a secret in the address that Chatwoot calls.',
  mergeBrazilContacts: 'Treat Brazilian numbers with and without the ninth digit as the same person.',
  daysLimitImportMessages: 'How many days back to bring messages from.',

  // Templates
  hsmId: 'Id of the template in Meta.',
  allowCategoryChange: 'Let Meta change the category.',
};
