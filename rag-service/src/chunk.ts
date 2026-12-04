/**
 * Chunk văn bản (ưu tiên markdown) để embed.
 *
 * Chiến lược: cắt theo heading markdown (dòng bắt đầu bằng #), mỗi section mang
 * theo "đường dẫn heading" làm ngữ cảnh; section dài thì cắt tiếp bằng cửa sổ
 * trượt theo ký tự có overlap. Char-based (xấp xỉ token) — đủ tốt, không cần
 * tokenizer; bge-m3 chịu được chunk cỡ này.
 */

export interface ChunkOptions {
  maxChars?: number;
  overlapChars?: number;
}

export interface Chunk {
  index: number;
  text: string;
  /** Đường dẫn heading dẫn tới chunk, ví dụ "Cài đặt > Windows". */
  heading: string;
}

const DEFAULT_MAX = 1500;
const DEFAULT_OVERLAP = 200;

function headingLevel(line: string): number | null {
  const m = /^(#{1,6})\s+/.exec(line);
  return m ? m[1]!.length : null;
}

function slidingWindows(text: string, maxChars: number, overlapChars: number): string[] {
  const clean = text.trim();
  if (clean.length <= maxChars) return clean ? [clean] : [];
  const step = Math.max(1, maxChars - overlapChars);
  const out: string[] = [];
  for (let start = 0; start < clean.length; start += step) {
    const piece = clean.slice(start, start + maxChars).trim();
    if (piece) out.push(piece);
    if (start + maxChars >= clean.length) break;
  }
  return out;
}

export function chunkMarkdown(body: string, title?: string, opts: ChunkOptions = {}): Chunk[] {
  const maxChars = opts.maxChars ?? DEFAULT_MAX;
  const overlapChars = opts.overlapChars ?? DEFAULT_OVERLAP;
  const lines = (body ?? "").replace(/\r\n/g, "\n").split("\n");

  // Gom thành các section theo heading, giữ ngăn xếp heading để dựng đường dẫn.
  interface Section { heading: string; lines: string[]; }
  const sections: Section[] = [];
  const headingStack: { level: number; text: string }[] = [];
  let current: Section = { heading: title ?? "", lines: [] };

  const pathString = () => headingStack.map((h) => h.text).join(" > ");

  for (const line of lines) {
    const lvl = headingLevel(line);
    if (lvl !== null) {
      if (current.lines.some((l) => l.trim())) sections.push(current);
      while (headingStack.length && headingStack[headingStack.length - 1]!.level >= lvl) headingStack.pop();
      headingStack.push({ level: lvl, text: line.replace(/^#{1,6}\s+/, "").trim() });
      current = { heading: pathString(), lines: [] };
    } else {
      current.lines.push(line);
    }
  }
  if (current.lines.some((l) => l.trim())) sections.push(current);

  // Nếu không có section nào (body rỗng), trả rỗng.
  const chunks: Chunk[] = [];
  let idx = 0;
  const titlePrefix = title ? `${title}\n` : "";
  for (const section of sections) {
    const sectionText = section.lines.join("\n").trim();
    if (!sectionText) continue;
    const headingCtx = section.heading ? `${section.heading}\n` : "";
    for (const piece of slidingWindows(sectionText, maxChars, overlapChars)) {
      // Nhúng ngữ cảnh (title + heading path) vào text đem embed để tăng độ liên quan.
      const text = `${titlePrefix}${headingCtx}${piece}`.trim();
      chunks.push({ index: idx++, text, heading: section.heading });
    }
  }
  return chunks;
}
