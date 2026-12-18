---
name: skill-creator
description: Create, modify and improve skills for PI 浏览器's local agent. Use when the user asks to save a procedure as a skill (保存为技能, 沉淀为技能, turn this into a skill), when a repeated browsing or file procedure should be consolidated into one, or to edit or improve an existing skill.
---

<!-- Adapted from Anthropic's skill-creator (Apache-2.0):
     https://github.com/anthropics/claude-plugins-official/tree/main/plugins/skill-creator/skills/skill-creator
     Modified for PI 浏览器: the Claude Code eval harness (subagent runs, benchmark viewer, python
     scripts) is replaced by a lighter test loop, and skill locations follow this app's system
     prompt. License: LICENSE.txt in this directory. -->

# Skill Creator

A skill for creating new skills and iteratively improving them.

## Creating a skill

### Capture intent

Start by understanding the user's intent. The current conversation often already contains the workflow the user wants to capture (they say "把这个存成技能" / "turn this into a skill" after a task). If so, extract answers from the conversation first — the pages visited, the selectors and waits that worked, the steps in order, the corrections the user made, the input/output formats observed. The user may need to fill the gaps, and should confirm before you write anything.

1. What should this skill enable the agent to do?
2. When should this skill trigger? (what user phrases/contexts)
3. What is the expected output format?
4. What varies between runs (sites, accounts, file names) and what is fixed?

### Interview and research

Proactively ask about edge cases, input/output formats, example inputs, success criteria and dependencies. If the procedure targets a specific site, check the still-open task pages for the real selectors and waits instead of guessing. Wait to write anything until this part is ironed out.

### Write the SKILL.md

Fill in these components:

- **name**: lowercase-hyphen skill identifier (the directory name).
- **description**: When to trigger, what it does. This is the primary triggering mechanism — include both what the skill does AND specific contexts for when to use it, in the words the user would use. All "when to use" info goes here, not in the body. Skills tend to undertrigger, so make the description a little "pushy": instead of "Export an order table to CSV", write "Export an order table from the admin console to a CSV file. Use whenever the user mentions orders, the admin console, exporting tables, or asks for a CSV of any list shown in a page."
- **the body**: what it does, when to use it, the exact steps or code.

Show the user the complete draft in your reply and write it only after they agree.

### Where skills live and when they load

The system prompt names this app's skills directory. Write the skill to `<skills directory>/<name>/SKILL.md` with the `write` tool (absolute paths are fine; it creates parent directories). To update a skill, tell the user what changes and rewrite the same file.

Skills are discovered when a **new local conversation starts** — the conversation you are in never sees a newly written skill, and chat mode loads no skills at all. Say so when you save one.

## Skill writing guide

### Anatomy of a skill

```
skill-name/
├── SKILL.md (required)
│   ├── YAML frontmatter (name, description required)
│   └── Markdown instructions
└── Bundled resources (optional)
    ├── scripts/    - Executable code for deterministic/repetitive tasks
    ├── references/ - Docs loaded into context as needed
    └── assets/     - Files used in output (templates, icons, fonts)
```

### Progressive disclosure

Skills use a three-level loading system:

1. **Metadata** (name + description) - always in the system prompt of every local conversation (~100 words)
2. **SKILL.md body** - read on demand whenever the skill triggers (<500 lines ideal)
3. **Bundled resources** - as needed (unlimited; scripts can execute without loading)

Key patterns:

- Keep SKILL.md under 500 lines; if you are approaching the limit, add another layer of hierarchy with clear pointers about when to read each file.
- Reference files clearly from SKILL.md with guidance on when to read them.
- For large reference files (>300 lines), include a table of contents.
- When a skill supports multiple sites or variants, organize by variant (`references/site-a.md`, `references/site-b.md`) so only the relevant one is read.

### Writing patterns

Prefer the imperative form in instructions.

Defining output formats:

```markdown
## Report structure
ALWAYS use this exact template:
# [Title]
## Executive summary
## Key findings
## Recommendations
```

Including examples:

```markdown
**Example 1:**
Input: <what the user said>
Output: <what the skill produces>
```

Be exact where a mistake is costly (a selector, a wait, a file path), loose elsewhere. Put gotchas — a limit, an API that only looks familiar, a step order that matters — in the body, before the step they affect.

### Writing style

Explain why instead of shouting: "Do X, because Y causes Z" works better than MUST and NEVER in capitals, and lets the agent handle cases the text did not cover. Write a draft, then reread it as a stranger and improve it. One term per thing, no information that expires.

## Testing a skill

After writing the draft, come up with 2-3 realistic test prompts — the kind of thing a real user would actually say. Share them with the user and ask whether they look right.

Skills load at conversation start, so a test runs in a **new local conversation**: tell the user to open one and try a test prompt (or try it yourself next time they ask). If the skill did not trigger or steered the agent wrong, read the skill again, fix the description or the steps, rewrite the file and test once more.

Subjective or interactive procedures often need no formal tests at all — the user's next real task is the test.

## Improving a skill

When feedback arrives (the skill misfired, missed a step, or did something clumsy):

1. **Generalize from the feedback.** A skill will be used many times across many prompts. If it worked only for the exact examples you tested, generalize — change the approach, not just the example. Avoid overfitty, rigid MUSTs.
2. **Keep it lean.** Remove parts that are not pulling their weight. If the skill makes the agent waste effort, cut the part that causes it.
3. **Explain the why.** Transmit the understanding behind every instruction; smart readers go beyond rote instructions when they understand the goal.
4. **Look for repeated work.** If every run of the skill would independently write the same helper script, write it once into `scripts/` and point the skill at it.
