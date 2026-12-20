import { describe, expect, it } from "vitest";
import { InlineSessions } from "../src/background/inline";
import { type FieldInfo, classifyField } from "../src/shared/fields";

const field = (f: Partial<FieldInfo>): FieldInfo => ({
  type: "text",
  autocomplete: "",
  name: "",
  id: "",
  placeholder: "",
  ariaLabel: "",
  formHasPassword: false,
  ...f,
});

describe("classifyField", () => {
  it.each<[string, Partial<FieldInfo>, ReturnType<typeof classifyField>]>([
    ["password field", { type: "password" }, "password"],
    ["current-password", { type: "password", autocomplete: "current-password" }, "password"],
    ["autocomplete username", { autocomplete: "username" }, "username"],
    ["autocomplete email", { type: "email", autocomplete: "email" }, "username"],
    ["email type", { type: "email" }, "username"],
    ["named user", { name: "user_login" }, "username"],
    ["placeholder Email", { placeholder: "Email address" }, "username"],
    ["any text field next to a password", { name: "q1", formHasPassword: true }, "username"],
    ["sign-up password", { type: "password", autocomplete: "new-password" }, null],
    ["2FA code", { autocomplete: "one-time-code", formHasPassword: true }, null],
    ["search box", { type: "search" }, null],
    ["search-ish text", { name: "search", formHasPassword: true }, null],
    ["plain text field", { name: "comment" }, null],
    ["unrelated text", { name: "nickname" }, null],
    ["checkbox", { type: "checkbox", name: "remember" }, null],
    ["hidden", { type: "hidden", name: "username" }, null],
    ["captcha next to password", { name: "captcha", formHasPassword: true }, null],
  ])("%s", (_label, f, expected) => {
    expect(classifyField(field(f))).toBe(expected);
  });
});

describe("InlineSessions", () => {
  const ctx = { tabId: 7, url: "https://example.com/login", field: "username" as const };

  it("hands out a random token tied to one tab", () => {
    const s = new InlineSessions();
    const token = s.open(ctx);
    expect(token).toMatch(/^[0-9a-f]{32}$/);
    expect(s.get(token, 7)).toEqual(ctx);
    expect(s.get(token, 8)).toBeNull(); // another tab can't use it
    expect(s.get("0".repeat(32), 7)).toBeNull();
  });

  it("keeps only the newest box per tab", () => {
    const s = new InlineSessions();
    const first = s.open(ctx);
    const second = s.open(ctx);
    expect(first).not.toBe(second);
    expect(s.get(first, 7)).toBeNull();
    expect(s.get(second, 7)).not.toBeNull();
  });

  it("expires tokens, and forgets them on close, tab close and lock", () => {
    let now = 0;
    const s = new InlineSessions(() => now);
    const a = s.open(ctx);
    now = 5 * 60_000 + 1;
    expect(s.get(a, 7)).toBeNull();

    const b = s.open(ctx);
    s.close(b);
    expect(s.get(b, 7)).toBeNull();
    const c = s.open(ctx);
    s.closeTab(7);
    expect(s.get(c, 7)).toBeNull();
    const d = s.open(ctx);
    s.clear();
    expect(s.get(d, 7)).toBeNull();
  });
});
