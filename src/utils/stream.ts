import { stripAnsi } from "./ansi";
import type { WritableLog } from "./paths";
import type { RingBuffer } from "./ring-buffer";

export async function pumpStreamToRingBuffer(
  stream: ReadableStream<Uint8Array>,
  ringBuffer: RingBuffer,
  writer?: WritableLog,
): Promise<void> {
  const reader = stream.getReader();
  const decoder = new TextDecoder("utf-8");
  let remainder = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      const text = decoder.decode(value, { stream: true });
      if (text.length === 0) continue;

      writer?.write(text);
      remainder += text;
      const lines = remainder.split(/\r?\n/);
      remainder = lines.pop() ?? "";
      for (const line of lines) {
        ringBuffer.push(stripAnsi(line));
      }
    }

    const tail = decoder.decode();
    const finalLine = remainder + tail;
    if (finalLine.length > 0) {
      if (tail.length > 0) writer?.write(tail);
      ringBuffer.push(stripAnsi(finalLine));
    }
  } finally {
    reader.releaseLock();
  }
}
