import { pageSite, siteLabel } from "./match";

/** A login the person just submitted on a page, waiting for them to save it or not. */
export interface Capture {
  token: string;
  tabId: number;
  url: string;
  username: string;
  password: string;
  /** From a sign-up or password change, not a sign-in. */
  isNew: boolean;
}

interface Held extends Capture {
  at: number;
}

const TTL_MS = 5 * 60_000;

function randomToken(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
}

function siteOf(url: string): string {
  const s = pageSite(url);
  return s ? siteLabel(s) : "";
}

/**
 * Submitted logins waiting for an answer to "Save?". In memory only, at most
 * one per tab, forgotten after a few minutes, on lock, and when the tab closes.
 */
export class SaveCaptures {
  private readonly held = new Map<number, Held>();
  /** Username typed on an earlier step of a two-step sign-in. */
  private readonly usernames = new Map<number, { site: string; username: string; at: number }>();
  /** Site + username the person said "Not now" to, until the background ends. */
  private readonly dismissed = new Set<string>();

  constructor(private readonly now: () => number = Date.now) {}

  rememberUsername(tabId: number, url: string, username: string): void {
    this.usernames.set(tabId, { site: siteOf(url), username, at: this.now() });
  }

  hold(c: Omit<Capture, "token">): Capture | null {
    let { username } = c;
    if (!username) {
      const step = this.usernames.get(c.tabId);
      if (step && step.site === siteOf(c.url) && this.now() - step.at <= TTL_MS) username = step.username;
    }
    // A new password is worth asking about again.
    if (!c.isNew && this.dismissed.has(this.key(c.url, username))) return null;
    const old = this.forTab(c.tabId);
    // The same submission seen twice (button click, then form submit).
    if (old && old.url === c.url && old.username === username && old.password === c.password) return old;
    const entry: Held = { ...c, username, token: randomToken(), at: this.now() };
    this.held.set(c.tabId, entry);
    return entry;
  }

  forTab(tabId: number): Capture | null {
    const e = this.held.get(tabId);
    if (!e) return null;
    if (this.now() - e.at > TTL_MS) {
      this.held.delete(tabId);
      return null;
    }
    return e;
  }

  /** The capture, if `token` is current and belongs to `tabId`. */
  get(token: string, tabId: number | undefined): Capture | null {
    const c = tabId === undefined ? null : this.forTab(tabId);
    return c?.token === token ? c : null;
  }

  drop(tabId: number): void {
    this.held.delete(tabId);
  }

  dismiss(c: Capture): void {
    this.dismissed.add(this.key(c.url, c.username));
    this.held.delete(c.tabId);
  }

  closeTab(tabId: number): void {
    this.held.delete(tabId);
    this.usernames.delete(tabId);
  }

  /** Forget every password (on lock). */
  clear(): void {
    this.held.clear();
    this.usernames.clear();
  }

  private key(url: string, username: string): string {
    return `${siteOf(url)}\n${username.toLowerCase()}`;
  }
}
