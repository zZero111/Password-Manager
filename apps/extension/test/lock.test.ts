import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type KdfParams, MIN_KDF, MemoryStorage, VaultSession, newItemData } from "@pm/core";
import { buildServer } from "@pm/server/src/app";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AutoLock } from "../src/background/autolock";
import { Controller, describeError } from "../src/background/controller";

const kdf: KdfParams = { algorithm: "argon2id", ...MIN_KDF };
const EMAIL = "test@example.com";
const PASSWORD = "throwaway test passphrase";
const SECRET = "s3cret-Pa55word-for-tests";

describe("AutoLock", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("fires after the timeout without activity", () => {
    const onExpire = vi.fn();
    const lock = new AutoLock(60_000, onExpire);
    lock.start();
    vi.advanceTimersByTime(59_999);
    expect(onExpire).not.toHaveBeenCalled();
    expect(lock.expired()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(onExpire).toHaveBeenCalledOnce();
  });

  it("starts over on activity", () => {
    const onExpire = vi.fn();
    const lock = new AutoLock(60_000, onExpire);
    lock.start();
    vi.advanceTimersByTime(50_000);
    lock.touch();
    vi.advanceTimersByTime(50_000);
    expect(onExpire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(10_000);
    expect(onExpire).toHaveBeenCalledOnce();
  });

  it("does nothing once stopped", () => {
    const onExpire = vi.fn();
    const lock = new AutoLock(1_000, onExpire);
    lock.start();
    lock.stop();
    vi.advanceTimersByTime(5_000);
    expect(onExpire).not.toHaveBeenCalled();
    expect(lock.expired()).toBe(false);
  });

  it("reports expiry even if the timer never ran (computer asleep)", () => {
    let now = 0;
    const onExpire = vi.fn();
    const lock = new AutoLock(60_000, onExpire, () => now);
    lock.start();
    now = 61_000; // clock moved on, timers did not
    expect(lock.expired()).toBe(true);
  });

  it("never fires when the timeout is 0 (Never)", () => {
    const onExpire = vi.fn();
    const lock = new AutoLock(0, onExpire);
    lock.start();
    vi.advanceTimersByTime(24 * 60 * 60_000);
    expect(onExpire).not.toHaveBeenCalled();
    expect(lock.expired()).toBe(false);
  });

  it("switching to Never cancels a pending lock, and back again restarts it", () => {
    const onExpire = vi.fn();
    const lock = new AutoLock(60_000, onExpire);
    lock.start();
    vi.advanceTimersByTime(30_000);
    lock.setTimeoutMs(0);
    vi.advanceTimersByTime(10 * 60_000);
    expect(onExpire).not.toHaveBeenCalled();
    lock.setTimeoutMs(60_000);
    lock.touch();
    vi.advanceTimersByTime(60_000);
    expect(onExpire).toHaveBeenCalledOnce();
  });

  it("applies a shorter timeout counting from the last activity", () => {
    const onExpire = vi.fn();
    const lock = new AutoLock(15 * 60_000, onExpire);
    lock.start();
    vi.advanceTimersByTime(4 * 60_000);
    lock.setTimeoutMs(5 * 60_000);
    vi.advanceTimersByTime(60_000);
    expect(onExpire).toHaveBeenCalledOnce();
  });
});

describe("Controller lock / unlock", () => {
  let app: Awaited<ReturnType<typeof buildServer>>;
  let url: string;

  beforeEach(async () => {
    const dbPath = join(mkdtempSync(join(tmpdir(), "pm-ext-")), "vault.db");
    app = await buildServer({ dbPath, signups: "open", maxLoginFailures: 50 });
    await app.listen({ port: 0, host: "127.0.0.1" });
    const addr = app.server.address();
    if (!addr || typeof addr === "string") throw new Error("no address");
    url = `http://127.0.0.1:${addr.port}`;

    // Another Device creates the Account and saves two Logins.
    const other = await VaultSession.register({
      serverUrl: url,
      email: EMAIL,
      password: PASSWORD,
      deviceName: "Desktop",
      storage: new MemoryStorage(),
      kdf,
    });
    const github = newItemData("login");
    github.name = "GitHub";
    github.login = { username: "octo", password: SECRET, totp: "JBSWY3DPEHPK3PXP", uris: ["https://github.com"] };
    await other.save(github);
    const bank = newItemData("login");
    bank.name = "Bank";
    bank.login = { username: "me", password: "bank-pass", totp: "", uris: ["https://bank.example"] };
    await other.save(bank);
    await other.sync();
  });
  afterEach(() => app.close());

  const make = (storage: MemoryStorage, onUnlockedChange?: (u: boolean) => void) =>
    new Controller({ storage, deviceName: "Test extension", autoLockMinutes: 1, onUnlockedChange });

  it("signs in unlocked, and locking forgets everything decrypted", async () => {
    const storage = new MemoryStorage();
    const changes: boolean[] = [];
    const c = make(storage, (u) => changes.push(u));
    expect((await c.status()).phase).toBe("signedOut");

    const status = await c.signIn(url, EMAIL, PASSWORD);
    expect(status).toMatchObject({ phase: "unlocked", email: EMAIL });
    const items = await c.list("", "https://gist.github.com/x");
    expect(items.map((i) => [i.name, i.matchesPage])).toEqual([
      ["GitHub", true],
      ["Bank", false],
    ]);
    expect(await c.secret(items[0]!.id, "password")).toBe(SECRET);
    expect(await c.secret(items[0]!.id, "totp")).toMatch(/^\d{6}$/);

    c.lock();
    expect((await c.status()).phase).toBe("locked");
    await expect(c.list("")).rejects.toThrow(/locked/);
    await expect(c.secret(items[0]!.id, "password")).rejects.toThrow(/locked/);
    expect(changes).toEqual([true, false]);
  });

  it("stores only ciphertext and the token", async () => {
    const storage = new MemoryStorage();
    const c = make(storage);
    await c.signIn(url, EMAIL, PASSWORD);
    await c.list("");
    const stored = JSON.stringify(await storage.load());
    for (const plain of [SECRET, "octo", "GitHub", "github.com", PASSWORD, "JBSWY3DPEHPK3PXP"]) {
      expect(stored).not.toContain(plain);
    }
    expect(JSON.parse(stored)).toHaveProperty("token");
  });

  it("unlocks with the master password, and not with a wrong one", async () => {
    const storage = new MemoryStorage();
    const c = make(storage);
    await c.signIn(url, EMAIL, PASSWORD);
    c.lock();

    const err = await c.unlock("wrong password").catch((e: unknown) => e);
    expect(describeError(err)).toBe("Wrong master password.");
    expect((await c.status()).phase).toBe("locked");

    expect((await c.unlock(PASSWORD)).phase).toBe("unlocked");
    expect(await c.list("bank")).toHaveLength(1);
  });

  it("starts Locked when the background restarts (suspended service worker)", async () => {
    const storage = new MemoryStorage();
    await make(storage).signIn(url, EMAIL, PASSWORD);
    // A suspended background loses its memory; a new one starts from storage.
    const restarted = make(storage);
    expect(await restarted.status()).toMatchObject({ phase: "locked", email: EMAIL });
    await expect(restarted.list("")).rejects.toThrow(/locked/);
    expect((await restarted.unlock(PASSWORD)).phase).toBe("unlocked");
  });

  it("locks after the auto-lock delay without activity", async () => {
    const storage = new MemoryStorage();
    let now = 1_000_000;
    const c = new Controller({ storage, deviceName: "Test", autoLockMinutes: 5, now: () => now });
    await c.signIn(url, EMAIL, PASSWORD);
    now += 4 * 60_000;
    await c.list(""); // activity
    now += 4 * 60_000;
    expect((await c.status()).phase).toBe("unlocked");
    now += 60_000;
    expect((await c.status()).phase).toBe("locked");
    await expect(c.list("")).rejects.toThrow(/locked/);
  });

  it("with auto-lock Never, stays unlocked until locked by hand or the background ends", async () => {
    const storage = new MemoryStorage();
    let now = 1_000_000;
    const c = new Controller({ storage, deviceName: "Test", autoLockMinutes: 0, now: () => now });
    await c.signIn(url, EMAIL, PASSWORD);
    now += 12 * 60 * 60_000;
    expect((await c.status()).phase).toBe("unlocked");
    expect(await c.list("bank")).toHaveLength(1);
    c.lock();
    expect((await c.status()).phase).toBe("locked");
    // Browser closed / background gone: a new background starts Locked even with Never.
    expect((await make(storage).status()).phase).toBe("locked");
  });

  it("suggestions list only this site's Logins, without secrets, and nothing while Locked", async () => {
    const storage = new MemoryStorage();
    const c = make(storage);
    await c.signIn(url, EMAIL, PASSWORD);
    const items = await c.inlineSuggestions("https://github.com/login");
    expect(items).toEqual([{ id: expect.any(String), name: "GitHub", username: "octo" }]);
    expect(JSON.stringify(items)).not.toContain(SECRET);
    expect(await c.inlineSuggestions("https://github.com.evil.net/login")).toEqual([]);
    expect(await c.inlineSuggestions("http://github.com/login")).toEqual([]); // https Login, http page
    c.lock();
    expect(await c.inlineSuggestions("https://github.com/login")).toBeNull();
  });

  it("saves a submitted login and syncs it to other Devices", async () => {
    const c = make(new MemoryStorage());
    await c.signIn(url, EMAIL, PASSWORD);
    const page = "https://signup.shop.example/join?step=2";
    expect(await c.saveAction(page, "new@me.test", "fresh-pass")).toEqual({ action: "new" });
    expect(await c.saveLogin(page, " new@me.test ", "fresh-pass")).toEqual({ updated: false, name: "shop.example" });
    expect(await c.saveAction(page, "NEW@me.test", "fresh-pass")).toEqual({ action: "none" });
    await vi.waitFor(async () => expect((await c.status()).pending).toBe(0));

    const other = make(new MemoryStorage());
    await other.signIn(url, EMAIL, PASSWORD);
    const [saved] = await other.list("shop.example");
    expect(saved).toMatchObject({ username: "new@me.test", uri: "https://signup.shop.example", matchesPage: false });
    expect(await other.secret(saved!.id, "password")).toBe("fresh-pass");
  });

  it("updates the password of an existing login, keeping the old one in its history", async () => {
    const storage = new MemoryStorage();
    const c = make(storage);
    await c.signIn(url, EMAIL, PASSWORD);
    const page = "https://github.com/settings";
    expect(await c.saveAction(page, "Octo", SECRET)).toEqual({ action: "none" });
    expect(await c.saveAction(page, "octo", "changed")).toEqual({ action: "update", name: "GitHub" });
    // A change-password form has no username; the site's only Login is meant.
    expect(await c.saveAction(page, "", "changed")).toEqual({ action: "update", name: "GitHub" });
    expect(await c.saveAction(page, "someone-else", "changed")).toEqual({ action: "new" });
    // A lookalike site never touches it.
    expect(await c.saveAction("https://github.com.evil.net/", "octo", "changed")).toEqual({ action: "new" });

    expect(await c.saveLogin(page, "octo", "changed")).toEqual({ updated: true, name: "GitHub" });
    const items = await c.list("github");
    expect(items).toHaveLength(1);
    expect(await c.secret(items[0]!.id, "password")).toBe("changed");
    expect(await c.secret(items[0]!.id, "totp")).toMatch(/^\d{6}$/);
    const session = await VaultSession.unlock(storage, PASSWORD);
    expect((await session.get(items[0]!.id))!.secretHistory[0]).toMatchObject({ value: SECRET });
    c.lock();
    expect(await c.saveAction(page, "octo", "x")).toBeNull();
    await expect(c.saveLogin(page, "octo", "x")).rejects.toThrow(/locked/);
  });

  it("fills only on the Login's own site", async () => {
    const storage = new MemoryStorage();
    const c = make(storage);
    await c.signIn(url, EMAIL, PASSWORD);
    const [github] = await c.list("github");
    await expect(c.credentialsFor(github!.id, "https://github.com/login")).resolves.toEqual({
      username: "octo",
      password: SECRET,
    });
    await expect(c.credentialsFor(github!.id, "https://github.com.evil.net/login")).rejects.toThrow(/won't fill/);
    await expect(c.credentialsFor(github!.id, "http://github.com/login")).rejects.toThrow(/won't fill/);
  });

  it("signing out erases this browser's copy", async () => {
    const storage = new MemoryStorage();
    const c = make(storage);
    await c.signIn(url, EMAIL, PASSWORD);
    expect((await c.signOut()).phase).toBe("signedOut");
    expect(await storage.load()).toBeNull();
  });
});
