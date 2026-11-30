import browser, { type Runtime } from "webextension-polyfill";
import { AUTO_LOCK_CHOICES, AUTO_LOCK_NEVER, type Reply, type Request, type Responses } from "../shared/messages";
import { Controller, describeError } from "./controller";
import { fillPage } from "./fill";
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
      return controller.status();
    case "signIn":
      return controller.signIn(req.serverUrl, req.email, req.password);
    case "unlock":
      return controller.unlock(req.password);
    case "lock":
      controller.lock();
      return controller.status();
    case "signOut":
      return controller.signOut();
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
      return controller.status();
  }
}

const POPUP_URL = browser.runtime.getURL("popup.html");

browser.runtime.onMessage.addListener((message: unknown, sender: Runtime.MessageSender) => {
  // Only our own popup may talk to the background: never a content script or a page.
  if (sender.id !== browser.runtime.id || !sender.url?.startsWith(POPUP_URL)) return undefined;
  return handle(message as Request).then(
    (value): Reply<unknown> => ({ ok: true, value }),
    (e: unknown): Reply<unknown> => ({ ok: false, error: describeError(e) }),
  );
});

// Lock when the computer's screen is locked (unless auto-lock is Never), and before the browser suspends us.
browser.idle.onStateChanged.addListener((state) => {
  if (state === "locked" && controller.autoLockMinutes !== AUTO_LOCK_NEVER) controller.lock();
});
browser.runtime.onSuspend?.addListener(() => controller.lock());
