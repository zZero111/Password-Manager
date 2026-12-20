import browser from "webextension-polyfill";
import { type PasswordInput, type TextInput, isSideButton, pickPassword, pickUsername } from "../shared/capture";
import type { ContentRequest, ContentResponses, Reply } from "../shared/messages";
import { important, makeBox } from "./box";

// Notices when the person submits a sign-up, sign-in or password change, hands
// it to the background (memory only), and shows "Save?" once it seems to have
// worked: no password field is left, on this page or the next one.

const WIDTH = 340;
const HEIGHT = 196;
const POLL_MS = 500;
const WATCH_MS = 20_000;

let prompt: { host: HTMLElement; token: string } | null = null;
let watching: ReturnType<typeof setInterval> | undefined;
/** Fields that were password fields, in case "show password" turned them into text. */
const passwordFields = new WeakSet<HTMLInputElement>();

async function ask<R extends ContentRequest>(req: R): Promise<ContentResponses[R["type"]] | null> {
  try {
    const res = (await browser.runtime.sendMessage(req)) as Reply<ContentResponses[R["type"]]> | undefined;
    return res?.ok ? res.value : null;
  } catch {
    return null; // extension reloaded or background unavailable
  }
}

function visible(el: HTMLElement): boolean {
  if (!el.isConnected) return false;
  const r = el.getBoundingClientRect();
  const s = getComputedStyle(el);
  return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
}

const isPassword = (el: HTMLInputElement) => el.type === "password" || passwordFields.has(el);

function passwordShowing(): boolean {
  return Array.from(document.querySelectorAll("input")).some((el) => isPassword(el) && visible(el));
}

function capture(scope: ParentNode) {
  const passwords: PasswordInput[] = [];
  const texts: TextInput[] = [];
  for (const el of scope.querySelectorAll("input")) {
    if (isPassword(el)) {
      if (visible(el)) passwords.push({ value: el.value, autocomplete: el.autocomplete ?? "" });
    } else {
      texts.push({
        type: el.type,
        autocomplete: el.autocomplete ?? "",
        name: el.name,
        id: el.id,
        placeholder: el.placeholder,
        ariaLabel: el.getAttribute("aria-label") ?? "",
        formHasPassword: false,
        value: el.value,
        visible: visible(el),
      });
    }
  }
  const picked = pickPassword(passwords);
  if (!picked) {
    // The first step of a two-step sign-in: the password comes next.
    const username = passwords.length === 0 ? pickUsername(texts, true) : "";
    if (username) void ask({ type: "saveUsername", username });
    return;
  }
  void ask({ type: "saveCapture", username: pickUsername(texts), ...picked }).then((res) => {
    if (res?.held) watch();
  });
}

/** Show the prompt once no password field is left on the page. */
function watch() {
  clearInterval(watching);
  const until = Date.now() + WATCH_MS;
  watching = setInterval(() => {
    if (Date.now() > until) clearInterval(watching);
    else if (!passwordShowing()) {
      clearInterval(watching);
      void showPrompt();
    }
  }, POLL_MS);
}

async function showPrompt() {
  const res = await ask({ type: "savePrompt" });
  if (!res?.show || prompt?.token === res.token) return;
  closeSavePrompt();
  const host = makeBox("keyhold-save", `save/save.html?token=${res.token}`, "Keyhold: save login", WIDTH, HEIGHT);
  important(host, { top: "12px", right: "12px", "max-width": "calc(100vw - 24px)" });
  document.documentElement.append(host);
  prompt = { host, token: res.token };
}

export function closeSavePrompt() {
  prompt?.host.remove();
  prompt = null;
}

export function startSavePrompts() {
  document.addEventListener(
    "focusin",
    (ev) => {
      if (ev.target instanceof HTMLInputElement && ev.target.type === "password") passwordFields.add(ev.target);
    },
    true,
  );
  document.addEventListener(
    "submit",
    (ev) => {
      if (ev.isTrusted && ev.target instanceof HTMLFormElement) capture(ev.target);
    },
    true,
  );
  // Many sites send the form from a script, with no submit event.
  document.addEventListener(
    "click",
    (ev) => {
      if (!ev.isTrusted || !(ev.target instanceof Element)) return;
      const button = ev.target.closest("button, input[type=submit], input[type=button], [role=button]");
      if (!button) return;
      const label = [button.textContent, button.getAttribute("aria-label"), button.getAttribute("title")].join(" ");
      if (!isSideButton(label)) capture(button.closest("form") ?? document);
    },
    true,
  );
  document.addEventListener(
    "keydown",
    (ev) => {
      if (ev.isTrusted && ev.key === "Enter" && ev.target instanceof HTMLInputElement) capture(ev.target.form ?? document);
    },
    true,
  );
  // The login may have been submitted on the previous page. Give this one a moment to draw.
  setTimeout(() => {
    void ask({ type: "savePending" }).then((res) => {
      if (res?.pending) watch();
    });
  }, 700);
}
