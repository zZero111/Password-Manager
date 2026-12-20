import type { FieldKind } from "../shared/fields";

/** Where a suggestion box was opened: which tab, and the page address the browser reported. */
export interface InlineContext {
  tabId: number;
  url: string;
  field: FieldKind;
}

interface Entry extends InlineContext {
  openedAt: number;
}

const TTL_MS = 5 * 60_000;

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * One-time tokens for suggestion boxes. The content script gets a token when a
 * box opens; the box (an extension page in an iframe) must present it, from the
 * same tab, to list or fill. The page itself never sees the token. A tab has at
 * most one open box; tokens expire after a few minutes.
 */
export class InlineSessions {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly now: () => number = Date.now) {}

  open(ctx: InlineContext): string {
    this.closeTab(ctx.tabId);
    const token = randomToken();
    this.entries.set(token, { ...ctx, openedAt: this.now() });
    return token;
  }

  /** The box's context, if `token` is current and was opened in `tabId`. */
  get(token: string, tabId: number | undefined): InlineContext | null {
    const e = this.entries.get(token);
    if (!e) return null;
    if (this.now() - e.openedAt > TTL_MS) {
      this.entries.delete(token);
      return null;
    }
    if (e.tabId !== tabId) return null;
    return { tabId: e.tabId, url: e.url, field: e.field };
  }

  close(token: string): void {
    this.entries.delete(token);
  }

  closeTab(tabId: number): void {
    for (const [t, e] of this.entries) if (e.tabId === tabId) this.entries.delete(t);
  }

  /** Forget everything (on lock). */
  clear(): void {
    this.entries.clear();
  }
}
