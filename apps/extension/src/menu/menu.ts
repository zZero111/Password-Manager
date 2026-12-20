import browser from "webextension-polyfill";
import type { InlineItem, MenuRequest, MenuResponses, Reply } from "../shared/messages";

// The suggestion box shown under a login field. It's an extension page, so the
// website can't read it; it only knows its one-time token, and the background
// decides what it may list (Logins saved for this site, no secrets).

const root = document.getElementById("menu")!;
const token = new URLSearchParams(location.search).get("token") ?? "";

async function send<R extends MenuRequest>(req: R): Promise<MenuResponses[R["type"]]> {
  const res = (await browser.runtime.sendMessage(req)) as Reply<MenuResponses[R["type"]]> | undefined;
  if (!res) throw new Error("Keyhold didn't answer.");
  if (!res.ok) throw new Error(res.error);
  return res.value;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function header(label: string): HTMLElement {
  const h = el("header");
  const img = el("img");
  img.src = "../icons/32.png";
  img.alt = "";
  h.append(img, label);
  return h;
}

function showError(message: string) {
  root.querySelector(".error")?.remove();
  root.append(el("div", "error", message));
}

function renderLocked() {
  const box = el("div", "locked");
  const button = el("button", undefined, "Unlock Keyhold");
  const hint = el("div", "hint", "Then click the field again.");
  button.addEventListener("click", async () => {
    try {
      await browser.action.openPopup();
    } catch {
      hint.textContent = "Click the Keyhold button in your browser's toolbar to unlock, then click the field again.";
    }
  });
  box.append(el("div", undefined, "Keyhold is locked."), button, hint);
  root.replaceChildren(header("Keyhold"), box);
}

function renderItems(items: InlineItem[], site: string) {
  const list = el("ul");
  for (const item of items) {
    const li = el("li");
    const button = el("button", "item");
    button.type = "button";
    button.append(el("div", "name", item.name || site), el("div", "user", item.username || "(no username)"));
    button.addEventListener("click", async (ev) => {
      if (!ev.isTrusted) return;
      try {
        await send({ type: "inlineFill", token, id: item.id });
      } catch (e) {
        showError(e instanceof Error ? e.message : String(e));
      }
    });
    li.append(button);
    list.append(li);
  }
  root.replaceChildren(header(`Keyhold · ${site}`), list);
}

send({ type: "inlineList", token })
  .then((res) => (res.locked ? renderLocked() : renderItems(res.items, res.site)))
  .catch((e: unknown) => {
    root.replaceChildren(header("Keyhold"));
    showError(e instanceof Error ? e.message : String(e));
  });
