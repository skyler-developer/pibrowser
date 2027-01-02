<p align="center">
  <img src="apps/desktop/src/renderer/src/assets/product-logo.png" width="96" height="96" alt="PI Browser logo">
</p>

<h1 align="center">PI Browser</h1>

<p align="center"><strong>An open-source, AI-native browser built on the Pi agent SDK</strong></p>

<p align="center">
  Describe what you want done. The agent can work across websites using your existing sign-ins, read and edit local files, and save the results on your device.
</p>

<p align="center">
  <a href="https://github.com/skyler-developer/pibrowser/releases/tag/v0.16.0"><img src="https://img.shields.io/badge/release-v0.16.0-blue" alt="GitHub release v0.16.0"></a>
  <a href="https://github.com/skyler-developer/pibrowser/releases"><img src="https://img.shields.io/github/downloads/skyler-developer/pibrowser/total.svg" alt="Downloads"></a>
</p>

<p align="center">
  <a href="#quick-start">Download</a> ·
  <a href="docs/README.md">Documentation</a> ·
  <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <img src=".github/readme-demos/product-screenshot.png" width="800" alt="The agent introduces PI Browser in a full-screen New Tab conversation">
</p>

## Highlights

In our evaluations, PI Browser outperformed other browser-use products on several tasks.

1. 🌐 **Work directly in the browser.** The agent reads pages and acts across tabs in the same browser session, from gathering information to delivering a result.
2. 🧩 **Extend the agent with Pi.** In Local mode, use Pi extensions and skills to add tools and capabilities. [Pi SDK](https://github.com/earendil-works/pi)
3. ⚡ **Coding-first browser automation.** The agent writes and runs code to navigate pages, interact with them, and verify results in a single script.
4. 🔑 **Local data and bring-your-own-key (BYOK) models.** Browser data stays on your device. Add your own API key to connect directly to your chosen model provider.
5. 🔌 **Use PI Browser from your existing agent.** On macOS and Windows, Codex and Claude Code can use the included skill, the `pibrowser-cli` command-line tool, or the standard stdio MCP server (`pibrowser-cli mcp`) to read pages and work with tabs. [External agent setup](docs/reference/external-agent-cli.md)

## 🎬 Local mode demos

### Local development with a live preview

Ask PI Browser in the sidebar to add a difficulty filter to a hiking website. When the agent saves the code, the preview updates automatically. Changing the filter updates both the list of hikes and the result count.

In Local mode, the agent can use network request and response logs alongside browser console logs to debug an issue. It can then edit frontend or backend code and verify the fix in the browser and against the API response.

![PI Browser edits a local project and the live preview shows the new difficulty filter](.github/readme-demos/01-live-development.gif)

<details>
<summary>Functional testing for an online store</summary>

PI Browser reads the acceptance criteria, tests the cart, and places a test order. It finds that the store still charges ¥8 for shipping when the subtotal reaches ¥99.

![PI Browser tests the cart and checkout and finds a bug at the free-shipping threshold](.github/readme-demos/02-functional-testing.gif)

</details>

<details>
<summary>Sending a weekly report to a test inbox</summary>

PI Browser uses sample metrics from a weekly product report to write and send an email to a local test inbox. The page confirms delivery.

![PI Browser drafts an email from a weekly product report and confirms delivery to a test inbox](.github/readme-demos/03-email-delivery.gif)

</details>

## Current status

PI Browser is in active development as an MVP. It supports everyday browsing, persistent sign-ins, conversation history, model configuration, and saving results locally. **Chat** mode can read and navigate webpages. **Local** mode can also act on task tabs and work with local files. A separately built iOS/Android companion preview pairs with the desktop app and continues its conversations.

## Quick start

### 1. Download and install

| Platform | Installer | ZIP archive |
| --- | --- | --- |
| macOS (Apple Silicon) | [`PI-Browser-mac-arm64.dmg`](https://github.com/skyler-developer/pibrowser/releases/latest/download/PI-Browser-mac-arm64.dmg) | [macOS ZIP](https://github.com/skyler-developer/pibrowser/releases/latest/download/PI-Browser-mac-arm64.zip) |
| Windows (x64) | [`PI-Browser-win-x64.exe`](https://github.com/skyler-developer/pibrowser/releases/latest/download/PI-Browser-win-x64.exe) | [Windows ZIP](https://github.com/skyler-developer/pibrowser/releases/latest/download/PI-Browser-win-x64.zip) |

Find all versions and release notes on [GitHub Releases](https://github.com/skyler-developer/pibrowser/releases).

Nightly previews from `main` are built daily. Each new build replaces the previous one. [Nightly builds](https://github.com/skyler-developer/pibrowser/releases/tag/nightly)

- The macOS build uses an ad-hoc signature. If Gatekeeper blocks it on first launch, open **System Settings → Privacy & Security** and select **Open Anyway**.
- The Windows installer is unsigned. If SmartScreen prompts you on first launch, select **More info → Run anyway**.

### 2. Configure a model

Open **Settings → AI and agent**, choose a provider and model, and enter your API key. DeepSeek is a good starting point. You can also configure an OpenAI- or Anthropic-compatible endpoint.

### 3. Try a task

Open a webpage, switch to **Chat** mode, and ask “Summarize this article in three bullet points.” For tasks that involve taking actions or using local files, switch to **Local** mode.

## 🧭 Roadmap

1. **Build PI Browser on a Chromium fork.** Make it easier to move from an existing browser and keep familiar browsing habits.
2. **Extend the mobile companion into a personal agent.** The iOS/Android companion preview already pairs with the desktop app and continues its conversations; the goal is to carry tasks between phone and desktop, coordinate multi-step work across apps, and automate recurring tasks based on your preferences.

## Development and contributing

- **Run from source.** Use Node.js 24 and the pnpm version pinned by the project. [Development setup](ARCHITECTURE.md#development-setup)
- **Report an issue or suggest an improvement.** For bug reports, include your PI Browser version, operating system, and steps to reproduce. [GitHub Issues](https://github.com/skyler-developer/pibrowser/issues)
- **Submit a pull request.** Run `pnpm typecheck`, `pnpm lint`, and `pnpm test` before submitting. [Architecture](ARCHITECTURE.md) · [Contributor guidelines](AGENTS.md)

Find more developer resources in the [documentation index](docs/README.md).

PI Browser is released under the Apache License 2.0. [License](LICENSE)
