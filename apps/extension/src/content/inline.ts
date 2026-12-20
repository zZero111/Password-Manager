import browser, { type Runtime } from "webextension-polyfill";
import { fillPage } from "../background/fill";
import { type FieldKind, classifyField } from "../shared/fields";
import type { FillResult, InlineOpenReply, Reply, ToContent } from "../shared/messages";

// Keyhold's suggestion box. Runs only when the person has turned suggestions
// on, in the top frame of http(s) pages, in the extension's isolated world.
//
// The box is an extension page in an iframe inside a closed shadow root: the
// page can't read what's in it or click it for the person. Credentials reach
// this script only after the person clicks a Login in the box, and are filled
// only if the box is genuinely visible and has been on screen for a moment
// (so a page can't hide it, or slide it under the pointer, to trick a click).

const MIN_VISIBLE_MS = 400;
const WIDTH = 300;
const ROW_HEIGHT = 46;
const HEADER_HEIGHT = 30;
const LOCKED_HEIGHT = 128;

interface Open {
  host: HTMLElement;
  field: HTMLInputElement;
  token: string;
  shownAt: number;
}
let open: Open | null = null;
/** Field the person closed the box on (Escape); don't reopen it until they click it again. */
let dismissedField: HTMLInputElement | null = null;
/** Filling moves focus between fields; don't reopen the box because of our own fill. */
let quietUntil = 0;

function formHasPassword(el: HTMLInputElement): boolean {
  const scope: ParentNode = el.form ?? document;
  return scope.querySelector("input[type=password]") !== null;
}

function kindOf(target: EventTarget | null): { el: HTMLInputElement; kind: FieldKind } | null {
  if (!(target instanceof HTMLInputElement) || target.disabled || target.readOnly) return null;
  const kind = classifyField({
    type: target.type,
    autocomplete: target.autocomplete ?? "",
    name: target.name,
    id: target.id,
    placeholder: target.placeholder,
    ariaLabel: target.getAttribute("aria-label") ?? "",
    formHasPassword: formHasPassword(target),
  });
  return kind ? { el: target, kind } : null;
}

function important(el: HTMLElement, styles: Record<string, string>) {
  for (const [k, v] of Object.entries(styles)) el.style.setProperty(k, v, "important");
}

function place(o: Open) {
  const r = o.field.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return close();
  const height = o.host.offsetHeight;
  const left = Math.max(4, Math.min(r.left, window.innerWidth - WIDTH - 4));
  // Below the field, or above it if there's no room below.
  const below = r.bottom + 4;
  const top = below + height > window.innerHeight && r.top - height - 4 > 0 ? r.top - height - 4 : below;
  important(o.host, { left: `${left}px`, top: `${top}px` });
}

function close() {
  if (!open) return;
  open.host.remove();
  open = null;
}

async function show(el: HTMLInputElement, kind: FieldKind) {
  if (open?.field === el) return;
  close();
  let res: Reply<InlineOpenReply> | undefined;
  try {
    res = (await browser.runtime.sendMessage({ type: "inlineOpen", field: kind })) as Reply<InlineOpenReply> | undefined;
  } catch {
    return; // extension reloaded or background unavailable
  }
  if (!res?.ok || !res.value.show) return;
  // The person may have moved on while we asked.
  if (document.activeElement !== el) return;
  close();
  const { token, locked, rows } = res.value;
  // Header and its border, the rows, the list padding and the box border.
  const height = locked ? LOCKED_HEIGHT : HEADER_HEIGHT + 1 + rows * ROW_HEIGHT + 6 + 2;

  const host = document.createElement("keyhold-suggestions");
  important(host, {
    all: "initial",
    position: "fixed",
    "z-index": "2147483647",
    display: "block",
    width: `${WIDTH}px`,
    height: `${height}px`,
    opacity: "1",
    visibility: "visible",
    "pointer-events": "auto",
    margin: "0",
    padding: "0",
    border: "0",
    transform: "none",
    filter: "none",
  });
  const shadow = host.attachShadow({ mode: "closed" });
  const frame = document.createElement("iframe");
  frame.src = browser.runtime.getURL(`menu/menu.html?token=${token}`);
  frame.setAttribute("title", "Keyhold suggestions");
  frame.setAttribute("allowtransparency", "true");
  important(frame, {
    width: "100%",
    height: "100%",
    border: "0",
    "border-radius": "8px",
    "box-shadow": "0 6px 24px rgba(0,0,0,.25)",
    background: "transparent",
    "color-scheme": "normal",
  });
  shadow.append(frame);
  document.documentElement.append(host);
  open = { host, field: el, token, shownAt: Date.now() };
  place(open);
}

/** Is the box really there for the person to see, on top, unaltered? */
function boxVisible(o: Open): boolean {
  if (!o.host.isConnected || Date.now() - o.shownAt < MIN_VISIBLE_MS) return false;
  if (document.visibilityState !== "visible") return false;
  const r = o.host.getBoundingClientRect();
  if (r.width < WIDTH - 2 || r.height < 40) return false;
  if (r.bottom <= 0 || r.right <= 0 || r.top >= window.innerHeight || r.left >= window.innerWidth) return false;
  for (let el: Element | null = o.host; el; el = el.parentElement) {
    const s = getComputedStyle(el);
    if (Number(s.opacity) < 1 || s.visibility !== "visible" || s.display === "none") return false;
    if (s.filter !== "none" || (s.clipPath && s.clipPath !== "none") || (s.mask && s.mask !== "none" && !s.mask.startsWith("none"))) {
      return false;
    }
  }
  // Nothing of the page's may sit on top of the box.
  const points: [number, number][] = [
    [r.left + r.width / 2, r.top + Math.min(20, r.height / 2)],
    [r.left + 12, r.top + r.height / 2],
    [r.right - 12, r.bottom - 12],
    [r.left + r.width / 2, r.top + r.height / 2],
  ];
  return points.every(([x, y]) => document.elementFromPoint(x, y) === o.host);
}

browser.runtime.onMessage.addListener((message: unknown, sender: Runtime.MessageSender) => {
  // Only Keyhold's background sends these (a message from a tab would carry sender.tab).
  if (sender.id !== browser.runtime.id || sender.tab) return undefined;
  const msg = message as ToContent;
  if (msg.type === "inlineClose") {
    close();
    return Promise.resolve(null);
  }
  if (msg.type !== "inlineDoFill") return undefined;
  const o = open;
  if (!o || o.token !== msg.token || location.origin !== msg.origin || !boxVisible(o)) {
    close();
    return Promise.resolve(null);
  }
  quietUntil = Date.now() + 1500;
  const result: FillResult | null = fillPage(msg.origin, msg.username, msg.password);
  close();
  return Promise.resolve(result);
});

// ── When to open and close ──────────────────────────────────────────────

function onFieldActivated(ev: Event, viaClick: boolean) {
  if (!ev.isTrusted) return; // only the person's own focus or click
  if (!viaClick && Date.now() < quietUntil) return;
  const hit = kindOf(ev.target);
  if (!hit) return;
  if (!viaClick && dismissedField === hit.el) return;
  dismissedField = null;
  void show(hit.el, hit.kind);
}

document.addEventListener("focusin", (ev) => onFieldActivated(ev, false), true);
document.addEventListener("click", (ev) => onFieldActivated(ev, true), true);

document.addEventListener(
  "focusout",
  (ev) => {
    if (!open || ev.target !== open.field) return;
    // Moving into the box (its iframe) keeps it open; anything else closes it.
    setTimeout(() => {
      if (open && document.activeElement !== open.host && document.activeElement !== open.field) close();
    }, 150);
  },
  true,
);

document.addEventListener(
  "keydown",
  (ev) => {
    if (open && ev.key === "Escape" && ev.target === open.field) {
      dismissedField = open.field;
      close();
    }
  },
  true,
);

document.addEventListener(
  "input",
  (ev) => {
    // Typing your own value: get out of the way.
    if (open && ev.isTrusted && ev.target === open.field) {
      dismissedField = open.field;
      close();
    }
  },
  true,
);

document.addEventListener(
  "mousedown",
  (ev) => {
    if (open && ev.target !== open.host && ev.target !== open.field) close();
  },
  true,
);

window.addEventListener("scroll", () => open && place(open), { capture: true, passive: true });
window.addEventListener("resize", () => open && place(open), { passive: true });
