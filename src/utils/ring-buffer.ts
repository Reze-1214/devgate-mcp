/**
 * Fixed-capacity circular buffer storing the most recent lines in constant memory.
 */
export class RingBuffer {
  readonly capacity: number;
  private buffer: Array<string | undefined>;
  private head = 0;
  private count = 0;

  constructor(capacity: number) {
    if (!Number.isInteger(capacity) || capacity < 0) {
      throw new RangeError(`RingBuffer capacity must be a non-negative integer, got ${capacity}`);
    }
    this.capacity = capacity;
    this.buffer = new Array<string | undefined>(capacity);
  }

  get size(): number {
    return this.count;
  }

  push(line: string): void {
    if (this.capacity === 0) return;

    if (this.count < this.capacity) {
      const idx = (this.head + this.count) % this.capacity;
      this.buffer[idx] = line;
      this.count += 1;
      return;
    }

    this.buffer[this.head] = line;
    this.head = (this.head + 1) % this.capacity;
  }

  pushLines(lines: readonly string[]): void {
    for (const line of lines) {
      this.push(line);
    }
  }

  toArray(): string[] {
    const result: string[] = [];
    for (let i = 0; i < this.count; i += 1) {
      const idx = (this.head + i) % this.capacity;
      const item = this.buffer[idx];
      if (item !== undefined) {
        result.push(item);
      }
    }
    return result;
  }

  clear(): void {
    this.head = 0;
    this.count = 0;
    this.buffer.fill(undefined);
  }
}
