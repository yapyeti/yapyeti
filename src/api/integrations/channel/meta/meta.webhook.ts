type Change = { field?: string; value?: any };
type Entry = { changes?: Change[] };

const wasSentBy = (contact: any, message: any) => !!message?.from && contact?.wa_id === message.from;

/** The channel reads one message of each value: a value with several becomes one for each, with its contact. */
function oneMessageEach(value: any): any[] {
  const list = ['messages', 'message_echoes', 'smb_message_echoes'].find((name) => value?.[name]?.length > 0);
  if (!list || value[list].length === 1) return [value];

  return value[list].map((message: any, index: number) => {
    const sender = value.contacts?.filter((contact: any) => wasSentBy(contact, message));
    return {
      ...value,
      [list]: [message],
      contacts: sender?.length ? sender : value.contacts,
      // Together with the first message, as they came: repeated, each status would be announced again.
      statuses: index === 0 ? value.statuses : undefined,
    };
  });
}

/** Every change of every entry of a webhook, each alone in its entry and in the order they came. */
export function webhookChanges(data: any): { entry: Entry; change: Change }[] {
  return (data?.entry ?? []).flatMap((entry: Entry) =>
    (entry?.changes ?? []).flatMap((change) =>
      oneMessageEach(change?.value).map((value) => {
        const alone = { ...change, value };
        return { entry: { ...entry, changes: [alone] }, change: alone };
      }),
    ),
  );
}
