import browser from "webextension-polyfill";
import {
  AUTO_LOCK_CHOICES,
  type ItemSummary,
  type Reply,
  type Request,
  type Responses,
  type SecretField,
  type Status,
} from "../shared/messages";

// The popup holds no vault state: it asks the background for everything and
// shows it. Item text is only ever put into the page with textContent.

const app = document.getElementById("app")!;
/** How long a shown password stays on screen. */
const REVEAL_SECONDS = 30;

async function send<R extends Request>(req: R): Promise<Responses[R["type"]]> {
  const reply = (await browser.runtime.sendMessage(req)) as Reply<Responses[R["type"]]> | undefined;
  if (!reply) throw new Error("Keyhold's background didn't answer. Try again.");
  if (!reply.ok) throw new Error(reply.error);
  return reply.value;
}

type Child = Node | string | null | undefined | false;
function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<Record<string, unknown>> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v as EventListener);
    else if (k === "class") el.className = String(v);
    else if (k in el) (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, String(v));
  }
  for (const c of children) if (c) el.append(c);
  return el;
}

function header(): HTMLElement {
  return h("h1", {}, h("img", { src: "../icons/32.png", alt: "" }), "Keyhold");
}

function render(...nodes: Child[]) {
  app.replaceChildren(...nodes.filter((n): n is Node | string => !!n));
}

function noticeBox(status: Status): Child {
  return status.notice ? h("div", { class: "notice" }, status.notice) : null;
}

/** Disable a form's controls while `work` runs; show its error in `errorEl`. */
async function busy(form: HTMLFormElement, errorEl: HTMLElement, label: string, work: () => Promise<void>) {
  const button = form.querySelector<HTMLButtonElement>("button[type=submit]")!;
  const original = button.textContent;
  for (const el of form.elements) (el as HTMLInputElement).disabled = true;
  button.textContent = label;
  errorEl.textContent = "";
  try {
    await work();
  } catch (e) {
    errorEl.textContent = e instanceof Error ? e.message : String(e);
    for (const el of form.elements) (el as HTMLInputElement).disabled = false;
    button.textContent = original;
  }
}

// ── The page the popup was opened on ───────────────────────────────────

/** The tab to fill. `?tabId=` exists only so automated tests can open the popup in a tab. */
async function targetTab(): Promise<number | undefined> {
  const param = new URLSearchParams(location.search).get("tabId");
  if (param && /^\d+$/.test(param)) return Number(param);
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  return tab?.id;
}
const tabIdPromise = targetTab();

// ── Screens ────────────────────────────────────────────────────────────

function showSignIn(status: Status) {
  const server = h("input", {
    name: "server",
    type: "url",
    required: true,
    placeholder: "https://vault.example.com",
    autocomplete: "url",
    value: status.serverUrl ?? "",
  });
  const email = h("input", { name: "email", type: "email", required: true, autocomplete: "username", value: status.email ?? "" });
  const password = h("input", { name: "password", type: "password", required: true, autocomplete: "current-password" });
  const error = h("div", { class: "error", role: "alert" });
  const form = h(
    "form",
    {
      onsubmit: (ev: Event) => {
        ev.preventDefault();
        let origin: string;
        try {
          const u = new URL(server.value.trim());
          if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error();
          origin = `${u.protocol}//${u.hostname}/*`;
        } catch {
          error.textContent = "Enter the server address, starting with https://";
          return;
        }
        // Ask for access to this one server. This must happen right away in the
        // click (Firefox only allows it during the click itself).
        const granted = browser.permissions.request({ origins: [origin] });
        void busy(form, error, "Signing in…", async () => {
          if (!(await granted)) throw new Error("Keyhold needs permission to contact your server to sign in.");
          const next = await send({ type: "signIn", serverUrl: server.value, email: email.value, password: password.value });
          password.value = "";
          await show(next);
        });
      },
    },
    h("label", {}, "Server address", server),
    h("label", {}, "Email", email),
    h("label", {}, "Master password", password),
    h("button", { type: "submit", class: "primary" }, "Sign in"),
    error,
    h("p", { class: "muted" }, "Signing in takes a few seconds while your master password is checked on this computer."),
  );
  render(header(), noticeBox(status), form);
  (status.serverUrl ? email.value ? password : email : server).focus();
}

function showLocked(status: Status) {
  const password = h("input", { name: "password", type: "password", required: true, autocomplete: "current-password" });
  const error = h("div", { class: "error", role: "alert" });
  const form = h(
    "form",
    {
      onsubmit: (ev: Event) => {
        ev.preventDefault();
        void busy(form, error, "Unlocking…", async () => {
          const next = await send({ type: "unlock", password: password.value });
          password.value = "";
          await show(next);
        });
      },
    },
    h("p", { class: "muted" }, `Locked · ${status.email ?? ""}`),
    h("label", {}, "Master password", password),
    h("button", { type: "submit", class: "primary" }, "Unlock"),
    error,
  );
  render(header(), noticeBox(status), form, h("footer", {}, h("span", { class: "muted" }, hostOf(status.serverUrl)), signOutControl()));
  password.focus();
}

function hostOf(url: string | undefined): string {
  try {
    return url ? new URL(url).host : "";
  } catch {
    return "";
  }
}

/** Every website, for suggesting and saving logins (asked for only when that's turned on). */
const ALL_SITES = ["https://*/*", "http://*/*"];

/** "Suggest and save logins on websites" switch: off by default because it needs access to every site. */
function inlineSwitch(status: Status, say: (text: string, isError?: boolean) => void): HTMLElement {
  const box = h("input", { type: "checkbox", checked: !!status.inlineMenu });
  box.addEventListener("change", () => {
    const enabled = box.checked;
    // Ask right away, inside the click (Firefox allows it only then).
    const granted = enabled ? browser.permissions.request({ origins: ALL_SITES }) : Promise.resolve(true);
    void (async () => {
      try {
        if (!(await granted)) throw new Error("This needs access to websites. Nothing was changed.");
        const next = await send({ type: "setInlineMenu", enabled });
        box.checked = !!next.inlineMenu;
        say(next.inlineMenu ? "Turned on. Reload pages that are already open." : "Turned off");
      } catch (e) {
        box.checked = false;
        say(e instanceof Error ? e.message : String(e), true);
      }
    })();
  });
  return h(
    "label",
    { class: "switch" },
    box,
    h("span", {}, "Suggest and save logins on websites"),
  );
}

/** Sign out, with an inline confirmation (dialogs close the popup in some browsers). */
function signOutControl(): HTMLElement {
  const wrap = h("span");
  const ask = h("button", {
    class: "link",
    type: "button",
    onclick: async () => {
      const status = await send({ type: "status" }).catch(() => null);
      wrap.replaceChildren(
        status?.pending
          ? h("span", { class: "error" }, "Logins saved here haven't reached your server yet and will be lost. ")
          : h("span", { class: "muted" }, "Erase this browser's copy? "),
        h(
          "button",
          {
            type: "button",
            onclick: async () => show(await send({ type: "signOut" })),
          },
          "Sign out",
        ),
        " ",
        h("button", { type: "button", class: "link", onclick: () => wrap.replaceChildren(ask) }, "Cancel"),
      );
    },
  }, "Sign out");
  wrap.append(ask);
  return wrap;
}

async function showVault(status: Status) {
  const tabId = await tabIdPromise;
  const search = h("input", { type: "search", placeholder: "Search logins", autocomplete: "off", "aria-label": "Search logins" });
  const list = h("ul");
  const heading = h("h2");
  const toast = h("div", { class: "toast", role: "status" });
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  const say = (text: string, isError = false) => {
    toast.textContent = text;
    toast.className = isError ? "error" : "toast";
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toast.textContent = ""), 4000);
  };

  const copy = async (item: ItemSummary, field: SecretField, label: string) => {
    try {
      const { value } = await send({ type: "secret", id: item.id, field });
      await navigator.clipboard.writeText(value);
      say(`${label} copied`);
    } catch (e) {
      await recover(e, say);
    }
  };

  const fill = async (item: ItemSummary) => {
    if (tabId === undefined) return;
    try {
      const r = await send({ type: "fill", id: item.id, tabId });
      say(r.filledPassword ? "Filled" : "Filled username");
      window.close();
    } catch (e) {
      await recover(e, say);
    }
  };

  /**
   * A "Show …" button that reveals a value under the row and hides it on a
   * second click. Passwords hide themselves again after REVEAL_SECONDS.
   */
  const revealer = (item: ItemSummary, field: "username" | "password", label: string, details: HTMLElement) => {
    const line = h("div", { class: "reveal" });
    let hideTimer: ReturnType<typeof setTimeout> | undefined;
    const button = h("button", { type: "button", "aria-expanded": "false" }, `Show ${label}`);
    const hide = () => {
      clearTimeout(hideTimer);
      line.remove();
      line.textContent = "";
      button.textContent = `Show ${label}`;
      button.setAttribute("aria-expanded", "false");
    };
    button.addEventListener("click", async () => {
      if (line.isConnected) return hide();
      try {
        const value = field === "username" ? item.username : (await send({ type: "secret", id: item.id, field })).value;
        line.replaceChildren(h("span", { class: "label" }, `${label[0]!.toUpperCase()}${label.slice(1)}: `), h("code", {}, value));
        details.append(line);
        button.textContent = `Hide ${label}`;
        button.setAttribute("aria-expanded", "true");
        if (field === "password") hideTimer = setTimeout(hide, REVEAL_SECONDS * 1000);
      } catch (e) {
        await recover(e, say);
      }
    });
    return button;
  };

  const row = (item: ItemSummary) => {
    const details = h("div", { class: "details" });
    return h(
      "li",
      { class: item.matchesPage ? "match" : "" },
      h("div", { class: "name" }, item.name || "(no name)"),
      h("div", { class: "sub" }, item.username || item.uri || ""),
      h(
        "div",
        { class: "actions" },
        item.matchesPage && h("button", { type: "button", class: "primary", onclick: () => fill(item) }, "Fill"),
        item.username && h("button", { type: "button", onclick: () => copy(item, "username", "Username") }, "Copy username"),
        item.hasPassword && h("button", { type: "button", onclick: () => copy(item, "password", "Password") }, "Copy password"),
        item.hasTotp && h("button", { type: "button", onclick: () => copy(item, "totp", "Code") }, "Copy code"),
        item.username && revealer(item, "username", "username", details),
        item.hasPassword && revealer(item, "password", "password", details),
      ),
      details,
    );
  };

  let seq = 0;
  const refresh = async () => {
    const mine = ++seq;
    try {
      const { items, pageSite } = await send({ type: "list", query: search.value, tabId });
      if (mine !== seq) return;
      const matches = items.filter((i) => i.matchesPage).length;
      heading.textContent = search.value
        ? `${items.length} result${items.length === 1 ? "" : "s"}`
        : pageSite
          ? matches
            ? `${matches} for ${pageSite} · ${items.length} in total`
            : `None saved for ${pageSite} · ${items.length} in total`
          : `${items.length} logins`;
      list.replaceChildren(...items.slice(0, 100).map(row));
    } catch (e) {
      await recover(e, say);
    }
  };
  search.addEventListener("input", () => void refresh());

  const autoLock = h(
    "select",
    {
      "aria-label": "Auto-lock",
      onchange: async () => {
        await send({ type: "setAutoLock", minutes: Number(autoLock.value) });
        say("Auto-lock updated");
      },
    },
    ...AUTO_LOCK_CHOICES.map((m) =>
      h(
        "option",
        { value: String(m), selected: m === status.autoLockMinutes },
        m === 0 ? "Lock only when the browser closes" : `Lock after ${m} min`,
      ),
    ),
  );

  render(
    h("div", { class: "row" }, header(), h("button", { type: "button", onclick: async () => show(await send({ type: "lock" })) }, "Lock")),
    noticeBox(status),
    status.disconnected &&
      h("div", { class: "notice" }, "This browser can't sync: the server no longer accepts it. Sign out and sign in again."),
    search,
    heading,
    list,
    toast,
    inlineSwitch(status, say),
    h("footer", {}, autoLock, signOutControl()),
  );
  search.focus();
  await refresh();
}

/** After an error: if the vault locked meanwhile (auto-lock, suspended background), go back to Unlock. */
async function recover(e: unknown, say: (text: string, isError?: boolean) => void) {
  const status = await send({ type: "status" }).catch(() => null);
  if (status && status.phase !== "unlocked") return show(status);
  say(e instanceof Error ? e.message : String(e), true);
}

async function show(status: Status) {
  if (status.phase === "signedOut") showSignIn(status);
  else if (status.phase === "locked") showLocked(status);
  else await showVault(status);
}

/**
 * The background didn't answer at all. That happens after an update when the
 * browser is still running the old background (it keeps itself awake while
 * unlocked). Restarting Keyhold loads the new one; the vault locks.
 */
function showNoAnswer(message: string) {
  const restart = h("button", { type: "button" }, "Restart Keyhold");
  restart.addEventListener("click", () => browser.runtime.reload());
  render(
    header(),
    h("p", { class: "error" }, message),
    h("p", { class: "muted" }, "If Keyhold was just updated, restart it. You'll need your master password again."),
    restart,
  );
}

send({ type: "status" })
  .then(show)
  .catch((e: unknown) => showNoAnswer(e instanceof Error ? e.message : String(e)));
