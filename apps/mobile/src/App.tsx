import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode, type Ref } from "react";
import {
  AccessibilityInfo, Animated, BackHandler, Easing, FlatList, Keyboard, KeyboardAvoidingView, Modal, PanResponder, Platform, Pressable, ScrollView, StatusBar, StyleSheet, Text, TextInput, View, useColorScheme, useWindowDimensions,
  type ListRenderItem,
} from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import { LinearGradient } from "expo-linear-gradient";
import * as SplashScreen from "expo-splash-screen";
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { MAX_PROMPT, type CompanionActivityKind, type CompanionAttention, type CompanionSummary, type CompanionTurn } from "@pibrowser/companion-protocol";
import productIcon from "../assets/splash-icon.png";
import { localPreview } from "./client";
import { useCompanion } from "./useCompanion";

const chinese = /^(zh|yue)/i.test(Intl.DateTimeFormat().resolvedOptions().locale);
const t = (zh: string, en: string) => chinese ? zh : en;
void SplashScreen.preventAutoHideAsync().catch(() => undefined);
const colors = {
  light: {
    gradient: ["#ebf1fe", "#f6f7fc"] as const, sheet: "#f6f9fe", glass: "rgba(255,255,255,0.72)", inset: "rgba(255,255,255,0.55)",
    ink: "#1e232e", muted: "#4f5562", faint: "#646974", line: "rgba(11,21,45,0.09)", accent: "#4b67b4", onAccent: "#ffffff",
    selection: "rgba(75,103,180,0.09)", bubble: "#d9e4fd", danger: "#a54743", success: "#3f8065", warning: "#86601b", scrim: "rgba(11,17,31,0.32)",
  },
  dark: {
    gradient: ["#1d222c", "#1b1c23"] as const, sheet: "#272c36", glass: "rgba(46,51,63,0.84)", inset: "rgba(255,255,255,0.06)",
    ink: "#e6e9f0", muted: "#b6bbc5", faint: "#9a9ea9", line: "rgba(255,255,255,0.10)", accent: "#97b1f0", onAccent: "#121c34",
    selection: "rgba(151,177,240,0.18)", bubble: "#293144", danger: "#e69089", success: "#8ac9a9", warning: "#eed187", scrim: "rgba(0,0,0,0.48)",
  },
};
type Palette = (typeof colors)[keyof typeof colors];

type GlyphName = "menu" | "search" | "folder" | "chats" | "down" | "right" | "back" | "plus" | "close" | "check" | "sort" | "send" | "stop" | "lock" | "pin" | "computer" | "scan" | "refresh";

function Glyph({ name, color }: { name: GlyphName; color: string }) {
  const bar = (left: number, top: number, width: number, rotate = 0) => (
    <View key={left + "/" + top + "/" + rotate} style={{ position: "absolute", left, top, width, height: 1.7, borderRadius: 1, backgroundColor: color, transform: [{ rotate: rotate + "deg" }] }} />
  );
  const box = (left: number, top: number, width: number, height: number, radius: number, filled = false) => (
    <View key={left + "/" + top} style={{ position: "absolute", left, top, width, height, borderRadius: radius, borderColor: color, borderWidth: filled ? 0 : 1.5, backgroundColor: filled ? color : "transparent" }} />
  );
  const marks: Record<GlyphName, () => ReactNode> = {
    menu: () => [bar(3, 5, 14), bar(3, 9, 10), bar(3, 13, 14)],
    search: () => [box(2, 2, 12, 12, 6), bar(11, 14, 7, 45)],
    folder: () => [box(2, 6, 16, 11, 2), bar(3, 4, 6), bar(7, 5, 4, 32)],
    chats: () => [box(2, 3, 14, 11, 3), bar(4, 12, 5, -48), bar(8, 16, 9), bar(17, 8, 7, 90)],
    down: () => [bar(4, 9, 7, 45), bar(9, 9, 7, -45)],
    right: () => [bar(7, 6, 7, 45), bar(7, 11, 7, -45)],
    back: () => [bar(3, 9, 14), bar(3, 6, 7, -45), bar(3, 12, 7, 45)],
    plus: () => [bar(3, 9, 14), bar(3, 9, 14, 90)],
    close: () => [bar(3, 9, 14, 45), bar(3, 9, 14, -45)],
    check: () => [bar(3, 11, 7, 45), bar(7, 9, 11, -47)],
    sort: () => [bar(3, 5, 14), bar(3, 9, 10), bar(3, 13, 6)],
    send: () => [bar(3, 9, 14, 90), bar(4, 6, 7, -45), bar(9, 6, 7, 45)],
    stop: () => box(5, 5, 10, 10, 2, true),
    lock: () => [box(6, 3, 8, 10, 4), box(4, 8, 12, 9, 2, true)],
    pin: () => [box(7, 3, 6, 7, 1.5), bar(4, 10, 12), bar(6, 14, 8, 90)],
    computer: () => [box(2, 3, 16, 11, 2), bar(7, 15, 6, 90), bar(5, 17, 10)],
    scan: () => [bar(2, 3, 5), bar(13, 3, 5), bar(2, 15, 5), bar(13, 15, 5), bar(0, 5, 5, 90), bar(15, 5, 5, 90), bar(0, 13, 5, 90), bar(15, 13, 5, 90), box(8, 8, 4, 4, 0.5, true)],
    refresh: () => [box(3, 3, 14, 14, 7), bar(12, 5, 6), bar(15, 2, 5, 90)],
  };
  return <View accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none" style={styles.glyph}>{marks[name]()}</View>;
}

function LoadingIcon({ size }: { size: number }) {
  const [reduceMotion, setReduceMotion] = useState<boolean | null>(null);
  const [spin] = useState(() => new Animated.Value(0));
  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((enabled) => { if (active) setReduceMotion(enabled); }).catch(() => { if (active) setReduceMotion(false); });
    const listener = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduceMotion);
    return () => { active = false; listener.remove(); };
  }, []);
  useEffect(() => {
    if (reduceMotion !== false) {
      spin.setValue(0);
      return;
    }
    const loop = Animated.loop(Animated.timing(spin, { toValue: 1, duration: 1200, easing: Easing.linear, useNativeDriver: Platform.OS !== "web" }));
    loop.start();
    return () => loop.stop();
  }, [reduceMotion, spin]);
  return (
    <Animated.Image accessible accessibilityLabel={t("正在加载", "Loading")} source={productIcon}
      style={{ width: size, height: size, transform: [{ rotate: spin.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] }) }] }} />
  );
}

const notices = {
  "bad-request": t("检查消息或配对链接后再试。", "Check the message or pairing link and try again."),
  unauthorized: t("电脑上的配对已失效，请重新配对。", "Pairing is no longer active. Pair with the computer again."),
  "local-disabled": t("当前电脑端无法使用本机模式，请更新电脑上的 PI 浏览器。", "Local mode is unavailable on this host. Update PI Browser on your computer."),
  "invalid-invite": t("配对码已过期或被拒绝，请在电脑上生成新的配对码。", "The code expired or was declined. Create a new one on the computer."),
  "not-found": t("电脑上的这条会话已不可用。", "This conversation is no longer available on the computer."),
  busy: t("电脑正在处理请求，请稍后再试。", "The computer is processing a request. Try again in a moment."),
  offline: t("请打开电脑上的 PI 浏览器普通窗口。", "Open a regular PI Browser window on your computer."),
  uncertain: t("电脑还没有确认是否受理，请先查询原请求。", "The computer has not confirmed receipt. Check the original request."),
  conflict: t("这次请求与已有记录冲突，请检查原请求或重新配对。", "This request conflicts with an earlier one. Check it or pair again."),
  expired: t("请求已过期。核对电脑历史后再发送。", "The request expired. Check the computer's history before sending again."),
  limited: t("电脑正在执行较多任务，请稍后再试。", "The computer is handling several tasks. Try again shortly."),
  incompatible: t("两端版本不兼容，请更新 PI 浏览器。", "The app versions are incompatible. Update PI Browser."),
  failed: t("电脑未完成请求，请检查连接后再试。", "The computer could not complete the request. Check the connection and try again."),
  network: t("无法连接到电脑，请检查网络及桌面端的手机连接状态。", "Could not reach the computer. Check your network and Mobile connection on the desktop."),
  storage: t("无法保存设备凭据或请求记录。", "Could not save the connection or request record."),
  "pairing-link": t("请扫描或粘贴 PI 浏览器生成的配对链接。", "Scan or paste the pairing link generated by PI Browser."),
  unchecked: t("还没有找到受理记录。请先核对电脑上的会话。", "No receipt is available yet. Check the conversation on the computer."),
};

const statusText: Record<CompanionTurn["status"], string> = {
  running: t("正在回复…", "Replying…"), done: "", "done-warnings": t("已完成，有提示", "Completed with notes"),
  "needs-handoff": t("请到电脑继续操作", "Continue on the computer"), "needs-review": t("请到电脑核对结果", "Review the result on the computer"),
  cancelled: t("已停止", "Stopped"), failed: t("回复失败，请在电脑查看详细原因。", "The reply failed. Check the details on the computer."),
  interrupted: t("任务已中断", "Interrupted"),
};

const activityText: Record<CompanionActivityKind, string> = {
  browser: t("正在操作网页…", "Working in the browser…"),
  command: t("正在执行电脑命令…", "Running a command on the computer…"),
  file: t("正在处理电脑文件…", "Working with files on the computer…"),
  other: t("正在运行工具…", "Running a tool…"),
};

const attentionText: Record<CompanionAttention, string> = {
  "sign-in": t("请在电脑的任务页面登录或完成验证，再回来续聊。", "Sign in or complete verification on the task page on your computer, then continue the chat."),
  "desktop-action": t("请到电脑处理当前任务页面上的提示。", "Respond to the prompt on the task page on your computer."),
  "blocked-site": t("电脑的站点名单阻止了访问，请到电脑查看该任务。", "The computer blocked a website. Review the task on your computer."),
  review: t("请在电脑查看原回执和页面结果，再决定是否继续。", "Check the original receipt and page result on the computer before continuing."),
};

function Button({ label, onPress, palette, primary, disabled, compact, selected, expanded, icon, iconOnly, sendKey, focusRef }: {
  label: string; onPress(): void; palette: Palette; primary?: boolean; disabled?: boolean; compact?: boolean; selected?: boolean;
  icon?: GlyphName; iconOnly?: boolean; sendKey?: boolean; expanded?: boolean; focusRef?: Ref<ComponentRef<typeof View>>;
}) {
  const foreground = primary && !disabled ? palette.onAccent : disabled && sendKey ? palette.faint : palette.ink;
  return (
    <Pressable ref={focusRef} accessibilityLabel={label} accessibilityRole={selected === undefined ? "button" : "radio"} aria-checked={selected} aria-expanded={expanded} accessibilityState={{ disabled }} disabled={disabled} hitSlop={sendKey ? 4 : undefined} onPress={onPress} style={({ pressed }) => [
      styles.button, compact && styles.compact, iconOnly && styles.iconButton, sendKey && styles.sendButton,
      { borderColor: primary && !disabled || sendKey ? "transparent" : palette.line, backgroundColor: primary && !disabled ? palette.accent : pressed || sendKey ? palette.selection : palette.glass, opacity: disabled && !sendKey ? 0.52 : 1 },
    ]}>
      {icon ? <Glyph name={icon} color={foreground} /> : null}
      {!iconOnly ? <Text style={[styles.buttonText, { color: foreground }]}>{label}</Text> : null}
    </Pressable>
  );
}

function Body({ children, palette, danger }: { children: ReactNode; palette: Palette; danger?: boolean }) {
  return <Text accessibilityRole={danger ? "alert" : undefined} style={[styles.copy, { color: danger ? palette.danger : palette.muted }]}>{children}</Text>;
}

type ProjectGroup = { key: string; name: string; chats: CompanionSummary[] };
type HistoryDayRow = { key: string; chat: CompanionSummary; nested: boolean; pinned?: boolean } | { key: string; label: string };
type HistoryRow = HistoryDayRow | { key: string; group: ProjectGroup; expanded: boolean };
const UNASSIGNED = "unassigned";
const projectKey = (chat: CompanionSummary) => chat.project ? "project:" + chat.project.id : UNASSIGNED;
const historyTime = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const historyDays = [t("今天", "Today"), t("昨天", "Yesterday"), t("本周", "This week"), t("更早", "Earlier")] as const;
function formatHistoryTime(value: string): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? historyTime.format(date) : "";
}

function localCalendarDay(date: Date): number {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000;
}

function historyByDay(chats: CompanionSummary[]): HistoryDayRow[] {
  const rows: HistoryDayRow[] = [];
  const now = new Date();
  const today = localCalendarDay(now);
  const monday = today - (now.getDay() + 6) % 7;
  let previous = -1;
  for (const chat of [...chats].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))) {
    const day = localCalendarDay(new Date(chat.updatedAt));
    const index = day >= today ? 0 : day === today - 1 ? 1 : day >= monday ? 2 : 3;
    if (index !== previous) rows.push({ key: "day:" + index, label: historyDays[index] });
    rows.push({ key: "chat:" + chat.id, chat, nested: false });
    previous = index;
  }
  return rows;
}

function ConversationRow({ chat, current, palette, nested, showPin = true, showProject, disabled, open }: {
  chat: CompanionSummary; current: boolean; palette: Palette; nested?: boolean; showPin?: boolean; showProject?: boolean;
  disabled: boolean; open(id: string): void;
}) {
  const title = chat.title.trim() || t("未命名会话", "Untitled conversation");
  const waiting = chat.status === "needs-handoff" || chat.status === "needs-review";
  const meta = [chat.project?.name, formatHistoryTime(chat.updatedAt), chat.readOnly ? t("只读", "Read only") : null,
    chat.starred ? t("已置顶", "Pinned") : null, statusText[chat.status]].filter(Boolean).join(" · ");

  return (
    <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityHint={meta} aria-current={current || undefined}
      accessibilityState={{ selected: current }} disabled={disabled} onPress={() => open(chat.id)} style={({ pressed }) => [styles.historyRow,
        nested && styles.nestedHistoryRow, { backgroundColor: pressed || current ? palette.selection : "transparent", opacity: disabled ? 0.55 : 1 }]}>
      <View style={styles.rowName}>
        <Text numberOfLines={1} style={[styles.sessionTitle, { color: palette.ink, fontWeight: current ? "600" : "400" }]}>{title}</Text>
        {showProject && chat.project ? <Text numberOfLines={1} style={[styles.small, { color: palette.faint }]}>{chat.project.name}</Text> : null}
      </View>
      {showPin && chat.starred ? <Glyph name="pin" color={palette.faint} /> : null}
      {chat.status === "running" ? <View style={[styles.historyDot, { backgroundColor: palette.accent }]} />
        : waiting ? <Text style={[styles.small, { color: palette.warning }]}>{t("待处理", "Pending")}</Text>
        : chat.readOnly ? <Glyph name="lock" color={palette.faint} /> : null}
    </Pressable>
  );
}

function ConversationHistory({ app, palette, scope, setScope, grouped, setGrouped, collapsed, setCollapsed, open, search, searchRef, showProjects, setShowProjects, header, short }: {
  app: ReturnType<typeof useCompanion>;
  palette: Palette;
  scope: string | null;
  setScope(scope: string | null): void;
  grouped: boolean;
  setGrouped(grouped: boolean): void;
  collapsed: ReadonlySet<string>;
  setCollapsed(keys: ReadonlySet<string>): void;
  open(id: string): void;
  search(): void;
  searchRef: Ref<ComponentRef<typeof View>>;
  showProjects: boolean;
  setShowProjects(open: boolean): void;
  header: ReactNode;
  short: boolean;
}) {
  const groups = useMemo(() => {
    const grouped = new Map<string, ProjectGroup>();
    for (const chat of app.conversations) {
      const key = projectKey(chat);
      const existing = grouped.get(key);
      if (existing) existing.chats.push(chat);
      else grouped.set(key, { key, name: chat.project?.name ?? t("未关联项目", "No project"), chats: [chat] });
    }
    return [...grouped.values()].sort((first, second) => Number(first.key === UNASSIGNED) - Number(second.key === UNASSIGNED));
  }, [app.conversations]);
  const selected = groups.find(({ key }) => key === scope);
  const allLabel = t("全部会话", "All conversations");
  const activeLabel = selected?.name ?? allLabel;
  const rows: HistoryRow[] = [];
  const chats = selected?.chats ?? app.conversations;
  const byProject = app.supportsHistory && grouped && !selected;
  const loose = byProject ? chats.filter((chat) => !chat.project) : chats;
  const pinned = loose.filter((chat) => chat.starred);
  if (pinned.length) {
    rows.push({ key: "pinned", label: t("置顶", "Pinned") });
    for (const chat of pinned) rows.push({ key: "chat:" + chat.id, chat, nested: false, pinned: true });
  }
  if (byProject && chats.some((chat) => chat.project)) {
    rows.push({ key: "projects", label: t("项目", "Projects") });
    for (const group of groups.filter(({ key }) => key !== UNASSIGNED)) {
      const expanded = !collapsed.has(group.key);
      rows.push({ key: group.key, group, expanded });
      if (!expanded) continue;
      const sorted = [...group.chats].sort((a, b) => Number(Boolean(b.starred)) - Number(Boolean(a.starred)));
      for (const chat of sorted) rows.push({ key: "chat:" + chat.id, chat, nested: true });
    }
  }
  rows.push(...historyByDay(loose.filter((chat) => !chat.starred)));

  const controls = (
    <>
      {header}
      <View style={styles.historyFilters}>
        <Pressable ref={searchRef} accessibilityRole="button" accessibilityLabel={t("搜索会话", "Search chats")} onPress={search}
          style={({ pressed }) => [styles.searchBar, { borderColor: palette.line, backgroundColor: pressed ? palette.selection : palette.inset }]}>
          <Glyph name="search" color={palette.faint} />
          <Text numberOfLines={1} style={[styles.copy, styles.rowName, { color: palette.faint }]}>{t("搜索会话", "Search chats")}</Text>
        </Pressable>
        {app.supportsHistory ? (
          <View style={styles.scopeBar}>
            <Pressable accessibilityRole="button" accessibilityLabel={t("项目范围：", "Project scope: ") + activeLabel} aria-expanded={showProjects} onPress={() => setShowProjects(true)} style={({ pressed }) => [styles.scopePicker, { backgroundColor: pressed ? palette.selection : "transparent" }]}>
              <Glyph name={selected ? "folder" : "chats"} color={palette.muted} />
              <Text numberOfLines={1} style={[styles.scopeName, { color: palette.ink }]}>{activeLabel}</Text>
              <Glyph name="down" color={palette.faint} />
            </Pressable>
            {!selected ? <Button label={grouped ? t("按时间查看", "Show by date") : t("按项目查看", "Group by project")} icon={grouped ? "sort" : "folder"} iconOnly palette={palette} compact onPress={() => setGrouped(!grouped)} /> : null}
          </View>
        ) : null}
      </View>
    </>
  );

  const renderRow: ListRenderItem<HistoryRow> = ({ item }) => {
    if ("label" in item) return <Text accessibilityRole="header" style={[styles.historySection, { color: palette.faint }]}>{item.label}</Text>;
    if ("group" in item) {
      const { group, expanded } = item;
      return (
        <Pressable accessibilityRole="button" accessibilityLabel={group.name} aria-expanded={expanded} onPress={() => {
          const next = new Set(collapsed);
          if (expanded) next.add(group.key);
          else next.delete(group.key);
          setCollapsed(next);
        }} style={({ pressed }) => [styles.historyRow, { backgroundColor: pressed ? palette.selection : "transparent" }]}>
          <Glyph name="folder" color={palette.accent} />
          <Text numberOfLines={1} style={[styles.historyTitle, styles.rowName, { color: palette.ink }]}>{group.name}</Text>
          <Text style={[styles.small, styles.count, { color: palette.faint }]}>{group.chats.length}</Text>
          <Glyph name={expanded ? "down" : "right"} color={palette.faint} />
        </Pressable>
      );
    }
    return <ConversationRow chat={item.chat} current={item.chat.id === app.selectedId} palette={palette} nested={item.nested} showPin={!item.pinned} disabled={app.busy || Boolean(app.pending)} open={open} />;
  };

  return (
    <>
      {short ? null : controls}
      <FlatList data={rows} keyExtractor={({ key }) => key} style={styles.safe} contentContainerStyle={styles.historyList} keyboardShouldPersistTaps="handled"
        ListHeaderComponent={short ? <View style={styles.shortHistoryHeader}>{controls}</View> : undefined}
        ListEmptyComponent={<View style={styles.historyEmpty}><Glyph name="chats" color={palette.faint} /><Body palette={palette}>{!app.historyLoaded ? (app.online ? t("正在读取历史会话…", "Loading conversation history…") : t("连接电脑后加载历史会话。", "Connect to the computer to load conversation history."))
          : t("这里还没有会话。", "No conversations here yet.")}</Body></View>}
        renderItem={renderRow} />
      <Modal visible={showProjects} transparent animationType="none" onRequestClose={() => setShowProjects(false)}>
        <View style={[styles.sheetBackdrop, { backgroundColor: palette.scrim }]}>
          <Pressable accessibilityRole="button" accessibilityLabel={t("关闭项目列表", "Close projects")} onPress={() => setShowProjects(false)} style={StyleSheet.absoluteFill} />
          <SafeAreaView accessibilityViewIsModal edges={["bottom"]} style={[styles.projectSheet, { backgroundColor: palette.sheet, borderColor: palette.line }]}>
            <View style={[styles.sheetHandle, { backgroundColor: palette.line }]} />
            <View style={styles.sheetHeading}>
              <Text accessibilityRole="header" style={[styles.heading, { color: palette.ink }]}>{t("选择项目", "Choose a project")}</Text>
              <Button label={t("关闭", "Close")} palette={palette} compact icon="close" iconOnly onPress={() => setShowProjects(false)} />
            </View>
            <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.sheetRows}>
              <View style={[styles.sheetGroup, { borderColor: palette.line, backgroundColor: palette.inset }]}>
                {[{ key: null, name: allLabel, count: app.conversations.length }, ...groups.map((group) => ({ key: group.key, name: group.name, count: group.chats.length }))].map(({ key, name, count }, index) => {
                  const checked = (selected?.key ?? null) === key;
                  return (
                    <Pressable key={key ?? "all"} accessibilityRole="radio" accessibilityLabel={name} aria-checked={checked} onPress={() => { setScope(key); setShowProjects(false); }}
                      style={({ pressed }) => [styles.sheetChoice, index > 0 && styles.sheetDivider, { borderColor: palette.line, backgroundColor: pressed ? palette.selection : "transparent" }]}>
                      <Glyph name={key === null || key === UNASSIGNED ? "chats" : "folder"} color={palette.muted} />
                      <Text numberOfLines={1} style={[styles.historyTitle, styles.rowName, { color: palette.ink }]}>{name}</Text>
                      <Text style={[styles.small, styles.count, { color: palette.faint }]}>{count}</Text>
                      {checked ? <Glyph name="check" color={palette.accent} /> : <View style={styles.glyph} />}
                    </Pressable>
                  );
                })}
              </View>
            </ScrollView>
          </SafeAreaView>
        </View>
      </Modal>
    </>
  );
}

function ConversationSearch({ app, palette, close, open }: {
  app: ReturnType<typeof useCompanion>; palette: Palette; close(): void; open(id: string): void;
}) {
  const field = useRef<ComponentRef<typeof TextInput>>(null);
  const [query, setQuery] = useState("");
  const needle = query.trim().toLocaleLowerCase();
  const matches = app.conversations.filter((chat) => !needle || chat.title.toLocaleLowerCase().includes(needle) ||
    chat.project?.name.toLocaleLowerCase().includes(needle));
  const rows = historyByDay(matches);

  return (
    <Modal transparent animationType="none" onRequestClose={close} onShow={() => field.current?.focus()} accessibilityLabel={t("搜索会话", "Search chats")}>
      <SafeAreaView accessibilityViewIsModal style={[styles.safe, { backgroundColor: palette.gradient[0] }]}>
        <LinearGradient colors={palette.gradient} style={StyleSheet.absoluteFill} pointerEvents="none" />
        <KeyboardAvoidingView style={styles.safe} behavior={Platform.OS === "ios" ? "padding" : undefined}>
          <View style={styles.chatHeader}>
            <Button label={t("返回会话列表", "Back to chat list")} icon="back" iconOnly palette={palette} onPress={close} />
            <View style={[styles.searchBar, styles.searchPageInput, { borderColor: palette.line, backgroundColor: palette.glass }]}>
              <Glyph name="search" color={palette.faint} />
              <TextInput ref={field} autoFocus accessibilityLabel={t("搜索会话标题或项目", "Search conversation titles or projects")}
                placeholder={t("搜索会话", "Search chats")} placeholderTextColor={palette.faint} value={query} onChangeText={setQuery}
                autoCorrect={false} returnKeyType="search" maxLength={200} style={[styles.searchInput, { color: palette.ink }]} />
              {query ? <Pressable accessibilityRole="button" accessibilityLabel={t("清除", "Clear")} onPress={() => { setQuery(""); field.current?.focus(); }} style={styles.searchClear}>
                <Glyph name="close" color={palette.faint} />
              </Pressable> : null}
            </View>
          </View>
          <FlatList data={rows} keyExtractor={({ key }) => key} style={[styles.frame, styles.searchResults]} contentContainerStyle={styles.historyList}
            keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
            ListEmptyComponent={<View style={styles.historyEmpty}><Glyph name="search" color={palette.faint} /><Body palette={palette}>{!app.historyLoaded
              ? t("正在读取历史会话…", "Loading conversation history…")
              : needle ? t("没有匹配的会话或项目。", "No matching conversations or projects.") : t("这里还没有会话。", "No conversations here yet.")}</Body></View>}
            renderItem={({ item }) => "label" in item ? <Text accessibilityRole="header" style={[styles.historySection, { color: palette.faint }]}>{item.label}</Text>
              : <ConversationRow chat={item.chat} current={item.chat.id === app.selectedId} palette={palette} showProject disabled={app.busy || Boolean(app.pending)} open={open} />} />
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

const HISTORY_WIDTH = 320;
const COMPACT_HEIGHT = 480;
const BOOT_ICON = 120;
const DRAWER_EASING = Easing.bezier(0.32, 0.72, 0, 1);
const isHorizontalDrag = (dx: number, dy: number) => Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy) * 1.25;
const clampProgress = (value: number) => Math.min(1, Math.max(0, value));

function SafeScreen() {
  const dark = useColorScheme() === "dark";
  const palette = colors[dark ? "dark" : "light"];
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const app = useCompanion();
  const [link, setLink] = useState("");
  const [scanning, setScanning] = useState(false);
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerMounted, setDrawerMounted] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [searchOpen, setSearchOpen] = useState(false);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [grouped, setGrouped] = useState(true);
  const [projectScope, setProjectScope] = useState<string | null>(null);
  const [collapsedProjects, setCollapsedProjects] = useState<ReadonlySet<string>>(() => new Set());
  const [forget, setForget] = useState(false);
  const [connectionMenu, setConnectionMenu] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [reduceMotion, setReduceMotion] = useState(false);
  const [booting, setBooting] = useState(true);
  const [bootOpacity] = useState(() => new Animated.Value(1));
  const [drawerProgress] = useState(() => new Animated.Value(0));
  const historyTrigger = useRef<ComponentRef<typeof View>>(null);
  const drawerDismiss = useRef<ComponentRef<typeof View>>(null);
  const drawerLayer = useRef<ComponentRef<typeof View>>(null);
  const searchTrigger = useRef<ComponentRef<typeof View>>(null);
  const messages = useRef<FlatList<CompanionTurn>>(null);
  const follow = useRef(true);
  const scanned = useRef(false);
  const conversation = app.conversation;
  const turns = conversation?.turns ?? [];
  const latest = turns.at(-1);
  const running = latest?.status === "running";
  const readOnly = conversation?.readOnly === true;
  const awaitingConversation = Boolean(app.selectedId && !conversation);
  const modeLocked = app.busy || Boolean(app.pending) || running;
  const notice = app.notice ? notices[app.notice] : undefined;
  const short = height < COMPACT_HEIGHT;
  const connected = Boolean(app.connection) && !app.revoked;
  const sidebarFits = !short && width - insets.left - insets.right >= HISTORY_WIDTH + 600;
  const sidebarVisible = connected && sidebarFits && sidebarOpen;
  const drawerVisible = connected && !sidebarFits && drawerMounted && !app.pending;
  const projectsVisible = projectsOpen && (sidebarVisible || drawerVisible);
  const drawerCovered = searchOpen || projectsVisible || connectionMenu;
  const drawerWidth = Math.min(HISTORY_WIDTH + insets.left, Math.max(0, width - 56));
  const connectionLabel = app.online ? t("电脑已连接", "Computer connected") : app.incompatible ? t("版本不兼容", "Incompatible versions") : t("正在重新连接", "Reconnecting");
  const chatTitle = conversation ? conversation.title || t("未命名会话", "Untitled conversation")
    : app.selectedId ? t("正在读取会话…", "Loading chat…") : t("新对话", "New chat");

  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((enabled) => { if (active) setReduceMotion(enabled); }).catch(() => undefined);
    const listener = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduceMotion);
    return () => { active = false; listener.remove(); };
  }, []);

  useEffect(() => {
    const frame = requestAnimationFrame(() => { void SplashScreen.hideAsync().catch(() => undefined); });
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    if (!app.ready || !booting) return;
    const fade = Animated.timing(bootOpacity, { toValue: 0, duration: reduceMotion ? 0 : 220, easing: Easing.out(Easing.quad), useNativeDriver: Platform.OS !== "web" });
    fade.start(({ finished }) => { if (finished) setBooting(false); });
    return () => fade.stop();
  }, [app.ready, booting, bootOpacity, reduceMotion]);

  const moveDrawer = useCallback((open: boolean) => {
    setDrawerOpen(open);
    if (open) setDrawerMounted(true);
    Animated.timing(drawerProgress, { toValue: open ? 1 : 0, duration: reduceMotion ? 0 : open ? 340 : 240, easing: DRAWER_EASING,
      useNativeDriver: Platform.OS !== "web" }).start(({ finished }) => {
      if (!open && finished) setDrawerMounted(false);
    });
  }, [drawerProgress, reduceMotion]);

  const closeDrawer = useCallback(() => moveDrawer(false), [moveDrawer]);
  function openDrawer() {
    Keyboard.dismiss();
    app.refreshHistory();
    moveDrawer(true);
  }

  function toggleHistory() {
    if (sidebarFits) {
      setSidebarOpen(!sidebarOpen);
      if (!sidebarOpen) app.refreshHistory();
    } else openDrawer();
  }

  useEffect(() => {
    if (!drawerMounted) return;
    if (sidebarFits || !connected || app.pending) closeDrawer();
  }, [app.pending, closeDrawer, connected, drawerMounted, sidebarFits]);

  useEffect(() => {
    if (!sidebarVisible && !drawerVisible) setProjectsOpen(false);
  }, [drawerVisible, sidebarVisible]);

  useEffect(() => {
    if (!drawerVisible || drawerCovered) return;
    if (Platform.OS === "web") {
      function onKey(event: KeyboardEvent) {
        if (event.key === "Escape") { event.preventDefault(); closeDrawer(); return; }
        if (event.key !== "Tab") return;
        const panel = drawerLayer.current as unknown as HTMLElement | null;
        const controls = panel?.querySelectorAll<HTMLElement>('[tabindex="0"]:not([aria-disabled="true"])');
        const first = controls?.item(0);
        const last = controls?.item(controls.length - 1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
      window.addEventListener("keydown", onKey);
      return () => window.removeEventListener("keydown", onKey);
    }
    const listener = BackHandler.addEventListener("hardwareBackPress", () => { closeDrawer(); return true; });
    return () => listener.remove();
  }, [closeDrawer, drawerCovered, drawerVisible]);

  useEffect(() => () => { drawerProgress.stopAnimation(); }, [drawerProgress]);

  useEffect(() => {
    if (Platform.OS !== "web" || !drawerVisible) return;
    const trigger = historyTrigger.current;
    drawerDismiss.current?.focus();
    return () => { requestAnimationFrame(() => trigger?.focus()); };
  }, [drawerVisible]);

  const openSwipe = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, { dx, dy, numberActiveTouches }) => numberActiveTouches === 1 && dx > 0 && isHorizontalDrag(dx, dy),
    onPanResponderGrant: () => {
      drawerProgress.stopAnimation();
      Keyboard.dismiss();
      setDrawerMounted(true);
    },
    onPanResponderMove: (_, { dx }) => drawerProgress.setValue(clampProgress(dx / drawerWidth)),
    onPanResponderRelease: (_, { dx, vx }) => moveDrawer(dx >= drawerWidth / 2 || (dx > 20 && vx > 0.45)),
    onPanResponderTerminate: () => moveDrawer(false),
  }), [drawerProgress, drawerWidth, moveDrawer]);

  const closeSwipe = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, { dx, dy, numberActiveTouches }) => drawerOpen && !drawerCovered && numberActiveTouches === 1 && dx < 0 && isHorizontalDrag(dx, dy),
    onPanResponderGrant: () => drawerProgress.stopAnimation(),
    onPanResponderMove: (_, { dx }) => drawerProgress.setValue(clampProgress(1 + dx / drawerWidth)),
    onPanResponderRelease: (_, { dx, vx }) => moveDrawer(dx > -drawerWidth / 2 && vx >= -0.45),
    onPanResponderTerminate: () => moveDrawer(true),
  }), [drawerCovered, drawerOpen, drawerProgress, drawerWidth, moveDrawer]);

  function newChat() {
    Keyboard.dismiss();
    if (drawerMounted) closeDrawer();
    app.select(null);
  }

  function resetHistoryView() {
    drawerProgress.stopAnimation();
    drawerProgress.setValue(0);
    setDrawerOpen(false);
    setDrawerMounted(false);
    setSidebarOpen(true);
    setSearchOpen(false);
    setProjectsOpen(false);
    setGrouped(true);
    setProjectScope(null);
    setCollapsedProjects(new Set());
    setConnectionMenu(false);
    setForget(false);
  }

  useEffect(() => {
    follow.current = true;
  }, [app.selectedId]);

  function openChat(id: string) {
    Keyboard.dismiss();
    setSearchOpen(false);
    if (drawerMounted) closeDrawer();
    if (id !== app.selectedId) app.select(id);
  }

  function openSearch() {
    app.refreshHistory();
    setSearchOpen(true);
  }

  function closeSearch() {
    Keyboard.dismiss();
    setSearchOpen(false);
    if (Platform.OS === "web") requestAnimationFrame(() => searchTrigger.current?.focus());
  }

  async function scan() {
    const permission = cameraPermission?.granted ? cameraPermission : await requestCameraPermission();
    if (permission.granted) { scanned.current = false; setScanning(true); }
  }

  const historyPanel = (
    <>
      <ConversationHistory app={app} palette={palette} scope={projectScope} setScope={setProjectScope} grouped={grouped} setGrouped={setGrouped}
        collapsed={collapsedProjects} setCollapsed={setCollapsedProjects} open={openChat} search={openSearch} searchRef={searchTrigger} short={short}
        showProjects={projectsVisible} setShowProjects={setProjectsOpen}
        header={<View style={styles.drawerHeader}>
          <Text accessibilityRole="header" numberOfLines={1} style={[styles.wordmark, { color: palette.ink }]}>{t("PI 浏览器", "PI Browser")}</Text>
          <Button label={t("新对话", "New chat")} icon="plus" palette={palette} primary compact disabled={app.busy || Boolean(app.pending)} onPress={newChat} />
        </View>} />
      <View style={styles.identityBar}>
        <Pressable accessibilityRole="button" accessibilityLabel={t("连接选项", "Connection options")} accessibilityHint={connectionLabel}
          aria-expanded={connectionMenu} onPress={() => setConnectionMenu(true)} style={({ pressed }) => [styles.hostButton, { backgroundColor: pressed ? palette.selection : "transparent" }]}>
          <View style={[styles.hostBadge, { backgroundColor: palette.selection }]}><Glyph name="computer" color={palette.accent} /></View>
          <View style={styles.rowName}>
            <Text numberOfLines={1} style={[styles.scopeName, { color: palette.ink }]}>{t("这台电脑", "This computer")}</Text>
            <View style={styles.titleStatus}>
              <View style={[styles.statusDot, { backgroundColor: app.online ? palette.success : palette.warning }]} />
              <Text numberOfLines={1} accessibilityLiveRegion="polite" style={[styles.small, styles.rowName, { color: palette.faint }]}>{connectionLabel}</Text>
            </View>
          </View>
          <Glyph name="down" color={palette.faint} />
        </Pressable>
        {!app.online ? <Button label={t("重连", "Reconnect")} icon="refresh" iconOnly palette={palette} onPress={app.reconnect} /> : null}
      </View>
    </>
  );

  const connectionSheet = (
      <Modal visible={connected && connectionMenu} transparent animationType="none" onRequestClose={() => { setConnectionMenu(false); setForget(false); }}>
        <View style={[styles.sheetBackdrop, { backgroundColor: palette.scrim }]}>
          <Pressable accessibilityRole="button" accessibilityLabel={t("关闭连接选项", "Close connection options")} style={StyleSheet.absoluteFill} onPress={() => { setConnectionMenu(false); setForget(false); }} />
          <SafeAreaView accessibilityViewIsModal edges={["bottom"]} style={[styles.projectSheet, { backgroundColor: palette.sheet, borderColor: palette.line }]}>
            <View style={[styles.sheetHandle, { backgroundColor: palette.line }]} />
            <View style={styles.sheetHeading}>
              <Text accessibilityRole="header" style={[styles.heading, { color: palette.ink }]}>{t("电脑连接", "Computer connection")}</Text>
              <Button label={t("关闭", "Close")} icon="close" iconOnly palette={palette} onPress={() => { setConnectionMenu(false); setForget(false); }} />
            </View>
            <View style={[styles.sheetRows, styles.stack]}>
              {forget ? <>
                <Body palette={palette}>{t("这台手机将清除连接记录。也可以在电脑上撤销它的授权。", "This phone will clear its connection. You can also revoke its access on the computer.")}</Body>
                <View style={styles.actions}><Button label={t("取消", "Cancel")} palette={palette} compact onPress={() => setForget(false)} /><Button label={t("移除连接", "Remove connection")} palette={palette} compact disabled={app.busy} onPress={() => { resetHistoryView(); void app.forget(); }} /></View>
              </> : <Button label={t("移除这台电脑", "Remove this computer")} palette={palette} compact disabled={app.busy || Boolean(app.pending)} onPress={() => setForget(true)} />}
            </View>
          </SafeAreaView>
        </View>
      </Modal>
  );

  return (
    <View style={[styles.safe, { backgroundColor: palette.gradient[0] }]}>
      <StatusBar barStyle={dark ? "light-content" : "dark-content"} />
      <LinearGradient colors={palette.gradient} style={StyleSheet.absoluteFill} pointerEvents="none" />
      <SafeAreaView style={styles.safe}>
        <KeyboardAvoidingView style={styles.safe} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <View style={[styles.frame, sidebarFits && styles.wideFrame]}>
          {!app.ready ? (
            null
          ) : !connected ? (
            <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.setup}>
              <View style={[styles.brand, { backgroundColor: palette.glass, borderColor: palette.line }]}><Glyph name="computer" color={palette.accent} /></View>
              <Text accessibilityRole="header" style={[styles.title, { color: palette.ink }]}>{t("连接电脑", "Connect your computer")}</Text>
              <Body palette={palette}>{t("在电脑的 PI 浏览器打开「设置 → AI 与 Agent → 手机连接」，生成配对码。", "In PI Browser on your computer, open Settings → AI and agent → Mobile connection to generate a code.")}</Body>
              {app.revoked ? <Button label={t("清除旧配对", "Clear previous pairing")} palette={palette} disabled={app.busy} onPress={() => { resetHistoryView(); void app.forget(); }} /> : app.pairing ? (
                <View style={styles.stack}>
                  <Body palette={palette}>{app.comparison ? t("核对下方编号，并在电脑确认配对。", "Check the number below and confirm pairing on the computer.") : t("正在连接电脑…", "Connecting to the computer…")}</Body>
                  {app.comparison ? <Text selectable accessibilityLiveRegion="polite" style={[styles.comparison, { color: palette.ink }]}>{app.comparison}</Text> : <LoadingIcon size={36} />}
                  <Button label={t("取消", "Cancel")} palette={palette} onPress={app.cancelPairing} />
                </View>
              ) : (
                <View style={styles.stack}>
                  {Platform.OS !== "web" ? (
                    <>
                      {scanning ? (
                        <View style={styles.camera}>
                          <CameraView style={StyleSheet.absoluteFill} barcodeScannerSettings={{ barcodeTypes: ["qr"] }} onBarcodeScanned={({ data }) => {
                            if (scanned.current) return;
                            scanned.current = true;
                            setScanning(false);
                            void app.beginPairing(data);
                          }} />
                          <View style={styles.cameraAction}><Button label={t("关闭相机", "Close camera")} palette={palette} onPress={() => setScanning(false)} /></View>
                        </View>
                      ) : <Button label={t("扫描二维码", "Scan QR code")} icon="scan" palette={palette} primary onPress={() => void scan().catch(() => undefined)} />}
                      {cameraPermission && !cameraPermission.granted && !cameraPermission.canAskAgain ? <Body palette={palette}>{t("可在系统设置打开相机权限，或使用配对链接。", "Allow camera access in system settings or use the pairing link.")}</Body> : null}
                    </>
                  ) : null}
                  {Platform.OS === "web" && !localPreview ? <Body palette={palette}>{t("请使用 iOS 或 Android App 配对。", "Use the iOS or Android app to pair.")}</Body> : (
                    <>
                      <TextInput accessibilityLabel={t("配对链接", "Pairing link")} placeholder={t("粘贴配对链接", "Paste pairing link")} placeholderTextColor={palette.muted} value={link} onChangeText={setLink} autoCapitalize="none" autoCorrect={false} maxLength={600} style={[styles.input, { color: palette.ink, borderColor: palette.line, backgroundColor: palette.glass }]} />
                      <Button label={t("连接", "Connect")} palette={palette} primary={Platform.OS === "web"} disabled={!link.trim()} onPress={() => void app.beginPairing(link)} />
                    </>
                  )}
                </View>
              )}
              {notice ? <Body palette={palette} danger>{notice}</Body> : null}
            </ScrollView>
          ) : (
            <View style={styles.workspace} aria-hidden={drawerVisible || drawerCovered || undefined} accessibilityElementsHidden={drawerVisible || drawerCovered}
              importantForAccessibility={drawerVisible || drawerCovered ? "no-hide-descendants" : "auto"}
              {...(Platform.OS === "web" && (drawerVisible || drawerCovered) ? { inert: true } : {})}>
              {sidebarVisible ? <View testID="conversation-sidebar" style={[styles.historySidebar, { backgroundColor: palette.sheet, borderColor: palette.line }]}>{historyPanel}</View> : null}
              <View style={styles.chatColumn} {...(!sidebarFits && !drawerOpen && !drawerCovered && !app.pending ? openSwipe.panHandlers : {})}>
                  <View style={styles.chatHeader}>
                    <Button label={t("会话", "Chats")} icon="menu" iconOnly palette={palette} focusRef={historyTrigger}
                      expanded={sidebarVisible || drawerOpen} disabled={Boolean(app.pending)} onPress={toggleHistory} />
                    <View style={[styles.titlePill, { backgroundColor: palette.glass, borderColor: palette.line }]}>
                      <Text accessibilityRole="header" numberOfLines={1} style={[styles.chatHeaderTitle, { color: palette.ink }]}>{chatTitle}</Text>
                      <View style={styles.titleStatus}>
                        <View style={[styles.statusDot, { backgroundColor: app.online ? palette.success : palette.warning }]} />
                        <Text numberOfLines={1} accessibilityLiveRegion="polite" style={[styles.small, styles.rowName, { color: palette.faint }]}>{[connectionLabel, conversation?.project?.name].filter(Boolean).join(" · ")}</Text>
                      </View>
                    </View>
                    {!app.online ? <Button label={t("重连", "Reconnect")} icon="refresh" iconOnly palette={palette} onPress={app.reconnect} /> : null}
                    {app.selectedId && !app.pending ? <Button label={t("新对话", "New chat")} icon="plus" iconOnly palette={palette} disabled={app.busy} onPress={newChat} /> : null}
                  </View>
                  <FlatList ref={messages} data={turns} keyExtractor={({ id }) => id} style={styles.safe} contentContainerStyle={[styles.list, !turns.length && styles.emptyTranscript]} keyboardShouldPersistTaps="handled"
                    maintainVisibleContentPosition={Platform.OS === "web" ? undefined : { minIndexForVisible: 1 }}
                    ListHeaderComponent={conversation?.olderThan !== undefined ? (
                      <Button label={app.olderLoading ? t("正在加载…", "Loading…") : t("加载更早消息", "Load older messages")} compact palette={palette} disabled={app.olderLoading || !app.online} onPress={() => {
                        follow.current = false;
                        void app.loadOlder();
                      }} />
                    ) : undefined}
                    onScroll={({ nativeEvent: { contentOffset, contentSize, layoutMeasurement } }) => { follow.current = contentSize.height - contentOffset.y - layoutMeasurement.height < 56; }}
                    scrollEventThrottle={48} onContentSizeChange={() => { if (follow.current) messages.current?.scrollToEnd({ animated: false }); }}
                    ListEmptyComponent={<View style={styles.chatEmpty}>
                      {!conversation && !app.selectedId ? <Text accessibilityRole="header" style={[styles.emptyTitle, { color: palette.ink }]}>{t("今天想做什么？", "What would you like to do?")}</Text> : null}
                      <Body palette={palette}>{conversation ? t("这条会话没有可显示的消息。", "This conversation has no messages to display.") : app.selectedId ? t("正在读取会话…", "Loading chat…") : t("消息会交给电脑上配置的模型。", "Messages use the model configured on the computer.")}</Body>
                    </View>}
                    renderItem={({ item }) => (
                      <View style={styles.turn}>
                        <Text selectable style={[styles.user, { backgroundColor: palette.bubble, color: palette.ink }]}>{item.prompt}</Text>
                        {item.mode === "local" ? <Text style={[styles.small, styles.turnMode, { color: palette.faint }]}>{t("本机模式", "Local mode")}</Text> : null}
                        {item.reply ? <Text selectable style={[styles.reply, { color: palette.ink }]}>{item.reply}</Text> : null}
                        {item.progress?.completed ? <Text style={[styles.small, { color: palette.muted }]}>{t("已执行 " + item.progress.completed + " 次工具调用", item.progress.completed + " completed tool calls")}</Text> : null}
                        {item.progress?.attention && item.status !== "cancelled" ? <View style={[styles.attention, { borderColor: palette.line, backgroundColor: palette.inset }]}><Text accessibilityLiveRegion="polite" style={[styles.small, { color: palette.muted }]}>{attentionText[item.progress.attention]}</Text></View> : null}
                        {statusText[item.status] && !(item.progress?.attention && ["needs-handoff", "needs-review"].includes(item.status)) ? (
                          <Text accessibilityLiveRegion="polite" style={[styles.small, { color: item.status === "failed" ? palette.danger : palette.muted }]}>{item.status === "running" && item.progress?.active ? activityText[item.progress.active] : statusText[item.status]}</Text>
                        ) : null}
                      </View>
                    )} />
                  {readOnly ? <View style={styles.footer}><View style={[styles.readOnlyBar, { borderColor: palette.line, backgroundColor: palette.glass }]}><Glyph name="lock" color={palette.faint} /><Text style={[styles.small, styles.readOnlyText, { color: palette.muted }]}>{t("这条会话仅可查看历史。可在手机上新建对话。", "Only the history is available for this chat. You can start a new chat on your phone.")}</Text></View></View> : awaitingConversation && !app.pending ? null : <View style={styles.footer}>
                    {app.pending ? (
                      <View style={[styles.pendingCard, { borderColor: palette.line, backgroundColor: palette.glass }]}>
                        <Body palette={palette}>{t("请先查询上一条消息的受理状态。", "Check whether the previous message was accepted.")}</Body>
                        <View style={styles.actions}>
                          <Button label={t("查原请求", "Check request")} compact palette={palette} disabled={app.busy} onPress={() => void app.checkPending()} />
                          {app.pending.body ? <Button label={t("重试原请求", "Retry same request")} compact palette={palette} disabled={app.busy} onPress={() => void app.checkPending(true)} /> : null}
                          {(app.notice === "unchecked" || app.notice === "uncertain" || app.notice === "expired" || app.notice === "local-disabled") && !discard ? <Button label={t("清除待查记录", "Clear pending request")} compact palette={palette} disabled={app.busy} onPress={() => setDiscard(true)} /> : null}
                        </View>
                        {discard ? <>
                          <Body palette={palette}>{t("核对电脑会话后再清除，避免重复发送。", "Check the conversation on the computer before clearing to avoid sending twice.")}</Body>
                          <View style={styles.actions}><Button label={t("取消", "Cancel")} palette={palette} compact onPress={() => setDiscard(false)} /><Button label={t("已核对，清除记录", "Checked, clear request")} palette={palette} compact disabled={app.busy} onPress={() => { setDiscard(false); void app.forgetPending(); }} /></View>
                        </> : null}
                      </View>
                    ) : null}
                    {!app.pending ? (
                      <View style={styles.stack}>
                        <View accessibilityRole="radiogroup" accessibilityLabel={t("任务模式", "Task mode")} style={styles.modeRow}>
                          <Button label={t("本机", "Local")} compact palette={palette} primary={app.mode === "local"} selected={app.mode === "local"} disabled={modeLocked || !app.localExecution} onPress={() => app.setMode("local")} />
                          <Button label={t("对话", "Chat")} compact palette={palette} primary={app.mode === "chat"} selected={app.mode === "chat"} disabled={modeLocked} onPress={() => app.setMode("chat")} />
                        </View>
                        {app.historyLoaded && !app.localExecution ? <Text style={[styles.small, styles.modeHint, { color: palette.faint }]}>{notices["local-disabled"]}</Text> : null}
                      </View>
                    ) : null}
                    <View style={[styles.composer, { backgroundColor: palette.glass, borderColor: palette.line }]}>
                      <TextInput multiline autoCorrect={false} editable={!app.busy && !app.pending} value={app.draft} onChangeText={app.setDraft} maxLength={MAX_PROMPT} accessibilityLabel={t("消息", "Message")} placeholder={t("发给电脑上的 Agent", "Message the agent on your computer")} placeholderTextColor={palette.faint} style={[styles.messageInput, { color: palette.ink }]} />
                      <Button label={running ? t("停止", "Stop") : app.mode === "local" ? t("在电脑执行", "Run on computer") : t("发送", "Send")} icon={running ? "stop" : "send"} iconOnly sendKey palette={palette} primary disabled={app.busy || !app.online || Boolean(app.pending) || (!running && (!app.draft.trim() || (app.mode === "local" && !app.localExecution)))} onPress={() => { follow.current = true; void (running ? app.stop() : app.send()); }} />
                    </View>
                  </View>}
                {notice ? <View style={styles.notice}><Body palette={palette} danger>{notice}</Body></View> : null}
              </View>
            </View>
          )}
        </View>
        </KeyboardAvoidingView>
      </SafeAreaView>
      {drawerVisible ? (
        <View ref={drawerLayer} style={styles.drawerLayer} accessibilityViewIsModal aria-modal role="dialog" accessibilityLabel={t("会话历史", "Conversation history")}
          aria-hidden={drawerCovered || undefined} importantForAccessibility={drawerCovered ? "no-hide-descendants" : "auto"}
          {...(Platform.OS === "web" && drawerCovered ? { inert: true } : {})} {...closeSwipe.panHandlers}>
          <Animated.View style={[StyleSheet.absoluteFill, { opacity: drawerProgress }]}>
            <Pressable ref={drawerDismiss} accessibilityRole="button" accessibilityLabel={t("关闭历史会话", "Close conversation history")}
              style={[StyleSheet.absoluteFill, { backgroundColor: palette.scrim }]} onPress={closeDrawer} />
          </Animated.View>
          <Animated.View testID="conversation-drawer" style={[styles.drawerPanel, { backgroundColor: palette.sheet, borderColor: palette.line, width: drawerWidth,
            transform: [{ translateX: drawerProgress.interpolate({ inputRange: [0, 1], outputRange: [-drawerWidth - 24, 0] }) }] }]}>
            <SafeAreaView edges={["top", "bottom", "left"]} style={styles.safe}>{historyPanel}</SafeAreaView>
          </Animated.View>
        </View>
      ) : null}
      {connected && searchOpen ? <ConversationSearch app={app} palette={palette} close={closeSearch} open={openChat} /> : null}
      {connectionSheet}
      {booting ? (
        <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.boot, { backgroundColor: palette.gradient[0], opacity: bootOpacity }]}>
          <LoadingIcon size={BOOT_ICON} />
        </Animated.View>
      ) : null}
    </View>
  );
}

export default function App() {
  return <SafeAreaProvider><SafeScreen /></SafeAreaProvider>;
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  boot: { alignItems: "center", justifyContent: "center" },
  frame: { flex: 1, width: "100%", maxWidth: 720, alignSelf: "center" },
  wideFrame: { maxWidth: "100%" },
  workspace: { flex: 1, flexDirection: "row" },
  chatColumn: { flex: 1, minWidth: 0, maxWidth: 720, marginHorizontal: "auto" },
  glyph: { width: 20, height: 20, flexShrink: 0 },
  setup: { flexGrow: 1, justifyContent: "center", gap: 16, width: "100%", maxWidth: 420, alignSelf: "center", paddingHorizontal: 24, paddingVertical: 24 },
  brand: { width: 50, height: 50, borderRadius: 25, borderWidth: StyleSheet.hairlineWidth, alignItems: "center", justifyContent: "center" },
  title: { fontSize: 28, lineHeight: 36, fontWeight: "300" },
  heading: { fontSize: 17, lineHeight: 23, fontWeight: "600" },
  copy: { fontSize: 14, lineHeight: 21 },
  small: { fontSize: 12, lineHeight: 18 },
  stack: { gap: 8 },
  button: { minHeight: 44, borderRadius: 24, borderWidth: StyleSheet.hairlineWidth, flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 5, paddingHorizontal: 16, paddingVertical: 7 },
  compact: { minHeight: 36, paddingHorizontal: 12, paddingVertical: 5 },
  iconButton: { width: 44, minHeight: 44, borderRadius: 22, flexShrink: 0, padding: 0, paddingHorizontal: 0, paddingVertical: 0 },
  sendButton: { width: 36, minHeight: 36, height: 36, borderRadius: 18 },
  buttonText: { fontSize: 14, lineHeight: 20, fontWeight: "500", textAlign: "center" },
  input: { borderWidth: 1, borderRadius: 14, paddingHorizontal: 16, paddingVertical: 10, minHeight: 46, fontSize: 15, lineHeight: 22 },
  comparison: { fontSize: 32, lineHeight: 44, letterSpacing: 4, fontWeight: "600", alignSelf: "center", fontVariant: ["tabular-nums"] },
  camera: { height: 238, borderRadius: 20, overflow: "hidden", justifyContent: "flex-end" },
  cameraAction: { padding: 8, alignSelf: "center" },
  historySidebar: { width: HISTORY_WIDTH, borderRightWidth: StyleSheet.hairlineWidth, borderTopRightRadius: 28, borderBottomRightRadius: 28, overflow: "hidden" },
  drawerLayer: { ...StyleSheet.absoluteFill, zIndex: 1 },
  drawerPanel: { position: "absolute", left: 0, top: 0, bottom: 0, borderRightWidth: StyleSheet.hairlineWidth, borderTopRightRadius: 28, borderBottomRightRadius: 28, overflow: "hidden" },
  drawerHeader: { paddingTop: 14, paddingBottom: 10, paddingLeft: 20, paddingRight: 10, flexDirection: "row", alignItems: "center", gap: 8 },
  wordmark: { flex: 1, minWidth: 0, fontSize: 19, lineHeight: 24, fontWeight: "600", letterSpacing: 0.5 },
  chatHeader: { paddingHorizontal: 12, paddingTop: 8, paddingBottom: 8, flexDirection: "row", alignItems: "center", gap: 8 },
  titlePill: { flex: 1, minWidth: 0, minHeight: 44, borderRadius: 28, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 16, paddingVertical: 4, justifyContent: "center" },
  chatHeaderTitle: { fontSize: 15, lineHeight: 20, fontWeight: "600" },
  titleStatus: { flexDirection: "row", alignItems: "center", minWidth: 0, gap: 5 },
  statusDot: { width: 6, height: 6, borderRadius: 3, flexShrink: 0 },
  actions: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
  list: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 16, gap: 24 },
  emptyTranscript: { flexGrow: 1, justifyContent: "center" },
  chatEmpty: { alignItems: "center", paddingHorizontal: 14, gap: 8 },
  emptyTitle: { textAlign: "center", fontSize: 28, lineHeight: 37, fontWeight: "300" },
  historyFilters: { paddingHorizontal: 10, gap: 6, paddingTop: 2, paddingBottom: 3 },
  searchBar: { minHeight: 40, paddingHorizontal: 12, borderRadius: 22, borderWidth: StyleSheet.hairlineWidth, flexDirection: "row", alignItems: "center", gap: 8 },
  searchPageInput: { flex: 1, minWidth: 0, minHeight: 44, paddingRight: 4 },
  searchResults: { minHeight: 0 },
  searchInput: { flex: 1, minWidth: 0, borderWidth: 0, minHeight: 38, paddingVertical: 6, paddingHorizontal: 0, fontSize: 14, lineHeight: 20 },
  searchClear: { width: 36, minHeight: 36, justifyContent: "center", alignItems: "center", borderRadius: 18 },
  scopeBar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  scopePicker: { flexDirection: "row", alignItems: "center", minWidth: 0, flexShrink: 1, minHeight: 36, borderRadius: 14, paddingHorizontal: 10, gap: 7 },
  scopeName: { flexShrink: 1, fontSize: 14, lineHeight: 20, fontWeight: "500" },
  historyList: { paddingHorizontal: 10, paddingTop: 4, paddingBottom: 16 },
  shortHistoryHeader: { marginHorizontal: -10, marginTop: -4 },
  historySection: { paddingLeft: 10, paddingTop: 16, paddingBottom: 6, fontSize: 12, lineHeight: 16, fontWeight: "500" },
  historyEmpty: { alignItems: "center", marginTop: 28, gap: 8 },
  rowName: { flex: 1, minWidth: 0 },
  count: { fontVariant: ["tabular-nums"] },
  historyRow: { flexDirection: "row", alignItems: "center", borderRadius: 14, paddingHorizontal: 10, paddingVertical: 4, minHeight: 44, gap: 10 },
  nestedHistoryRow: { paddingLeft: 40 },
  historyTitle: { fontSize: 15, lineHeight: 21, fontWeight: "500" },
  sessionTitle: { fontSize: 15, lineHeight: 21 },
  historyDot: { width: 7, height: 7, borderRadius: 4 },
  identityBar: { paddingHorizontal: 10, paddingTop: 9, paddingBottom: 13, flexDirection: "row", alignItems: "center", gap: 8 },
  hostButton: { flex: 1, minWidth: 0, flexDirection: "row", gap: 10, alignItems: "center", borderRadius: 14, paddingHorizontal: 10, paddingVertical: 4, minHeight: 44 },
  hostBadge: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
  sheetBackdrop: { flex: 1, justifyContent: "flex-end", alignItems: "center" },
  projectSheet: { width: "100%", maxWidth: 720, maxHeight: "80%", borderTopLeftRadius: 28, borderTopRightRadius: 28, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  sheetHandle: { width: 34, height: 4, borderRadius: 2, alignSelf: "center", marginTop: 8 },
  sheetHeading: { paddingHorizontal: 16, paddingTop: 5, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  sheetRows: { padding: 16, paddingTop: 8, gap: 8 },
  sheetGroup: { borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  sheetChoice: { flexDirection: "row", alignItems: "center", minHeight: 50, paddingHorizontal: 12, gap: 9 },
  sheetDivider: { borderTopWidth: StyleSheet.hairlineWidth },
  turn: { gap: 8 },
  turnMode: { alignSelf: "flex-end", marginRight: 4 },
  user: { alignSelf: "flex-end", maxWidth: "82%", borderRadius: 20, paddingHorizontal: 16, paddingVertical: 8, fontSize: 16, lineHeight: 26 },
  reply: { fontSize: 16, lineHeight: 26 },
  attention: { borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 12, paddingVertical: 8 },
  footer: { paddingHorizontal: 12, paddingTop: 4, paddingBottom: 6, gap: 5 },
  pendingCard: { borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, padding: 10, gap: 8 },
  readOnlyBar: { minHeight: 48, borderRadius: 28, borderWidth: StyleSheet.hairlineWidth, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7, paddingHorizontal: 14, paddingVertical: 8 },
  readOnlyText: { flexShrink: 1, textAlign: "center" },
  modeRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", paddingLeft: 4, gap: 6 },
  modeHint: { marginHorizontal: 6 },
  composer: { flexDirection: "row", alignItems: "flex-end", gap: 6, minHeight: 48, paddingLeft: 18, paddingRight: 6, paddingVertical: 5, borderRadius: 28, borderWidth: StyleSheet.hairlineWidth },
  messageInput: { flex: 1, minWidth: 0, minHeight: 36, maxHeight: 130, paddingHorizontal: 0, paddingVertical: 6, fontSize: 15, lineHeight: 23, borderWidth: 0, textAlignVertical: "center" },
  notice: { paddingHorizontal: 18, paddingBottom: 8 },
});
