// The key of the instance never goes to a page nor to the log. Nothing with it gets that far by itself: this is for the day when
// somebody writes it in a chat, or when something of the panel fails.
const forms = new Set();

export function keepSecret(key) {
  for (const form of [key, encodeURIComponent(key), JSON.stringify(key).slice(1, -1)]) forms.add(form);
}

/** Before a text is cut: half a key would no longer be found. */
export function hideKeys(text) {
  for (const key of forms) text = text.replaceAll(key, '***');
  return text;
}

export const hasKey = (bytes) => [...forms].some((key) => bytes.includes(key));
