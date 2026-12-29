import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import {
  MAX_REPLY, MAX_TURNS, REQUEST_LIFETIME_MS, readPairingLink, type CompanionConversation, type CompanionErrorCode, type CompanionMode, type CompanionSummary, type PromptRequest,
} from "@pibrowser/companion-protocol";
import * as client from "./client";
import type { Connection } from "./client";

type Notice = CompanionErrorCode | "network" | "storage" | "pairing-link" | "unchecked";
type Pending = { id: string; body?: PromptRequest };
const errorCode = (error: unknown): Notice => error instanceof client.CompanionError ? error.code : "network";

export function useCompanion() {
  const [ready, setReady] = useState(false);
  const [connection, setConnection] = useState<Connection | null>(null);
  const [revoked, setRevoked] = useState(false);
  const [incompatible, setIncompatible] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [pairing, setPairing] = useState<(Connection & { code: string }) | null>(null);
  const [comparison, setComparison] = useState("");
  const [busy, setBusy] = useState(false);
  const [online, setOnline] = useState(false);
  const [capabilities, setCapabilities] = useState<{ localExecution: boolean; details: boolean; history: boolean } | null>(null);
  const details = capabilities?.details;
  const supportsHistory = capabilities?.history;
  const localExecution = capabilities?.localExecution === true;
  const [foreground, setForeground] = useState(AppState.currentState !== "background");
  const [reload, setReload] = useState(0);
  const [listReload, setListReload] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [conversations, setConversations] = useState<CompanionSummary[]>([]);
  const [conversation, setConversation] = useState<CompanionConversation | null>(null);
  const [olderLoading, setOlderLoading] = useState(false);
  const [draft, setDraft] = useState("");
  const [preferredMode, setMode] = useState<CompanionMode>("local");
  const mode = capabilities?.localExecution === false ? "chat" : preferredMode;
  const [pending, setPendingState] = useState<Pending | null>(null);
  const pendingRef = useRef<Pending | null>(null);
  const lock = useRef(false);
  const pairingSequence = useRef(0);
  const viewRevision = useRef(0);
  const loadingOlder = useRef(false);

  const setPending = useCallback((value: Pending | null) => {
    pendingRef.current = value;
    setPendingState(value);
  }, []);

  useEffect(() => {
    let active = true;
    void Promise.all([client.loadConnection(), client.loadPending()]).then(([saved, id]) => {
      if (!active) return;
      setConnection(saved);
      setPending(saved && id ? { id } : null);
    }).catch(() => { if (active) setNotice("storage"); }).finally(() => { if (active) setReady(true); });
    const subscription = AppState.addEventListener("change", (state) => setForeground(state === "active"));
    return () => { active = false; subscription.remove(); };
  }, [setPending]);

  const markRevoked = useCallback(() => {
    viewRevision.current++;
    loadingOlder.current = false;
    setOlderLoading(false);
    setOnline(false);
    setRevoked(true);
    setConversations([]);
    setConversation(null);
    setNotice("unauthorized");
  }, []);

  const select = useCallback((id: string | null, initialMode: CompanionMode = "local") => {
    viewRevision.current++;
    loadingOlder.current = false;
    setOlderLoading(false);
    setSelectedId(id);
    setConversation((current) => current?.id === id ? current : null);
    setDraft("");
    setMode(initialMode);
    setNotice(null);
  }, []);

  const finishSend = useCallback(async (result: { conversationId: string }) => {
    if (selectedId !== result.conversationId) select(result.conversationId, preferredMode);
    else setDraft("");
    setPending(null);
    setListReload((value) => value + 1);
    await client.savePending(null).catch(() => setNotice("storage"));
  }, [preferredMode, select, selectedId, setPending]);

  useEffect(() => {
    if (!connection || revoked || incompatible || !foreground) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let delay = 2000;
    const refresh = async () => {
      try {
        const [history, available] = await Promise.all([client.list(connection), client.capabilities(connection)]);
        if (!active) return;
        setConversations(history.conversations);
        setCapabilities({ ...available, history: history.history });
        if (!selectedId) setOnline(true);
        delay = 2000;
        timer = setTimeout(refresh, 12_000);
      } catch (error) {
        if (!active) return;
        if (errorCode(error) === "unauthorized") { markRevoked(); return; }
        if (errorCode(error) === "incompatible") { setIncompatible(true); setOnline(false); setNotice("incompatible"); return; }
        if (!selectedId) setOnline(false);
        timer = setTimeout(refresh, delay);
        delay = Math.min(delay * 2, 15_000);
      }
    };
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, [connection, foreground, incompatible, listReload, markRevoked, reload, revoked, selectedId]);

  useEffect(() => {
    if (!connection || !selectedId || revoked || incompatible || !foreground || details === undefined || supportsHistory === undefined) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let close: (() => void) | undefined;
    let delay = 1000;
    const connect = () => {
      close = client.subscribe(connection, selectedId, { details, history: supportsHistory }, (event) => {
        if (!active) return;
        if (event.type === "snapshot") {
          if (event.conversation.id !== selectedId) return;
          delay = 1000;
          setOnline(true);
          setConversation((current) => {
            const next = event.conversation;
            if (current?.id !== selectedId || !next.turns.length) return next;
            const first = current.turns.findIndex(({ id }) => id === next.turns[0]?.id);
            return next.olderThan !== undefined && first > 0 ? { ...next, turns: [...current.turns.slice(0, first), ...next.turns], olderThan: current.olderThan } : next;
          });
        } else if (event.type === "delta" && event.conversationId === selectedId) {
          setConversation((current) => current?.id === selectedId ? {
            ...current, turns: current.turns.map((turn) => turn.id === event.taskId && turn.status === "running" ? { ...turn, reply: (turn.reply + event.text).slice(0, MAX_REPLY) } : turn),
          } : current);
        } else if (event.type === "turn" && event.conversationId === selectedId) {
          const turn = event.turn;
          setConversation((current) => {
            if (current?.id !== selectedId) return current;
            const turns = current.turns.some(({ id }) => id === turn.id)
              ? current.turns.map((item) => item.id === turn.id ? turn : item)
              : supportsHistory ? [...current.turns, turn] : [...current.turns, turn].slice(-MAX_TURNS);
            return { ...current, turns };
          });
          if (turn.status !== "running") setListReload((value) => value + 1);
        }
      }, (code) => {
        if (!active) return;
        setOnline(false);
        // A request or a frame the desktop cannot read (a version this app does not speak) will
        // never pass: say so instead of reconnecting for good.
        if (code === 4426 || code === 4400) { setIncompatible(true); setNotice("incompatible"); return; }
        if (code === 4401) { markRevoked(); return; }
        if (code === 4404) {
          setConversations((items) => items.filter(({ id }) => id !== selectedId));
          select(null);
          setNotice("not-found");
          return;
        }
        if (code === 4410) {
          viewRevision.current++;
          loadingOlder.current = false;
          setOlderLoading(false);
          setConversation(null);
          setConversations((items) => items.filter((item) => !item.readOnly));
          setCapabilities(null);
          setReload((value) => value + 1);
          return;
        }
        if (code === 4411) { setReload((value) => value + 1); return; }
        timer = setTimeout(connect, delay);
        delay = Math.min(delay * 2, 15_000);
      });
    };
    connect();
    return () => { active = false; clearTimeout(timer); close?.(); };
  }, [connection, details, foreground, incompatible, markRevoked, reload, revoked, select, selectedId, supportsHistory]);

  useEffect(() => {
    if (!pairing || !foreground) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const device = Platform.OS === "ios" ? "iPhone" : Platform.OS === "android" ? "Android" : "Expo Preview";
    const finish = async () => {
      try {
        const result = await client.pair(pairing, pairing.code, device);
        if (!active) return;
        if (result.status === "pending") {
          setComparison(result.comparison);
          timer = setTimeout(finish, 1300);
        } else {
          const next = { endpoint: pairing.endpoint, token: pairing.token, ...(pairing.relay ? { relay: pairing.relay } : {}) };
          try { await client.saveConnection(next); }
          catch { if (active) { setPairing(null); setNotice("storage"); } return; }
          if (!active) return;
          setConnection(next);
          setRevoked(false);
          setIncompatible(false);
          setPairing(null);
        }
      } catch (error) {
        if (!active) return;
        setPairing(null);
        setNotice(errorCode(error));
      }
    };
    void finish();
    return () => { active = false; clearTimeout(timer); };
  }, [foreground, pairing]);

  useEffect(() => {
    if (!connection?.relay || !foreground || !online || !pending || revoked) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expires = Number(pending.id.slice(0, 13)) + REQUEST_LIFETIME_MS;
    const check = async () => {
      if (!lock.current) {
        try {
          const receipt = await client.receipt(connection, pending.id);
          if (!active || pendingRef.current?.id !== pending.id) return;
          if (!lock.current) {
            lock.current = true;
            try { setNotice(null); await finishSend(receipt); }
            finally { lock.current = false; }
            return;
          }
        } catch (error) {
          if (!active || pendingRef.current?.id !== pending.id) return;
          if (errorCode(error) === "unauthorized") { markRevoked(); return; }
          // A missing or unavailable receipt does not authorize replaying the request.
        }
      }
      if (active && Date.now() < expires) timer = setTimeout(check, 4000);
    };
    void check();
    return () => { active = false; clearTimeout(timer); };
  }, [connection, finishSend, foreground, markRevoked, online, pending, revoked]);

  async function beginPairing(link: string) {
    const parsed = readPairingLink(link, client.localPreview);
    if (!parsed) { setNotice("pairing-link"); return; }
    const sequence = ++pairingSequence.current;
    setNotice(null);
    setComparison("");
    try {
      const token = await client.makeToken();
      if (sequence === pairingSequence.current) setPairing({ ...parsed, token });
    } catch { if (sequence === pairingSequence.current) setNotice("storage"); }
  }

  function cancelPairing() {
    ++pairingSequence.current;
    setPairing(null);
    setComparison("");
  }

  async function run(action: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setNotice(null);
    try { await action(); }
    catch (error) {
      const code = errorCode(error);
      if (code === "unauthorized") markRevoked();
      else setNotice(code);
    } finally { lock.current = false; setBusy(false); }
  }

  async function send() {
    if (!connection || revoked || !online || pending || !draft.trim()) return;
    if (selectedId && (conversation?.id !== selectedId || conversation.readOnly)) return;
    if (mode === "local" && !localExecution) { setNotice("local-disabled"); return; }
    await run(async () => {
      const id = client.makeRequestId();
      const body = { requestId: id, ...(selectedId ? { conversationId: selectedId } : {}), text: draft.trim(), ...(mode === "local" ? { mode } : {}) };
      try { await client.savePending(id); }
      catch { setNotice("storage"); return; }
      setPending({ id, body });
      try { await finishSend(await client.send(connection, body)); }
      catch (error) {
        const code = errorCode(error);
        if (["bad-request", "not-found", "busy", "offline", "expired", "limited", "local-disabled"].some((known) => known === code)) {
          await client.savePending(null).catch(() => undefined);
          setPending(null);
          if (code === "local-disabled") setListReload((value) => value + 1);
          throw error;
        }
        if (code === "unauthorized") throw error;
        setNotice("unchecked");
      }
    });
  }

  async function checkPending(retry = false) {
    if (!connection || !pending || revoked) return;
    await run(async () => {
      try { await finishSend(await client.receipt(connection, pending.id)); }
      catch (error) {
        if (errorCode(error) === "not-found") {
          if (retry && pending.body) {
            try { await finishSend(await client.send(connection, pending.body)); }
            catch (failure) {
              if (errorCode(failure) === "local-disabled") setListReload((value) => value + 1);
              throw failure instanceof client.CompanionError ? failure : new client.CompanionError("uncertain");
            }
            return;
          }
          setNotice("unchecked");
        } else throw error;
      }
    });
  }

  async function forgetPending() {
    await run(async () => {
      await client.savePending(null);
      setPending(null);
    });
  }

  async function stop() {
    const turn = conversation?.turns.at(-1);
    if (!connection || !selectedId || !conversation || conversation.readOnly || !turn || turn.status !== "running") return;
    await run(() => client.stop(connection, selectedId, turn.id));
  }

  async function loadOlder() {
    const before = conversation?.olderThan;
    if (!connection || !selectedId || before === undefined || revoked || loadingOlder.current) return;
    const revision = viewRevision.current;
    loadingOlder.current = true;
    setOlderLoading(true);
    setNotice(null);
    try {
      const page = await client.olderTurns(connection, selectedId, before);
      if (revision !== viewRevision.current) return;
      setConversation((current) => {
        if (current?.id !== selectedId || current.olderThan !== before) return current;
        const ids = new Set(current.turns.map(({ id }) => id));
        return { ...current, turns: [...page.turns.filter(({ id }) => !ids.has(id)), ...current.turns], olderThan: page.olderThan };
      });
    } catch (error) {
      if (revision !== viewRevision.current) return;
      const code = errorCode(error);
      if (code === "unauthorized") markRevoked();
      else setNotice(code);
    } finally {
      if (revision === viewRevision.current) {
        loadingOlder.current = false;
        setOlderLoading(false);
      }
    }
  }

  async function forget() {
    await run(async () => {
      await client.saveConnection(null);
      setConnection(null);
      setRevoked(false);
      setIncompatible(false);
      setPending(null);
      setOnline(false);
      setCapabilities(null);
      setConversations([]);
      select(null);
    });
  }

  return {
    ready, connection, revoked, incompatible, notice, busy, online, comparison, pairing: Boolean(pairing),
    conversations, selectedId, conversation, draft, setDraft, pending, mode, setMode,
    localExecution,
    supportsHistory: capabilities?.history === true,
    historyLoaded: capabilities !== null, olderLoading, loadOlder,
    beginPairing, cancelPairing, select, send, checkPending, forgetPending, stop, forget,
    refreshHistory: () => setListReload((value) => value + 1),
    reconnect: () => { setIncompatible(false); setNotice(null); setReload((value) => value + 1); },
  };
}
