import browser from "webextension-polyfill";
import type { MenuRequest, MenuResponses, Reply } from "../shared/messages";

// "Save this login?", shown in the corner after a sign-up, sign-in or password
// change. An extension page, so the website can't read it. It never receives
// the password itself; the background holds that.

const root = document.getElementById("save")!;
const token = new URLSearchParams(location.search).get("token") ?? "";
let polling: ReturnType<typeof setInterval> | undefined;

async function send<R extends MenuRequest>(req: R): Promise<MenuResponses[R["type"]]> {
  const res = (await browser.runtime.sendMessage(req)) as Reply<MenuResponses[R["type"]]> | undefined;
  if (!res) throw new Error("Keyhold didn't answer.");
  if (!res.ok) throw new Error(res.error);
  return res.value;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls = "",
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  e.append(...children);
  return e;
}

function render(body: HTMLElement) {
  const icon = el("img");
  icon.src = "../icons/32.png";
  icon.alt = "";
  root.replaceChildren(el("header", "", icon, "Keyhold"), body);
}

const text = (e: unknown) => (e instanceof Error ? e.message : String(e));
const dismiss = () => void send({ type: "saveDismiss", token }).catch(() => {});

function notNow(): HTMLButtonElement {
  const b = el("button", "", "Not now");
  b.type = "button";
  b.addEventListener("click", dismiss);
  return b;
}

function renderLocked(site: string) {
  const unlock = el("button", "primary", "Unlock Keyhold");
  unlock.type = "button";
  const hint = el("div", "hint", "Keyhold is locked. Unlock it and this will continue.");
  unlock.addEventListener("click", async () => {
    try {
      await browser.action.openPopup();
    } catch {
      hint.textContent = "Click the Keyhold button in your browser's toolbar to unlock.";
    }
  });
  render(
    el(
      "div",
      "message",
      el("div", "title", `Save your login for ${site}?`),
      hint,
      el("div", "buttons", unlock, notNow()),
    ),
  );
}

function renderSave(info: Extract<MenuResponses["saveInfo"], { locked: false }>) {
  const updating = info.action === "update";
  const username = el("input");
  username.value = info.username;
  username.setAttribute("aria-label", "Username");
  username.spellcheck = false;
  username.autocomplete = "off";
  const save = el("button", "primary", updating ? "Update" : "Save");
  const error = el("div", "error");
  const form = el(
    "form",
    "",
    el("div", "title", updating ? `Update the password for ${info.name}?` : `Save your login for ${info.site}?`),
    el("div", "row", "Username", updating ? el("span", "", info.username || "(unchanged)") : username),
    el("div", "row", "Password", el("span", "", "••••••••")),
    error,
    el("div", "buttons", save, notNow()),
  );
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!ev.isTrusted) return;
    save.disabled = true;
    try {
      const res = await send({ type: "saveConfirm", token, username: username.value });
      render(el("div", "message", el("div", "title", res.updated ? `Updated ${res.name}` : `Saved ${res.name}`)));
      setTimeout(dismiss, 1500);
    } catch (e) {
      save.disabled = false;
      error.textContent = text(e);
    }
  });
  render(form);
}

async function load() {
  const info = await send({ type: "saveInfo", token });
  if (info.locked) {
    if (polling) return;
    renderLocked(info.site);
    // Carry on by itself once the person has unlocked.
    polling = setInterval(() => void load().catch(dismiss), 1500);
    return;
  }
  clearInterval(polling);
  if (info.action === "none") dismiss();
  else renderSave(info);
}

load().catch((e: unknown) =>
  render(el("div", "message", el("div", "error", text(e)), el("div", "buttons", notNow()))),
);
