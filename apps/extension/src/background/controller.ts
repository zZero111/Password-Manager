import {
  DeviceErasedError,
  DisconnectedError,
  type FetchFn,
  NetworkError,
  type VaultItem,
  type VaultStorage,
  VaultSession,
  WrongPasswordError,
  newItemData,
  parseTotp,
  totpCode,
} from "@pm/core";
import type { InlineItem, ItemSummary, SaveAction, SecretField, Status } from "../shared/messages";
import { DEFAULT_AUTO_LOCK_MINUTES } from "../shared/messages";
import { AutoLock } from "./autolock";
import { itemMatchesPage, pageSite, siteLabel } from "./match";

export interface ControllerOptions {
  storage: VaultStorage;
  deviceName: string;
  fetch?: FetchFn;
  autoLockMinutes?: number;
  /** Told whenever the vault becomes unlocked or locked. */
  onUnlockedChange?: (unlocked: boolean) => void;
  now?: () => number;
}

/** How long unlocking waits for the first sync before showing the cached vault. */
const UNLOCK_SYNC_WAIT_MS = 5_000;
const SYNC_INTERVAL_MS = 60_000;
const CHECK_DEVICE_INTERVAL_MS = 3 * 60_000;

const SIGNED_OUT_NOTICE = "This device was signed out from another device, so its copy of the vault was erased.";

/**
 * The extension's state, held in the background context only. The vault key
 * lives inside `session` (a non-extractable WebCrypto key) and decrypted Items
 * only in its in-memory cache; `storage` gets exactly what the desktop app
 * stores: the encrypted vault and the login token. When the background is
 * suspended this object is gone with it, so the vault is Locked.
 */
export class Controller {
  private session: VaultSession | null = null;
  private readonly autoLock: AutoLock;
  private lastSync = 0;
  private lastDeviceCheck = Number.NEGATIVE_INFINITY;
  private notice: string | undefined;
  private readonly now: () => number;

  constructor(private readonly opts: ControllerOptions) {
    this.now = opts.now ?? Date.now;
    this.autoLock = new AutoLock(
      (opts.autoLockMinutes ?? DEFAULT_AUTO_LOCK_MINUTES) * 60_000,
      () => this.lock(),
      this.now,
    );
  }

  get unlocked(): boolean {
    return this.current() !== null;
  }

  get autoLockMinutes(): number {
    return Math.round(this.autoLock.timeout / 60_000);
  }

  setAutoLockMinutes(minutes: number): void {
    this.autoLock.setTimeoutMs(minutes * 60_000);
    this.current();
  }

  async status(): Promise<Status> {
    const autoLockMinutes = this.autoLockMinutes;
    const session = this.current();
    if (session) {
      return {
        phase: "unlocked",
        email: session.email,
        serverUrl: session.serverUrl,
        autoLockMinutes,
        pending: session.pendingCount,
        disconnected: !session.signedIn,
        notice: this.takeNotice(),
      };
    }
    const stored = await this.opts.storage.load();
    if (!stored) return { phase: "signedOut", autoLockMinutes, notice: this.takeNotice() };
    this.checkDeviceSoon();
    return {
      phase: "locked",
      email: stored.email,
      serverUrl: stored.serverUrl,
      autoLockMinutes,
      pending: Object.keys(stored.pending).length,
      disconnected: stored.token === null,
      notice: this.takeNotice(),
    };
  }

  /** Sign in on this Device: downloads the vault and leaves it unlocked. */
  async signIn(serverUrl: string, email: string, password: string): Promise<Status> {
    this.lock();
    this.session = await VaultSession.login({
      serverUrl,
      email,
      password,
      deviceName: this.opts.deviceName,
      storage: this.opts.storage,
      fetch: this.opts.fetch,
    });
    this.lastSync = this.now();
    this.onUnlocked();
    return this.status();
  }

  /** Unlock the stored vault with the Master password. Works offline. */
  async unlock(password: string): Promise<Status> {
    this.lock();
    const session = await VaultSession.unlock(this.opts.storage, password, this.opts.fetch);
    if (!session.signedIn) {
      // Disconnected (e.g. Master password changed elsewhere): try for a new token.
      await session.reauthenticate(password).catch(() => {});
    }
    this.session = session;
    this.onUnlocked();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      this.syncNow(),
      new Promise((r) => {
        timer = setTimeout(r, UNLOCK_SYNC_WAIT_MS);
      }),
    ]);
    clearTimeout(timer);
    return this.status();
  }

  lock(): void {
    const was = this.session !== null;
    this.session?.lock();
    this.session = null;
    this.autoLock.stop();
    if (was) this.opts.onUnlockedChange?.(false);
  }

  /** Sign out: tell the Server and erase this Device's copy of the vault. */
  async signOut(): Promise<Status> {
    const session = this.current();
    if (session) {
      await session.logout();
      this.lock();
    } else {
      this.lock();
      await this.opts.storage.clear();
    }
    return this.status();
  }

  /** Logins outside the Trash matching `query`; those for the page come first. */
  async list(query: string, pageUrl?: string): Promise<ItemSummary[]> {
    const session = this.require();
    this.syncSoon();
    const { items } = await session.list();
    const q = query.trim().toLowerCase();
    const out: ItemSummary[] = [];
    for (const item of items) {
      if (item.type !== "login" || !item.login) continue;
      const { username, password, totp, uris } = item.login;
      if (q && ![item.name, username, ...uris].some((s) => s.toLowerCase().includes(q))) continue;
      out.push({
        id: item.id,
        name: item.name,
        username,
        hasPassword: password !== "",
        hasTotp: totp.trim() !== "",
        favorite: item.favorite,
        matchesPage: itemMatchesPage(uris, pageUrl),
        uri: uris[0],
      });
    }
    out.sort(
      (a, b) =>
        Number(b.matchesPage) - Number(a.matchesPage) ||
        Number(b.favorite) - Number(a.favorite) ||
        a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
    );
    return out;
  }

  async secret(id: string, field: SecretField): Promise<string> {
    const login = (await this.login(id)).login!;
    if (field === "username") return login.username;
    if (field === "password") return login.password;
    if (!login.totp.trim()) throw new Error("This Login has no authenticator key");
    return (await totpCode(parseTotp(login.totp))).code;
  }

  /**
   * The username and password to fill into `pageUrl`. Refuses unless one of
   * the Login's websites has the page's registrable domain.
   */
  async credentialsFor(id: string, pageUrl: string): Promise<{ username: string; password: string }> {
    const login = (await this.login(id)).login!;
    if (!itemMatchesPage(login.uris, pageUrl)) {
      throw new Error("This Login isn't saved for this website, so Keyhold won't fill it here.");
    }
    return { username: login.username, password: login.password };
  }

  /**
   * What the suggestion box offers on `pageUrl`: only Logins saved for that
   * site, and no secrets (names and usernames). Null while Locked.
   */
  async inlineSuggestions(pageUrl: string): Promise<InlineItem[] | null> {
    if (!this.current()) return null;
    const items = await this.list("", pageUrl);
    return items
      .filter((i) => i.matchesPage && (i.hasPassword || i.username))
      .map(({ id, name, username }) => ({ id, name, username }));
  }

  /** What saving a login submitted on `pageUrl` would do. Null while Locked. */
  async saveAction(pageUrl: string, username: string, password: string): Promise<SaveAction | null> {
    if (!this.current()) return null;
    const found = await this.findSaved(pageUrl, username, password);
    if (found === "same") return { action: "none" };
    return found ? { action: "update", name: found.name } : { action: "new" };
  }

  /**
   * Save a login submitted on `pageUrl`: a new Login, or a new password for the
   * one with that username (the old password stays in its Secret history).
   */
  async saveLogin(pageUrl: string, username: string, password: string): Promise<{ updated: boolean; name: string }> {
    const session = this.require();
    const site = pageSite(pageUrl);
    if (!site) throw new Error("Keyhold can't save logins for this page.");
    const found = await this.findSaved(pageUrl, username, password);
    if (found === "same") return { updated: true, name: siteLabel(site) };
    let name: string;
    if (found) {
      name = found.name;
      await session.save({ ...found, login: { ...found.login!, password } }, found.id);
    } else {
      name = siteLabel(site);
      const data = newItemData("login");
      data.name = name;
      data.login = { username: username.trim(), password, totp: "", uris: [new URL(pageUrl).origin] };
      await session.save(data);
    }
    // Saved on this Device either way; if the Server can't be reached it syncs later.
    void this.syncNow();
    return { updated: found !== null, name };
  }

  // ── internals ──────────────────────────────────────────────────────

  /**
   * The page's saved Login this submission belongs to: "same" if its password is
   * already saved, the Login if the password differs, null if it's a new one.
   */
  private async findSaved(pageUrl: string, username: string, password: string): Promise<VaultItem | "same" | null> {
    const { items } = await this.require().list();
    const here = items.filter((i) => i.type === "login" && i.login && itemMatchesPage(i.login.uris, pageUrl));
    const u = username.trim().toLowerCase();
    // Without a username (a change-password form), only an unambiguous Login can be meant.
    const mine = u ? here.filter((i) => i.login!.username.trim().toLowerCase() === u) : here;
    if (mine.some((i) => i.login!.password === password)) return "same";
    return (u || mine.length === 1 ? mine[0] : null) ?? null;
  }

  private async login(id: string): Promise<VaultItem> {
    const item = await this.require().get(id);
    if (!item || item.trashedAt || item.type !== "login" || !item.login) throw new Error("Login not found");
    return item;
  }

  /** The unlocked session, after enforcing auto-lock; null if Locked. */
  private current(): VaultSession | null {
    if (this.session && (this.autoLock.expired() || this.session.locked)) this.lock();
    return this.session;
  }

  /** The unlocked session; counts as activity. Throws if Locked. */
  private require(): VaultSession {
    const session = this.current();
    if (!session) throw new Error("Keyhold is locked");
    this.autoLock.touch();
    return session;
  }

  private onUnlocked(): void {
    this.autoLock.start();
    this.opts.onUnlockedChange?.(true);
  }

  private takeNotice(): string | undefined {
    const n = this.notice;
    this.notice = undefined;
    return n;
  }

  private syncSoon(): void {
    if (this.now() - this.lastSync >= SYNC_INTERVAL_MS) void this.syncNow();
  }

  private async syncNow(): Promise<void> {
    const session = this.session;
    if (!session || !session.signedIn) return;
    this.lastSync = this.now();
    try {
      await session.sync();
    } catch (e) {
      if (e instanceof DeviceErasedError) {
        this.notice = SIGNED_OUT_NOTICE;
        if (this.session === session) this.lock();
      } else if (!(e instanceof NetworkError || e instanceof DisconnectedError)) {
        console.warn("Keyhold sync failed", e);
      }
    }
  }

  /** While Locked, ask the Server now and then whether this Device was Signed out. */
  private checkDeviceSoon(): void {
    if (this.now() - this.lastDeviceCheck < CHECK_DEVICE_INTERVAL_MS) return;
    this.lastDeviceCheck = this.now();
    void VaultSession.checkDevice(this.opts.storage, this.opts.fetch)
      .then((outcome) => {
        if (outcome === "signedOut") this.notice = SIGNED_OUT_NOTICE;
        else if (outcome === "offlineErased") {
          this.notice = "This device's copy of the vault was erased because it couldn't reach the server for too long.";
        }
      })
      .catch(() => {});
  }
}

/** A message the person can act on, for an error from signing in or unlocking. */
export function describeError(e: unknown): string {
  if (e instanceof WrongPasswordError) return "Wrong master password.";
  if (e instanceof NetworkError) {
    return "Couldn't reach the server. Check the address, and that Tailscale (or your network) is connected.";
  }
  if (e instanceof Error) return e.message;
  return String(e);
}
