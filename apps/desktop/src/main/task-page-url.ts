/** The address kinds a task page may navigate to (ADR 0021). TabManager and the shell's session
 * policy ask the same question, so the rule lives here instead of inside TaskBrowser: a module both
 * of them import would otherwise pull the whole task-browser host into the tab layer. */
export function isTaskPageUrl(url: string): boolean {
  const parsed = URL.parse(url);
  return parsed !== null && (["http:", "https:", "file:"].includes(parsed.protocol) || parsed.href === "about:blank");
}
