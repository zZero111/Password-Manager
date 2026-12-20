import type { FillResult } from "../shared/messages";

/**
 * Injected into the page (in the extension's isolated world) when the person
 * clicks Fill. It must be self-contained: `scripting.executeScript` sends only
 * this function's source. It fills nothing unless the frame is still on the
 * origin the background checked, so a navigation between the click and the
 * injection can't redirect the password; frames of other origins are skipped.
 */
export function fillPage(expectedOrigin: string, username: string, password: string): FillResult | null {
  if (location.origin !== expectedOrigin) return null;

  const usable = (el: HTMLInputElement) => {
    if (el.disabled || el.readOnly) return false;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    const s = getComputedStyle(el);
    return s.visibility !== "hidden" && s.display !== "none";
  };
  const textLike = (el: HTMLInputElement) => ["text", "email", "tel", ""].includes(el.type);
  const looksLikeUsername = (el: HTMLInputElement) =>
    /username|email/i.test(el.autocomplete) || /user|email|login|account|ident/i.test(`${el.name} ${el.id}`);

  const inputs = Array.from(document.querySelectorAll("input")).filter(usable);
  const pw = inputs.find((el) => el.type === "password");

  let user: HTMLInputElement | undefined;
  if (pw) {
    // The text field closest before the password field, preferring its own form.
    const before = inputs.slice(0, inputs.indexOf(pw)).filter(textLike);
    const sameForm = before.filter((el) => el.form === pw.form);
    user = (sameForm.length ? sameForm : before).at(-1);
  } else {
    // A username-only step (the password comes on the next page).
    user = inputs.find((el) => textLike(el) && looksLikeUsername(el));
  }

  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  const set = (el: HTMLInputElement, value: string) => {
    el.focus();
    if (setter) setter.call(el, value);
    else el.value = value;
    // Frameworks like React listen for these rather than reading the value.
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };

  const result: FillResult = { filledUsername: false, filledPassword: false };
  if (user && username) {
    set(user, username);
    result.filledUsername = true;
  }
  if (pw && password) {
    set(pw, password);
    result.filledPassword = true;
  }
  return result;
}
