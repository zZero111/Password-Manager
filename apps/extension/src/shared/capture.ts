import { type FieldInfo, classifyField } from "./fields";

// Which values in a submitted form are the username and the password. Pure, so
// it can be tested without a browser.

export interface PasswordInput {
  value: string;
  autocomplete: string;
}

/**
 * The password being set or used, and whether the form looks like a sign-up or
 * a password change (rather than a sign-in). Null when there is nothing to save.
 */
export function pickPassword(inputs: readonly PasswordInput[]): { password: string; isNew: boolean } | null {
  // Card security codes and 2FA codes are often password fields too.
  const pws = inputs.filter((i) => i.value !== "" && !/\bcc-|one-time-code/i.test(i.autocomplete));
  const marked = pws.find((i) => /new-password/i.test(i.autocomplete));
  if (marked) return { password: marked.value, isNew: true };
  const [first, second] = pws;
  if (!first) return null;
  // One field: signing in. Two or more: new + confirm, or current + new (+ confirm).
  return second ? { password: second.value, isNew: true } : { password: first.value, isNew: false };
}

export interface TextInput extends FieldInfo {
  value: string;
  visible: boolean;
}

/**
 * The username typed in the form, or "" if none is recognisable. With
 * `strict`, only fields that clearly are a username (for username-only steps).
 */
export function pickUsername(inputs: readonly TextInput[], strict = false): string {
  let best = "";
  let bestScore = 0;
  for (const i of inputs) {
    const value = i.value.trim();
    if (!value) continue;
    const marked = /\b(username|email)\b/i.test(i.autocomplete);
    // Password steps often carry the username along in a hidden, marked field.
    if (!i.visible && !marked) continue;
    let score = 0;
    if (classifyField({ ...i, formHasPassword: false }) === "username") {
      if (/\busername\b/i.test(i.autocomplete)) score = 5;
      else if (/user|login/i.test(`${i.name} ${i.id}`)) score = 4;
      else score = 3;
    } else if (!strict && classifyField({ ...i, formHasPassword: true }) === "username") score = 1;
    if (score > bestScore) {
      best = value;
      bestScore = score;
    }
  }
  return best;
}

/** Buttons beside a password that don't submit it ("Show password", "Cancel", …). */
export function isSideButton(label: string): boolean {
  return /\b(show|hide|reveal|toggle|cancel|close|back|forgot|dismiss)\b/i.test(label);
}
