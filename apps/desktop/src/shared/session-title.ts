// Tab title for a conversation hosted in a new tab, truncated like Tabbit without an ellipsis.

/** Tabbit's tab title limit: the first 80 characters of the conversation's first prompt. */
export const SESSION_TITLE_MAX = 80;

/** Returns the tab title for a hosted conversation, or `undefined` when there is none.
 * Slice by code point so the cutoff never splits an emoji's surrogate pair. */
export function sessionTitleOverride(title: string | null): string | undefined {
  const text = title?.trim();
  if (!text) return undefined;
  const characters = [...text];
  return characters.length > SESSION_TITLE_MAX ? characters.slice(0, SESSION_TITLE_MAX).join("") : text;
}
