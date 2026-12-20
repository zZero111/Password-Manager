import browser, { type Runtime } from "webextension-polyfill";
import {
  AUTO_LOCK_CHOICES,
  AUTO_LOCK_NEVER,
  type ContentRequest,
  type ContentResponses,
  INLINE_MAX_ROWS,
  type InlineOpenReply,
  type MenuRequest,
  type MenuResponses,
  type Reply,
  type Request,
  type Responses,
  type Status,
  type ToContent,
} from "../shared/messages";
import { SaveCaptures } from "./captures";
import { Controller, describeError } from "./controller";
import { fillPage } from "./fill";
import { InlineSessions } from "./inline";
import { pageSite, siteLabel } from "./match";
import { idbStorage } from "./storage";

// The background: a service worker in Chromium, an event page in Firefox. It
// holds the unlocked vault in memory. When the browser suspends it, everything
// here is discarded and the vault is Locked; the popup then asks for the
// Master password again.

function browserName(): string {
  const ua = navigator.userAgent;
  if (/Firefox\//.test(ua)) return "Firefox";
  if ("brave" in navigator) return "Brave";
  if (/Edg\//.test(ua)) return "Edge";
  return "Chromium";
}

const inline = new InlineSessions();
const captures = new SaveCaptures();

/**
 * While unlocked, keep the background alive so the auto-lock timer (not the
 * browser's ~30 s idle shutdown) decides when to Lock. Calling an extension API
 * resets the browser's idle timer. If the browser stops the background anyway,
 * the vault is simply Locked.
 */
let keepAlive: ReturnType<typeof setInterval> | undefined;
function onUnlockedChange(unlocked: boolean) {
  clearInterval(keepAlive);
  keepAlive = undefined;
  if (unlocked) keepAlive = setInterval(() => void browser.runtime.getPlatformInfo(), 20_000);
  else {
    inline.clear();
    captures.clear();
  }
}

const controller = new Controller({
  storage: idbStorage,
  deviceName: `Keyhold extension (${browserName()})`,
  onUnlockedChange,
});

// Auto-lock delay is a plain (non-secret) setting.
void browser.storage.local.get("autoLockMinutes").then(({ autoLockMinutes }) => {
  if (typeof autoLockMinutes === "number" && (AUTO_LOCK_CHOICES as readonly number[]).includes(autoLockMinutes)) {
    controller.setAutoLockMinutes(autoLockMinutes);
  }
});

// ── Suggestion boxes in login fields (opt-in) ──────────────────────────
//
// Off by default: showing them needs a content script on every site, so the
// person turns it on in the popup, which asks the browser for that access.

const INLINE_SCRIPT_ID = "keyhold-inline";
const ALL_SITES = ["https://*/*", "http://*/*"];
let inlineEnabled = false;

/** Register or unregister the content script to match the setting and the granted access. */
async function syncInlineScript(): Promise<boolean> {
  const { inlineMenu } = await browser.storage.local.get("inlineMenu");
  const granted = await browser.permissions.contains({ origins: ALL_SITES });
  const want = inlineMenu === true && granted;
  const registered = await browser.scripting.getRegisteredContentScripts({ ids: [INLINE_SCRIPT_ID] });
  if (want && registered.length === 0) {
    await browser.scripting.registerContentScripts([
      { id: INLINE_SCRIPT_ID, js: ["inline.js"], matches: ALL_SITES, runAt: "document_idle", allFrames: false },
    ]);
  } else if (!want && registered.length > 0) {
    await browser.scripting.unregisterContentScripts({ ids: [INLINE_SCRIPT_ID] });
  }
  inlineEnabled = want;
  return want;
}
const inlineReady = syncInlineScript().catch((e: unknown) => {
  console.warn("Keyhold: couldn't set up suggestion boxes", e);
  return false;
});
browser.runtime.onStartup.addListener(() => void syncInlineScript());
browser.runtime.onInstalled.addListener(() => void syncInlineScript());
browser.permissions.onRemoved.addListener(() => void syncInlineScript());

async function setInlineMenu(enabled: boolean): Promise<void> {
  await browser.storage.local.set({ inlineMenu: enabled });
  if (enabled && !(await browser.permissions.contains({ origins: ALL_SITES }))) {
    await browser.storage.local.set({ inlineMenu: false });
    throw new Error("Keyhold needs access to websites to suggest and save logins.");
  }
  await syncInlineScript();
  if (!enabled) captures.clear();
  // Turning it off gives the site access back. (The server works without it.)
  if (!enabled) await browser.permissions.remove({ origins: ALL_SITES }).catch(() => false);
}

async function withInline(status: Status): Promise<Status> {
  await inlineReady;
  return { ...status, inlineMenu: inlineEnabled };
}

// ── Popup requests ─────────────────────────────────────────────────────

async function tabUrl(tabId: number | undefined): Promise<string | undefined> {
  if (tabId === undefined) return undefined;
  try {
    return (await browser.tabs.get(tabId)).url;
  } catch {
    return undefined;
  }
}

async function fill(id: string, tabId: number): Promise<Responses["fill"]> {
  const url = await tabUrl(tabId);
  if (!url) throw new Error("Keyhold can't see this page. Open the Keyhold popup from the page you want to fill.");
  const { username, password } = await controller.credentialsFor(id, url);
  const origin = new URL(url).origin;
  const run = (allFrames: boolean) =>
    browser.scripting.executeScript({
      target: { tabId, allFrames },
      func: fillPage,
      args: [origin, username, password],
    });
  // Same-origin frames too; fall back to the top frame if some frame refuses us.
  const results = await run(true).catch(() => run(false));
  const total = { filledUsername: false, filledPassword: false };
  for (const r of results) {
    const res = r.result as Responses["fill"] | null | undefined;
    if (!res) continue;
    total.filledUsername ||= res.filledUsername;
    total.filledPassword ||= res.filledPassword;
  }
  if (!total.filledUsername && !total.filledPassword) {
    throw new Error("Couldn't find a login form on this page.");
  }
  return total;
}

async function handle(req: Request): Promise<Responses[Request["type"]]> {
  switch (req.type) {
    case "status":
      return withInline(await controller.status());
    case "signIn":
      return withInline(await controller.signIn(req.serverUrl, req.email, req.password));
    case "unlock":
      return withInline(await controller.unlock(req.password));
    case "lock":
      controller.lock();
      return withInline(await controller.status());
    case "signOut":
      return withInline(await controller.signOut());
    case "list": {
      const url = await tabUrl(req.tabId);
      const site = url ? pageSite(url) : null;
      return { items: await controller.list(req.query, url), pageSite: site ? siteLabel(site) : null };
    }
    case "secret":
      return { value: await controller.secret(req.id, req.field) };
    case "fill":
      return fill(req.id, req.tabId);
    case "setAutoLock":
      if (!(AUTO_LOCK_CHOICES as readonly number[]).includes(req.minutes)) throw new Error("Unsupported auto-lock delay");
      controller.setAutoLockMinutes(req.minutes);
      await browser.storage.local.set({ autoLockMinutes: req.minutes });
      return withInline(await controller.status());
    case "setInlineMenu":
      await setInlineMenu(req.enabled);
      return withInline(await controller.status());
  }
}

// ── Content script and suggestion box requests ─────────────────────────

async function handleContent(
  req: ContentRequest,
  tabId: number,
  pageUrl: string,
): Promise<ContentResponses[ContentRequest["type"]]> {
  await inlineReady;
  switch (req.type) {
    case "inlineOpen":
      return openInline(req, tabId, pageUrl);
    case "saveUsername":
      if (inlineEnabled) captures.rememberUsername(tabId, pageUrl, req.username);
      return null;
    case "saveCapture":
      return { held: await holdCapture(req, tabId, pageUrl) };
    case "savePending":
      return { pending: captures.forTab(tabId) !== null };
    case "savePrompt": {
      const c = captures.forTab(tabId);
      if (!c) return { show: false };
      const action = await controller.saveAction(c.url, c.username, c.password);
      if (action?.action === "none") {
        captures.drop(tabId);
        return { show: false };
      }
      return { show: true, token: c.token };
    }
  }
}

/** Keep a submitted login in memory until the person answers "Save?". */
async function holdCapture(
  req: Extract<ContentRequest, { type: "saveCapture" }>,
  tabId: number,
  pageUrl: string,
): Promise<boolean> {
  if (!inlineEnabled || !pageSite(pageUrl)) return false;
  const status = await controller.status();
  if (status.phase === "signedOut") return false;
  // Never offer to save the Master password typed into Keyhold's own web app.
  if (status.serverUrl && new URL(status.serverUrl).origin === new URL(pageUrl).origin) return false;
  // While Locked we can't tell whether a login is already saved, so ask only about new passwords.
  if (status.phase === "locked" && !req.isNew) return false;
  const { username, password, isNew } = req;
  return captures.hold({ tabId, url: pageUrl, username, password, isNew }) !== null;
}

async function openInline(
  req: Extract<ContentRequest, { type: "inlineOpen" }>,
  tabId: number,
  pageUrl: string,
): Promise<InlineOpenReply> {
  if (!inlineEnabled || !pageSite(pageUrl)) return { show: false };
  const status = await controller.status();
  if (status.phase === "signedOut") return { show: false };
  if (status.phase === "locked") {
    return { show: true, locked: true, rows: 0, token: inline.open({ tabId, url: pageUrl, field: req.field }) };
  }
  const items = (await controller.inlineSuggestions(pageUrl)) ?? [];
  if (items.length === 0) return { show: false };
  return {
    show: true,
    locked: false,
    rows: Math.min(items.length, INLINE_MAX_ROWS),
    token: inline.open({ tabId, url: pageUrl, field: req.field }),
  };
}

async function handleSave(
  req: Extract<MenuRequest, { type: "saveInfo" | "saveConfirm" | "saveDismiss" }>,
  tabId: number | undefined,
): Promise<MenuResponses[MenuRequest["type"]]> {
  const c = captures.get(req.token, tabId);
  if (req.type === "saveDismiss") {
    if (c) captures.dismiss(c);
    const msg: ToContent = { type: "saveClose" };
    if (tabId !== undefined) await browser.tabs.sendMessage(tabId, msg, { frameId: 0 }).catch(() => {});
    return null;
  }
  if (!c) throw new Error("This login is no longer waiting to be saved.");
  if (req.type === "saveConfirm") {
    const saved = await controller.saveLogin(c.url, req.username, c.password);
    captures.drop(c.tabId);
    return saved;
  }
  const site = siteLabel(pageSite(c.url)!);
  const action = await controller.saveAction(c.url, c.username, c.password);
  return action ? { locked: false, site, username: c.username, ...action } : { locked: true, site };
}

async function handleMenu(
  req: Extract<MenuRequest, { type: "inlineList" | "inlineFill" }>,
  tabId: number | undefined,
): Promise<MenuResponses[MenuRequest["type"]]> {
  const ctx = inline.get(req.token, tabId);
  if (!ctx) throw new Error("This suggestion box has expired. Click the field again.");
  if (req.type === "inlineList") {
    const items = await controller.inlineSuggestions(ctx.url);
    if (!items) return { locked: true };
    const site = pageSite(ctx.url);
    return { locked: false, items, site: site ? siteLabel(site) : "" };
  }
  // inlineFill: credentialsFor refuses unless the Login is saved for this page's site.
  const { username, password } = await controller.credentialsFor(req.id, ctx.url);
  const msg: ToContent = { type: "inlineDoFill", token: req.token, origin: new URL(ctx.url).origin, username, password };
  const result = (await browser.tabs.sendMessage(ctx.tabId, msg, { frameId: 0 })) as Responses["fill"] | null;
  inline.close(req.token);
  if (!result) {
    throw new Error("Keyhold didn't fill: the suggestion box wasn't fully visible, or the page changed. Click the field again.");
  }
  return result;
}

const POPUP_URL = browser.runtime.getURL("popup/popup.html");
const MENU_URL = browser.runtime.getURL("menu/menu.html");
const SAVE_URL = browser.runtime.getURL("save/save.html");
const EXTENSION_ORIGIN = new URL(browser.runtime.getURL("")).origin;

const reply = (work: Promise<unknown>) =>
  work.then(
    (value): Reply<unknown> => ({ ok: true, value }),
    (e: unknown): Reply<unknown> => ({ ok: false, error: describeError(e) }),
  );

browser.runtime.onMessage.addListener((message: unknown, sender: Runtime.MessageSender) => {
  if (sender.id !== browser.runtime.id || !sender.url) return undefined;
  // Our popup: everything it shows.
  if (sender.url.startsWith(POPUP_URL)) return reply(handle(message as Request));
  // The suggestion box page, inside a tab: only with the token for that tab.
  if (sender.url.startsWith(MENU_URL)) {
    return reply(handleMenu(message as Parameters<typeof handleMenu>[0], sender.tab?.id));
  }
  // The "Save?" page, likewise.
  if (sender.url.startsWith(SAVE_URL)) {
    return reply(handleSave(message as Parameters<typeof handleSave>[0], sender.tab?.id));
  }
  // Our content script, in the top frame of a web page: may ask to open a box or hand over a submitted login.
  if (sender.tab?.id !== undefined && sender.frameId === 0 && !sender.url.startsWith(EXTENSION_ORIGIN)) {
    return reply(handleContent(message as ContentRequest, sender.tab.id, sender.url));
  }
  return undefined;
});

browser.tabs.onRemoved.addListener((tabId) => {
  inline.closeTab(tabId);
  captures.closeTab(tabId);
});

// Lock when the computer's screen is locked (unless auto-lock is Never), and before the browser suspends us.
browser.idle.onStateChanged.addListener((state) => {
  if (state === "locked" && controller.autoLockMinutes !== AUTO_LOCK_NEVER) controller.lock();
});
browser.runtime.onSuspend?.addListener(() => controller.lock());
