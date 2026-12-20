// Messages to the background. The background checks who sent each one:
// `Request` only from the popup, `MenuRequest` only from the suggestion box
// page, `ContentRequest` only from Keyhold's own content script in a tab's top
// frame. Web pages can't send any of them.

import type { FieldKind } from "./fields";

export type Phase = "signedOut" | "locked" | "unlocked";

export interface Status {
  phase: Phase;
  email?: string;
  serverUrl?: string;
  autoLockMinutes: number;
  /** Changes saved here that haven't reached the Server yet. */
  pending?: number;
  /** The Server no longer accepts this Device; sign in again to sync. */
  disconnected?: boolean;
  /** One-off explanation shown on the next screen (e.g. why the vault was erased). */
  notice?: string;
  /** Suggesting and saving logins on websites is on (setting on and site access granted). */
  inlineMenu?: boolean;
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
  | { type: "setAutoLock"; minutes: number }
  | { type: "setInlineMenu"; enabled: boolean };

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
  setInlineMenu: Status;
}

// ── Suggestion box ("inline menu") ───────────────────────────────────────

/** From the content script. */
export type ContentRequest =
  /** A login field was focused or clicked. */
  | { type: "inlineOpen"; field: FieldKind }
  /** A form with a password was submitted. */
  | { type: "saveCapture"; username: string; password: string; isNew: boolean }
  /** The username step of a two-step sign-in was submitted. */
  | { type: "saveUsername"; username: string }
  /** Is a submitted login waiting in this tab? */
  | { type: "savePending" }
  /** The login seems to have worked: should "Save?" be shown? */
  | { type: "savePrompt" };

export interface ContentResponses {
  inlineOpen: InlineOpenReply;
  saveCapture: { held: boolean };
  saveUsername: null;
  savePending: { pending: boolean };
  savePrompt: { show: false } | { show: true; token: string };
}

export type InlineOpenReply = { show: false } | { show: true; token: string; locked: boolean; rows: number };

export interface InlineItem {
  id: string;
  name: string;
  username: string;
}

/** What saving a submitted login would do. */
export type SaveAction = { action: "new" } | { action: "update"; name: string } | { action: "none" };

/** From the suggestion box and "Save?" pages (extension pages in an iframe). */
export type MenuRequest =
  | { type: "inlineList"; token: string }
  | { type: "inlineFill"; token: string; id: string }
  | { type: "saveInfo"; token: string }
  | { type: "saveConfirm"; token: string; username: string }
  | { type: "saveDismiss"; token: string };

export interface MenuResponses {
  inlineList: { locked: true } | { locked: false; items: InlineItem[]; site: string };
  inlineFill: FillResult;
  saveInfo: { locked: true; site: string } | ({ locked: false; site: string; username: string } & SaveAction);
  saveConfirm: { updated: boolean; name: string };
  saveDismiss: null;
}

/** From the background to the content script. */
export type ToContent =
  | { type: "inlineDoFill"; token: string; origin: string; username: string; password: string }
  | { type: "inlineClose" }
  | { type: "saveClose" };

/** Most suggestions shown in one box. */
export const INLINE_MAX_ROWS = 5;

export type Reply<T> = { ok: true; value: T } | { ok: false; error: string };

/** Minutes without use before locking; 0 = Never (stays unlocked until the browser closes). */
export const AUTO_LOCK_CHOICES = [1, 5, 15, 30, 60, 0] as const;
export const AUTO_LOCK_NEVER = 0;
export const DEFAULT_AUTO_LOCK_MINUTES = 15;
