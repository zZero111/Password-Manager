// Messages between the popup and the background. Only the popup may send them
// (the background checks the sender); content scripts and web pages cannot.

export type Phase = "signedOut" | "locked" | "unlocked";

export interface Status {
  phase: Phase;
  email?: string;
  serverUrl?: string;
  autoLockMinutes: number;
  /** Unsynced local changes (always 0 for now: the extension does not edit Items). */
  pending?: number;
  /** The Server no longer accepts this Device; sign in again to sync. */
  disconnected?: boolean;
  /** One-off explanation shown on the next screen (e.g. why the vault was erased). */
  notice?: string;
}

export interface ItemSummary {
  id: string;
  name: string;
  username: string;
  hasPassword: boolean;
  hasTotp: boolean;
  favorite: boolean;
  /** One of the Item's websites matches the page the popup was opened on. */
  matchesPage: boolean;
  /** First website, for display. */
  uri?: string;
}

export type SecretField = "username" | "password" | "totp";

export type Request =
  | { type: "status" }
  | { type: "signIn"; serverUrl: string; email: string; password: string }
  | { type: "unlock"; password: string }
  | { type: "lock" }
  | { type: "signOut" }
  | { type: "list"; query: string; tabId?: number }
  | { type: "secret"; id: string; field: SecretField }
  | { type: "fill"; id: string; tabId: number }
  | { type: "setAutoLock"; minutes: number };

export interface FillResult {
  filledUsername: boolean;
  filledPassword: boolean;
}

export interface Responses {
  status: Status;
  signIn: Status;
  unlock: Status;
  lock: Status;
  signOut: Status;
  list: { items: ItemSummary[]; pageSite: string | null };
  secret: { value: string };
  fill: FillResult;
  setAutoLock: Status;
}

export type Reply<T> = { ok: true; value: T } | { ok: false; error: string };

/** Minutes without use before locking; 0 = Never (stays unlocked until the browser closes). */
export const AUTO_LOCK_CHOICES = [1, 5, 15, 30, 60, 0] as const;
export const AUTO_LOCK_NEVER = 0;
export const DEFAULT_AUTO_LOCK_MINUTES = 15;
