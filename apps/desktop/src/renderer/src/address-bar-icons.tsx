// The address bar's own glyphs, drawn as paths so they stay crisp at any DPI: the toolbar icons,
// Chrome's navigation chevrons and the site-info sliders Chrome shows in place of the old padlock.

export type IconName = "reload" | "warning" | "history" | "search" | "close" | "star" | "minus" | "plus" | "globe" | "tab";

export function Icon({ name, filled = false }: { name: IconName; filled?: boolean }) {
  const paths: Record<IconName, React.ReactNode> = {
    reload: <><path d="M13 6a5.2 5.2 0 1 0 .1 4M13 2.5V6H9.5" /></>,
    warning: <><path d="m8 2 6 11H2Z" /><path d="M8 6v3m0 2v.1" /></>,
    history: <><circle cx="8" cy="8" r="5.5" /><path d="M8 4.5V8l2.5 1.5" /></>,
    search: <><circle cx="7" cy="7" r="4.5" /><path d="m10.5 10.5 3 3" /></>,
    close: <path d="m4 4 8 8M12 4l-8 8" />,
    star: <path d="m8 1.8 1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6Z" fill={filled ? "currentColor" : "none"} />,
    minus: <path d="M3 8h10" />,
    plus: <path d="M3 8h10M8 3v10" />,
    globe: <><circle cx="8" cy="8" r="5.5" /><path d="M2.5 8h11M8 2.5c1.6 1.6 2.4 3.4 2.4 5.5S9.6 11.9 8 13.5C6.4 11.9 5.6 10.1 5.6 8S6.4 4.1 8 2.5Z" /></>,
    tab: <><rect x="2.5" y="3.5" width="11" height="9" rx="1.5" /><path d="M2.5 6.5h11M5 3.5v3" /></>,
  };
  return <svg width={name === "close" ? undefined : 16} height={name === "close" ? undefined : 16} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{paths[name]}</svg>;
}

/** Chrome's toolbar chevrons. */
export function Chevron({ dir }: { dir: "back" | "forward" }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden>
      <path
        d={dir === "back" ? "M10 3 L5 8 L10 13" : "M6 3 L11 8 L6 13"}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** The site-info glyph Chrome shows in place of the old padlock (two sliders with knobs). */
export function TuneIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden>
      <path d="M2.5 5.5h11M2.5 10.5h11" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <circle cx="10" cy="5.5" r="1.7" fill="currentColor" />
      <circle cx="6" cy="10.5" r="1.7" fill="currentColor" />
    </svg>
  );
}
