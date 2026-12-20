import { describe, expect, it } from "vitest";
import { SaveCaptures } from "../src/background/captures";
import { type TextInput, isSideButton, pickPassword, pickUsername } from "../src/shared/capture";

const pw = (value: string, autocomplete = "") => ({ value, autocomplete });
const text = (t: Partial<TextInput>): TextInput => ({
  type: "text",
  autocomplete: "",
  name: "",
  id: "",
  placeholder: "",
  ariaLabel: "",
  formHasPassword: false,
  value: "",
  visible: true,
  ...t,
});

describe("pickPassword", () => {
  it.each([
    ["nothing typed", [pw("")], null],
    ["sign-in", [pw("a", "current-password")], { password: "a", isNew: false }],
    ["sign-up with one field", [pw("a", "new-password")], { password: "a", isNew: true }],
    ["sign-up with confirm", [pw("a"), pw("a")], { password: "a", isNew: true }],
    ["password change", [pw("old"), pw("new"), pw("new")], { password: "new", isNew: true }],
    ["marked change", [pw("old", "current-password"), pw("new", "new-password")], { password: "new", isNew: true }],
    ["card security code", [pw("123", "cc-csc")], null],
    ["2FA code", [pw("123456", "one-time-code")], null],
  ])("%s", (_l, inputs, expected) => expect(pickPassword(inputs)).toEqual(expected));
});

describe("pickUsername", () => {
  it("prefers a username over the other sign-up fields", () => {
    const form = [
      text({ name: "first_name", value: "Ann" }),
      text({ type: "email", name: "email", value: "ann@x.test" }),
      text({ name: "username", value: "ann1" }),
    ];
    expect(pickUsername(form)).toBe("ann1");
    expect(pickUsername(form.slice(0, 2))).toBe("ann@x.test");
    expect(pickUsername(form.slice(0, 1))).toBe("");
  });

  it("uses hidden fields only when marked, and unclear ones only beside a password", () => {
    expect(pickUsername([text({ name: "user", value: "x", visible: false })])).toBe("");
    expect(pickUsername([text({ autocomplete: "username", value: "x", visible: false })])).toBe("x");
    expect(pickUsername([text({ name: "q1", value: "x" })])).toBe("x");
    expect(pickUsername([text({ name: "q1", value: "x" })], true)).toBe("");
  });
});

it("ignores buttons that don't submit", () => {
  for (const l of ["Show password", "Cancel", "Forgot password?"]) expect(isSideButton(l)).toBe(true);
  for (const l of ["Sign up", "Create account", "Continue", "Reset password"]) expect(isSideButton(l)).toBe(false);
});

describe("SaveCaptures", () => {
  const c = { tabId: 1, url: "https://shop.example/join", username: "ann", password: "p", isNew: true };

  it("is reachable only with the token, from the same tab", () => {
    const s = new SaveCaptures();
    const { token } = s.hold(c)!;
    expect(s.get(token, 1)).toMatchObject(c);
    expect(s.get(token, 2)).toBeNull();
    expect(s.get(token, undefined)).toBeNull();
    expect(s.get("nope", 1)).toBeNull();
    expect(s.hold(c)!.token).toBe(token); // click + submit: one prompt
    expect(s.hold({ ...c, password: "q" })!.token).not.toBe(token);
  });

  it("expires, and is forgotten on lock and tab close", () => {
    let now = 0;
    const s = new SaveCaptures(() => now);
    s.hold(c);
    now = 5 * 60_000 + 1;
    expect(s.forTab(1)).toBeNull();
    s.hold(c);
    s.clear();
    expect(s.forTab(1)).toBeNull();
    s.hold(c);
    s.closeTab(1);
    expect(s.forTab(1)).toBeNull();
  });

  it("takes the username from an earlier step on the same site only", () => {
    const s = new SaveCaptures();
    s.rememberUsername(1, "https://login.shop.example/", "ann");
    expect(s.hold({ ...c, username: "" })!.username).toBe("ann");
    expect(s.hold({ ...c, username: "", url: "https://other.example/" })!.username).toBe("");
  });

  it("doesn't ask again after Not now, except for a new password", () => {
    const s = new SaveCaptures();
    s.dismiss(s.hold({ ...c, isNew: false })!);
    expect(s.hold({ ...c, isNew: false })).toBeNull();
    expect(s.hold(c)).not.toBeNull();
  });
});
