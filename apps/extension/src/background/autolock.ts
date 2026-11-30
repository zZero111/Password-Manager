/**
 * Auto-lock after a period without use (a timeout of 0 means never). Activity is anything the popup does
 * while the vault is unlocked. Besides the timer, `expired()` is checked before
 * every request, so a timer delayed by the computer sleeping can't keep the
 * vault open.
 */
export class AutoLock {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private lastActivity = 0;
  private running = false;

  constructor(
    private timeoutMs: number,
    private readonly onExpire: () => void,
    private readonly now: () => number = Date.now,
  ) {}

  get timeout() {
    return this.timeoutMs;
  }

  /** Start counting from now (on unlock). */
  start(): void {
    this.running = true;
    this.touch();
  }

  /** Record activity: the countdown starts over. */
  touch(): void {
    if (!this.running) return;
    this.lastActivity = this.now();
    clearTimeout(this.timer);
    if (this.timeoutMs > 0) this.timer = setTimeout(() => this.fire(), this.timeoutMs);
  }

  stop(): void {
    this.running = false;
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  setTimeoutMs(ms: number): void {
    this.timeoutMs = ms;
    if (this.running) {
      clearTimeout(this.timer);
      this.timer = undefined;
      if (ms <= 0) return;
      const left = Math.max(0, this.lastActivity + ms - this.now());
      this.timer = setTimeout(() => this.fire(), left);
    }
  }

  expired(): boolean {
    return this.running && this.timeoutMs > 0 && this.now() - this.lastActivity >= this.timeoutMs;
  }

  private fire(): void {
    if (!this.running) return;
    // A timer can fire early relative to a clock that jumped; recheck.
    if (!this.expired()) {
      this.setTimeoutMs(this.timeoutMs);
      return;
    }
    this.stop();
    this.onExpire();
  }
}
