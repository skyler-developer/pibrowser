// The message log's own state: whether the reader is at the tail, and the in-conversation search
// that filters the rows and suspends tail following while it is open. AgentPanel hands the result to
// its head, its rows and its composer; nothing here reaches back into the panel.

import { useEffect, useMemo, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { isVisibleStep, type ConversationRow, type Entry } from "./agent-entries";
import type { ComposerHandle } from "./Composer";

export interface ConversationLog {
  listRef: RefObject<HTMLDivElement | null>;
  /** Whether the reader is at the tail; the panel follows it only while this holds. */
  atBottom: boolean;
  setAtBottom: Dispatch<SetStateAction<boolean>>;
  /** The same answer for effects and callbacks that must not re-subscribe on every scroll. */
  atBottomRef: RefObject<boolean>;
  onScroll: () => void;
  jumpToBottom: () => void;
  searchOpen: boolean;
  setSearchOpen: Dispatch<SetStateAction<boolean>>;
  query: string;
  setQuery: Dispatch<SetStateAction<string>>;
  /** The query as the rows match it. */
  needle: string;
  /** The keys of the entries the query matches; null while no search is running. */
  matches: ReadonlySet<number> | null;
  visibleRows: ConversationRow[];
  searchInputRef: RefObject<HTMLInputElement | null>;
  searchTriggerRef: RefObject<HTMLButtonElement | null>;
  openSearch: () => void;
  closeSearch: () => void;
}

export function useConversationLog({ entries, rows, inert, composerRef }: {
  entries: readonly Entry[];
  rows: readonly ConversationRow[];
  inert: boolean;
  composerRef: RefObject<ComposerHandle | null>;
}): ConversationLog {
  const listRef = useRef<HTMLDivElement>(null);
  const [atBottom, setAtBottom] = useState(true);
  const atBottomRef = useRef(true);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const searchTriggerRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchPosition = useRef({ top: 0, atBottom: true });
  const restoreSearchPosition = useRef(false);
  const wasSearchOpen = useRef(false);

  // Follow the tail only while the reader is at the bottom; scrolling up never yanks the view.
  useEffect(() => {
    if (!atBottomRef.current || searchOpen) return;
    const frame = requestAnimationFrame(() => listRef.current?.scrollTo({ top: listRef.current.scrollHeight }));
    return () => cancelAnimationFrame(frame);
  }, [entries, searchOpen]);

  useEffect(() => {
    const log = listRef.current;
    if (!log) return;
    // A growing draft changes the log viewport without adding any messages.
    const observer = new ResizeObserver(() => {
      if (atBottomRef.current && !searchInputRef.current) log.scrollTop = log.scrollHeight;
    });
    observer.observe(log);
    return () => observer.disconnect();
  }, []);

  const onScroll = () => {
    const element = listRef.current;
    if (!element || searchOpen) return;
    const near = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
    atBottomRef.current = near;
    setAtBottom(near);
  };

  const jumpToBottom = () => {
    const element = listRef.current;
    if (!element) return;
    element.focus({ preventScroll: true });
    // Intermediate animation frames look like scrolling away from the tail to onScroll.
    element.scrollTo({ top: element.scrollHeight, behavior: "instant" });
    atBottomRef.current = true;
    setAtBottom(true);
  };

  const closeSearch = () => {
    setQuery("");
    restoreSearchPosition.current = true;
    setSearchOpen(false);
    atBottomRef.current = searchPosition.current.atBottom;
    setAtBottom(searchPosition.current.atBottom);
    // The session surface keeps its search trigger in the sidebar, so focus returns to the composer.
    if (searchTriggerRef.current) searchTriggerRef.current.focus();
    else composerRef.current?.focus({ preventScroll: true });
  };

  const openSearch = () => {
    searchPosition.current = { top: listRef.current?.scrollTop ?? 0, atBottom: atBottomRef.current };
    setSearchOpen(true);
  };

  useEffect(() => {
    const justOpened = searchOpen && !wasSearchOpen.current;
    wasSearchOpen.current = searchOpen;
    if (inert) return;
    if (searchOpen) {
      if (justOpened) searchInputRef.current?.focus();
      return;
    }
    if (restoreSearchPosition.current) {
      restoreSearchPosition.current = false;
      if (listRef.current) listRef.current.scrollTop = searchPosition.current.top;
    }
  }, [searchOpen, inert]);

  const needle = query.trim().toLowerCase();
  const matches = useMemo(() => needle ? new Set(entries.filter((entry) => entry.text.toLowerCase().includes(needle)).map((entry) => entry.key)) : null, [entries, needle]);
  const visibleRows = useMemo(() => matches ? rows.flatMap<ConversationRow>((row) => {
    if (row.kind === "execution") return [];
    if (row.kind === "entry") return matches.has(row.entry.key) ? [row] : [];
    const steps = row.entries.filter((entry) => matches.has(entry.key));
    return steps.length ? [{ ...row, entries: steps, showSummary: !steps.some(isVisibleStep) }] : [];
  }) : [...rows], [matches, rows]);

  return {
    listRef, atBottom, setAtBottom, atBottomRef, onScroll, jumpToBottom,
    searchOpen, setSearchOpen, query, setQuery, needle, matches, visibleRows,
    searchInputRef, searchTriggerRef, openSearch, closeSearch,
  };
}
