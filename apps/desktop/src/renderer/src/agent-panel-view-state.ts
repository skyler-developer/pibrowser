// What the panel's rows draw from besides the conversation itself: the reader's own disclosure
// choices per node, stage, run and execution group, which answer was just copied, and the clock a
// running row measures its elapsed time against. The panel hands the result to its rows through
// EntryView and StepView; nothing here reaches back into the panel.

import { useCallback, useEffect, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { copyText } from "./Markdown";
import type { Entry } from "./agent-entries";
import { t } from "./ui-text";

type Overrides = ReadonlyMap<number, boolean>;

export interface EntryViewState {
  /** Per-node disclosure overrides for tools and reasoning. */
  nodeOverrides: Overrides;
  setNodeOverrides: Dispatch<SetStateAction<Overrides>>;
  /** Nodes showing a return in full instead of its recent tail; empty means every node shows the tail. */
  fullOutputs: ReadonlySet<number>;
  setFullOutputs: Dispatch<SetStateAction<ReadonlySet<number>>>;
  /** Per-stage and per-run disclosure overrides; without one, each follows its own steps. */
  stageOverrides: Overrides;
  setStageOverrides: Dispatch<SetStateAction<Overrides>>;
  runOverrides: Overrides;
  setRunOverrides: Dispatch<SetStateAction<Overrides>>;
  /** The reader's own open/closed choice per execution group. */
  groupOverrides: Overrides;
  setGroupOverrides: Dispatch<SetStateAction<Overrides>>;
  /** The reply whose answer was just copied, so its copy control reads as done. */
  copiedKey: number | null;
  setCopiedKey: Dispatch<SetStateAction<number | null>>;
  /** When the panel last ticked; a running command's elapsed time is measured against it. */
  now: number;
  toggleNode(entryKey: number, open: boolean): void;
  toggleFullOutput(entryKey: number): void;
  copyAnswer(entry: Entry): Promise<void>;
  /** Forgets every disclosure choice and the copied marker: another conversation is on screen. */
  resetEntryView(): void;
}

export function useEntryViewState({ entries, mounted, setActionError }: {
  entries: readonly Entry[];
  mounted: RefObject<boolean>;
  setActionError: (message: string) => void;
}): EntryViewState {
  const [nodeOverrides, setNodeOverrides] = useState<Overrides>(new Map());
  const [fullOutputs, setFullOutputs] = useState<ReadonlySet<number>>(new Set());
  const [stageOverrides, setStageOverrides] = useState<Overrides>(new Map());
  const [runOverrides, setRunOverrides] = useState<Overrides>(new Map());
  const [groupOverrides, setGroupOverrides] = useState<Overrides>(new Map());
  const [copiedKey, setCopiedKey] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());

  // Live elapsed time for running tool rows.
  useEffect(() => {
    if (!entries.some((entry) => entry.running && (entry.kind === "tool" || entry.kind === "browser"))) return;
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [entries]);

  const toggleNode = (entryKey: number, open: boolean) => {
    setNodeOverrides((current) => {
      const next = new Map(current);
      next.set(entryKey, !open);
      return next;
    });
  };

  const toggleFullOutput = (entryKey: number) => {
    setFullOutputs((current) => {
      const next = new Set(current);
      if (next.has(entryKey)) next.delete(entryKey);
      else next.add(entryKey);
      return next;
    });
  };

  const copyAnswer = async (entry: Entry) => {
    try {
      if (!await copyText(entry.text)) throw new Error("Clipboard copy was rejected");
      if (!mounted.current) return;
      setCopiedKey(entry.key);
      window.setTimeout(() => {
        if (mounted.current) setCopiedKey((current) => current === entry.key ? null : current);
      }, 1200);
    } catch {
      if (mounted.current) setActionError(t("复制回答失败，请允许剪贴板访问后重试。", "Couldn't copy the answer. Allow clipboard access and try again."));
    }
  };

  const resetEntryView = useCallback(() => {
    setNodeOverrides(new Map());
    setFullOutputs(new Set());
    setStageOverrides(new Map());
    setRunOverrides(new Map());
    setGroupOverrides(new Map());
    setCopiedKey(null);
  }, []);

  return {
    nodeOverrides, setNodeOverrides,
    fullOutputs, setFullOutputs,
    stageOverrides, setStageOverrides,
    runOverrides, setRunOverrides,
    groupOverrides, setGroupOverrides,
    copiedKey, setCopiedKey,
    now,
    toggleNode, toggleFullOutput, copyAnswer, resetEntryView,
  };
}
