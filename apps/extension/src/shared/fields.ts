// Which input fields get Keyhold's suggestion box. Pure so it can be tested
// without a browser: the content script passes in what it reads from the field.

export type FieldKind = "username" | "password";

export interface FieldInfo {
  type: string;
  autocomplete: string;
  name: string;
  id: string;
  placeholder: string;
  ariaLabel: string;
  /** The field's form (or the page, without a form) has a password field. */
  formHasPassword: boolean;
}

const TEXT_TYPES = new Set(["text", "email", "tel", ""]);
/** Never a login field. */
const BLOCK = /search|query|captcha|coupon|promo|otp|one.?time|token|verification/i;
/** Clearly a username or email. */
const STRONG = /user|e-?mail|login|log-in|sign-?in|benutzer|courriel/i;
/** Probably not, unless something above says otherwise. */
const WEAK_BLOCK = /code|zip|post(al)?|address|street|city|first|last|card|cvv|amount|message|comment|subject|title/i;
/** Probably a username if nothing says otherwise. */
const WEAK = /account|ident|phone|mobile/i;

/** "username", "password", or null when Keyhold should leave the field alone. */
export function classifyField(f: FieldInfo): FieldKind | null {
  const autocomplete = f.autocomplete.toLowerCase().split(/\s+/);
  // Sign-up and 2FA fields: suggesting a saved password there would be wrong.
  if (autocomplete.includes("new-password") || autocomplete.includes("one-time-code")) return null;
  const type = f.type.toLowerCase();
  if (type === "password") return "password";
  if (!TEXT_TYPES.has(type)) return null;
  if (autocomplete.includes("username") || autocomplete.includes("email")) return "username";
  const hints = `${f.name} ${f.id} ${f.placeholder} ${f.ariaLabel}`;
  if (BLOCK.test(hints)) return null;
  if (STRONG.test(hints) || type === "email") return "username";
  if (WEAK_BLOCK.test(hints)) return null;
  if (WEAK.test(hints) || f.formHasPassword) return "username";
  return null;
}
