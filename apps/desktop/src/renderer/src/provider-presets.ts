import { t } from "./ui-text";
import type { CustomApi, CustomAuthStyle } from "../../shared/ipc";

/** Template for the "add provider" dialog: selecting one prefills the form; every field stays editable.
 * Base URLs and model ids are public knowledge and may drift per vendor — "获取模型列表" remains the
 * source of truth once the endpoint is filled in. */
export type ProviderPreset = {
  id: string;
  name: string;
  api: CustomApi;
  authStyle?: CustomAuthStyle;
  baseUrl: string;
  models: string[];
};

/** Curated list of common vendors, gateways and local runtimes (ExecPlan 2026-12-07 §F8). */
export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: "openai",
    name: "OpenAI",
    api: "openai-completions",
    baseUrl: "https://api.openai.com/v1",
    models: ["gpt-4o", "gpt-4.1", "o3"],
  },
  {
    id: "anthropic",
    name: "Anthropic",
    api: "anthropic-messages",
    authStyle: "x-api-key",
    baseUrl: "https://api.anthropic.com",
    models: ["claude-sonnet-4-5", "claude-opus-4-1"],
  },
  {
    id: "gemini-openai",
    name: t("Google Gemini（OpenAI 兼容）", "Google Gemini (OpenAI compatible)"),
    api: "openai-completions",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    models: ["gemini-2.5-pro", "gemini-2.5-flash"],
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    api: "openai-completions",
    baseUrl: "https://api.deepseek.com/v1",
    models: ["deepseek-chat", "deepseek-reasoner"],
  },
  {
    id: "moonshot",
    name: "Moonshot Kimi",
    api: "openai-completions",
    baseUrl: "https://api.moonshot.cn/v1",
    models: ["kimi-k2-0711-preview", "kimi-latest"],
  },
  {
    id: "zhipu",
    name: t("智谱 GLM", "Zhipu GLM"),
    api: "openai-completions",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    models: ["glm-4-plus", "glm-4-flash"],
  },
  {
    id: "dashscope",
    name: t("阿里云百炼（Qwen 兼容模式）", "Alibaba Cloud Bailian (Qwen compatible mode)"),
    api: "openai-completions",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    models: ["qwen-max", "qwen-plus", "qwen-turbo"],
  },
  {
    id: "volcengine-ark",
    name: t("火山方舟（豆包）", "Volcengine Ark (Doubao)"),
    api: "openai-completions",
    baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
    models: ["doubao-seed-1-6", "doubao-pro-32k"],
  },
  {
    id: "minimax",
    name: "MiniMax",
    api: "openai-completions",
    baseUrl: "https://api.minimaxi.com/v1",
    models: ["MiniMax-M1", "MiniMax-Text-01"],
  },
  {
    id: "siliconflow",
    name: t("SiliconFlow 硅基流动", "SiliconFlow"),
    api: "openai-completions",
    baseUrl: "https://api.siliconflow.cn/v1",
    models: ["deepseek-ai/DeepSeek-V3.1", "Qwen/Qwen3-235B-A22B"],
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    api: "openai-completions",
    baseUrl: "https://openrouter.ai/api/v1",
    models: ["openai/gpt-4o", "anthropic/claude-sonnet-4.5", "deepseek/deepseek-chat"],
  },
  {
    id: "groq",
    name: "Groq",
    api: "openai-completions",
    baseUrl: "https://api.groq.com/openai/v1",
    models: ["llama-3.3-70b-versatile", "qwen/qwen3-32b"],
  },
  {
    id: "mistral",
    name: "Mistral AI",
    api: "openai-completions",
    baseUrl: "https://api.mistral.ai/v1",
    models: ["mistral-large-latest", "mistral-small-latest"],
  },
  {
    id: "xai",
    name: "xAI Grok",
    api: "openai-completions",
    baseUrl: "https://api.x.ai/v1",
    models: ["grok-4", "grok-4-fast"],
  },
  {
    id: "perplexity",
    name: "Perplexity",
    api: "openai-completions",
    baseUrl: "https://api.perplexity.ai",
    models: ["sonar", "sonar-pro"],
  },
  {
    id: "ollama",
    name: t("Ollama（本机）", "Ollama (local)"),
    api: "openai-completions",
    baseUrl: "http://127.0.0.1:11434/v1",
    models: ["qwen3:8b", "llama3.1:8b"],
  },
  {
    id: "lmstudio",
    name: t("LM Studio（本机）", "LM Studio (local)"),
    api: "openai-completions",
    baseUrl: "http://127.0.0.1:1234/v1",
    models: [],
  },
];
