// Skill package install/uninstall tests (ADR 0028 stage E): wholesale replacement, the managed
// marker, and the refusal to delete a same-named directory that is not ours. Run: pnpm test

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { register } from "node:module";
import { test } from "node:test";

register("./ts-resolve.mjs", import.meta.url);

const { installSkill, uninstallSkill, skillInstalled, skillVersion, MANAGED_MARKER, SKILL_DIR } = await import("../packages/cli/src/skill-install.ts");

function skillSource(t, version = "9.9.9") {
  const source = mkdtempSync(join(tmpdir(), "pib-skill-src-"));
  t.after(() => rmSync(source, { recursive: true, force: true }));
  mkdirSync(join(source, "references"));
  writeFileSync(join(source, "SKILL.md"), `---\nname: pibrowser\nversion: ${version}\n---\n# Skill\n`);
  writeFileSync(join(source, "references/cli.md"), "cli");
  return source;
}

function installRoot(t) {
  const root = mkdtempSync(join(tmpdir(), "pib-skill-root-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("install copies the package wholesale and writes the managed marker", (t) => {
  const source = skillSource(t);
  const root = installRoot(t);
  const destination = installSkill({ source, root });
  assert.equal(destination, join(root, SKILL_DIR));
  assert.equal(readFileSync(join(destination, "SKILL.md"), "utf8"), readFileSync(join(source, "SKILL.md"), "utf8"));
  assert.equal(existsSync(join(destination, "references/cli.md")), true);
  assert.match(readFileSync(join(destination, MANAGED_MARKER), "utf8"), /PI 浏览器/);
  assert.equal(skillInstalled(root), true);
  assert.equal(skillVersion(source), "9.9.9");
});

test("reinstall replaces wholesale: stale files from an older skill do not survive", (t) => {
  const source = skillSource(t);
  const root = installRoot(t);
  const destination = installSkill({ source, root });
  writeFileSync(join(destination, "references/stale.md"), "stale from an old version");
  installSkill({ source, root });
  assert.equal(existsSync(join(destination, "references/stale.md")), false, "stale file replaced away");
});

test("install without SKILL.md refuses", (t) => {
  const root = installRoot(t);
  const empty = mkdtempSync(join(tmpdir(), "pib-skill-empty-"));
  t.after(() => rmSync(empty, { recursive: true, force: true }));
  assert.throws(() => installSkill({ source: empty, root }), /No SKILL.md/);
});

test("the shipped skill documents fetchPage and download-event guidance", () => {
  const skill = readFileSync(join(import.meta.dirname, "../packages/cli/skill/SKILL.md"), "utf8");
  assert.match(skill, /fetchPage\(url, \{as, savePath, maxBytes, page\?\}/);
  assert.match(skill, /does not emit a Playwright download event or a page response/);
  assert.match(skill, /saves a copy\s+into the user's Downloads folder/);
  assert.match(skill, /artifactPath\("name"\)/);
});

test("the shipped skill warns that input[type=text] needs an explicit type attribute", () => {
  const skill = readFileSync(join(import.meta.dirname, "../packages/cli/skill/SKILL.md"), "utf8");
  assert.match(skill, /`input\[type=text\]` matches only an element that\s+has a literal `type="text"` attribute/);
  assert.match(skill, /getByRole\("textbox"\)/);
});

test("the shipped skill explains ok receipts with error issues", () => {
  const skill = readFileSync(join(import.meta.dirname, "../packages/cli/skill/SKILL.md"), "utf8");
  assert.match(skill, /`status: "ok"` only means the\s+script finished/);
  assert.match(skill, /`attention: "error"` marks an ok receipt/);
  const recovery = readFileSync(join(import.meta.dirname, "../packages/cli/skill/references/recovery.md"), "utf8");
  assert.match(recovery, /attention: "error"/);
  assert.match(recovery, /NAVIGATION_TIMEOUT/);
});

test("the shipped skill explains request-id scope, replayed receipts and cleanup", () => {
  const skill = readFileSync(join(import.meta.dirname, "../packages/cli/skill/SKILL.md"), "utf8");
  assert.match(skill, /task name's persistent receipt journal/);
  assert.match(skill, /`replayed: true`/);
  assert.match(skill, /a tab the user asked you to close is closed the same way/);
  assert.match(skill, /never close a tab the user is working in/);
  const cli = readFileSync(join(import.meta.dirname, "../packages/cli/skill/references/cli.md"), "utf8");
  assert.match(cli, /persists across `finish` and reopening the/);
  assert.match(cli, /\| `replayed` \|/);
  assert.match(cli, /Close the task's own pages with `page\.close\(\)`/);
});

test("the shipped skill explains the Element line, the input statement and background request noise", () => {
  const skill = readFileSync(join(import.meta.dirname, "../packages/cli/skill/SKILL.md"), "utf8");
  assert.match(skill, /carries an `Element:` line with the control's state/);
  assert.match(skill, /saying whether the\s+script sent any input/);
  assert.match(skill, /are warnings or info: they stay listed under `issues` but\s+do not raise it/);
  assert.match(skill, /debugging port is not an automation entry/);
  const recovery = readFileSync(join(import.meta.dirname, "../packages/cli/skill/references/recovery.md"), "utf8");
  assert.match(recovery, /## status: "error"/);
  assert.match(recovery, /An `Element:` line appears when a locator action failed/);
  assert.match(recovery, /`selectOption`, `setInputFiles` and a\s+promise the script left running/);
});

test("the shipped skill explains the Node REPL context and lazy-render waits", () => {
  const skill = readFileSync(join(import.meta.dirname, "../packages/cli/skill/SKILL.md"), "utf8");
  assert.match(skill, /runs in\s+Node, not inside the page/);
  assert.match(skill, /`document`, `window` and `location` are undefined in it/);
  assert.match(skill, /Web APIs Node itself provides, such\s+as `navigator`, return Node's values, not the page's/);
  assert.match(skill, /document\.body\.innerText\.length`\s+check\s+passes while the article is still empty/);
  assert.match(skill, /scroll inside `page\.evaluate`, then wait for it again/);
  const cli = readFileSync(join(import.meta.dirname, "../packages/cli/skill/references/cli.md"), "utf8");
  assert.match(cli, /runs in Node, not\s+inside the page/);
});

test("uninstall removes ours and is safe when absent; a foreign same-name directory is refused", (t) => {
  const source = skillSource(t);
  const root = installRoot(t);
  assert.equal(uninstallSkill(root), false, "nothing installed yet");
  installSkill({ source, root });
  assert.equal(uninstallSkill(root), true);
  assert.equal(skillInstalled(root), false);

  const foreign = join(root, SKILL_DIR);
  mkdirSync(foreign, { recursive: true });
  writeFileSync(join(foreign, "SKILL.md"), "not ours");
  assert.throws(() => uninstallSkill(root), /not ours, remove it manually/);
  assert.equal(existsSync(foreign), true, "the foreign directory survives");
});

test("install refuses to replace a same-named directory that is not ours", (t) => {
  const source = skillSource(t);
  const root = installRoot(t);
  const foreign = join(root, SKILL_DIR);
  mkdirSync(foreign, { recursive: true });
  writeFileSync(join(foreign, "SKILL.md"), "mine");
  assert.throws(() => installSkill({ source, root }), /not ours, move it away/);
  assert.equal(readFileSync(join(foreign, "SKILL.md"), "utf8"), "mine", "the user's directory survives");
  assert.equal(existsSync(join(foreign, MANAGED_MARKER)), false, "no marker is written over a foreign directory");
});

test("the shipped skill explains --claim and the blank pages a task end closes", () => {
  const skill = readFileSync(join(import.meta.dirname, "../packages/cli/skill/SKILL.md"), "utf8");
  assert.match(skill, /--claim tab:<id>/);
  assert.match(skill, /claims them before it\s+opens anything, so no blank page appears/);
  assert.match(skill, /is closed for you when the task ends/);
  assert.match(skill, /`await tabList\(\)` returns\s+`\{ tabs: \[\.\.\.\] \}` — an object, not an array/);
  assert.match(skill, /The task's own pages\s+appear too, without `tabId`/);
  assert.match(skill, /A claimed tab is the\s+task's while the claim holds/);
  assert.match(skill, /close one only when the user asked for that tab to be closed/);
  const cli = readFileSync(join(import.meta.dirname, "../packages/cli/skill/references/cli.md"), "utf8");
  assert.match(cli, /### `claim --task NAME --claim tab:ID`/);
  assert.match(cli, /claims are taken before the task's\s+implicit page exists/);
  assert.match(cli, /is closed\s+for you when the task ends/);
  assert.match(cli, /A\s+claimed tab is the task's while the claim holds/);
});
