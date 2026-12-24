/** A text with its title in bold above it, or nothing when there is neither. */
export const titledText = (title?: string, ...paragraphs: (string | undefined)[]): string =>
  [title && `*${title}*`, ...paragraphs].filter(Boolean).join('\n\n');
