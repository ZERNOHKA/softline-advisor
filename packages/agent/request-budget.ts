import { setTimeout as sleep } from "node:timers/promises";

export class RequestSlots {
  private active = 0;
  private queue: { grant: () => void }[] = [];
  constructor(private limit: number) {}
  async acquire(signal: AbortSignal) {
    if (signal.aborted) return false;
    if (this.active < this.limit) {
      this.active++;
      return true;
    }
    if (this.queue.length >= 32) return false;
    return new Promise<boolean>((resolve) => {
      const entry = {
        grant: () => {
          signal.removeEventListener("abort", cancel);
          resolve(true);
        },
      };
      const cancel = () => {
        const index = this.queue.indexOf(entry);
        if (index >= 0) this.queue.splice(index, 1);
        resolve(false);
      };
      signal.addEventListener("abort", cancel, { once: true });
      this.queue.push(entry);
    });
  }
  release() {
    const next = this.queue.shift();
    if (next) next.grant();
    else this.active--;
  }
}
export function retryAfter(value: string | null) {
  if (!value) return 0;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - Date.now()) : 0;
}
export async function waitForRetry(delay: number, signal: AbortSignal) {
  try {
    await sleep(delay, undefined, { signal });
    return true;
  } catch {
    return false;
  }
}
