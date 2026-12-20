// The text of an image-only prompt (B-063, Tabbit parity): each image chip serializes as its
// `@name`, the same rule segmentsMarkup applies, so the model's prompt, the task record and the
// conversation's title all see the same text. Kept dependency-free so plain Node tests cover it.
// The legacy fixed placeholder `IMAGE_ONLY_TEXT` lives in agent-entries.ts (pending t() migration):
// it doubles as a stored-data sentinel for old records, so it cannot follow the UI language.

/** Text of a prompt that carried images but no typed text: each image chip serializes as its
 * `@name` (Tabbit parity — the same text becomes the model's prompt and the conversation's title,
 * where Tabbit's local session names the tab `@文件名`). */
export const imageOnlyText = (names: readonly string[]): string => names.map((name) => `@${name}`).join("");
