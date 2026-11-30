// Instagram caps one DM at 1000 BYTES of UTF-8, not characters. Cyrillic and
// the Uzbek ʻ take 2 bytes each, so a 700-character Russian reply already
// overflows. Split on paragraph, then sentence, then word, then grapheme
// boundaries, and never cut inside a grapheme (an emoji or a combined letter).

export const MAX_MESSAGE_BYTES = 1000;
export const MAX_PARTS = 3;
const ELLIPSIS = "…";

const encoder = new TextEncoder();
export const byteLength = (text: string) => encoder.encode(text).length;

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const sentences = new Intl.Segmenter(undefined, { granularity: "sentence" });

/** Longest grapheme-safe prefix of `text` that fits `limit` bytes. */
function cutToBytes(text: string, limit: number): string {
  let out = "";
  let size = 0;
  for (const { segment } of graphemes.segment(text)) {
    const next = byteLength(segment);
    if (size + next > limit) break;
    out += segment;
    size += next;
  }
  return out;
}

/** Break text into pieces that each fit `limit`, using the coarsest boundary available. */
function pieces(text: string, limit: number): string[] {
  if (byteLength(text) <= limit) return [text];

  const paragraphs = text.split(/\n{2,}/);
  if (paragraphs.length > 1) return paragraphs.flatMap((p) => pieces(p, limit));

  const sentenceList = [...sentences.segment(text)].map((s) => s.segment);
  if (sentenceList.length > 1) return sentenceList.flatMap((s) => pieces(s, limit));

  const words = text.split(/(?<=\s)/);
  if (words.length > 1) return words.flatMap((w) => pieces(w, limit));

  const out: string[] = [];
  let rest = text;
  while (rest) {
    const head = cutToBytes(rest, limit);
    if (!head) break;
    out.push(head);
    rest = rest.slice(head.length);
  }
  return out;
}

/**
 * Split a reply into at most MAX_PARTS messages of at most `limit` bytes.
 * Pieces are packed greedily; paragraphs keep their blank line when packed
 * together. Text that still does not fit is dropped and the last message ends
 * with "…" so the reader can see it was cut.
 */
export function splitMessage(
  text: string,
  { limit = MAX_MESSAGE_BYTES, maxParts = MAX_PARTS } = {}
): string[] {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];

  const parts: string[] = [];
  let current = "";
  const paragraphs = normalized.split(/\n{2,}/);

  for (let p = 0; p < paragraphs.length; p++) {
    const units = pieces(paragraphs[p], limit);
    for (let u = 0; u < units.length; u++) {
      const joiner = !current ? "" : u === 0 ? "\n\n" : "";
      const candidate = current + joiner + units[u];
      if (byteLength(candidate) <= limit) {
        current = candidate;
      } else {
        parts.push(current.trim());
        current = units[u].trimStart();
      }
    }
  }
  if (current.trim()) parts.push(current.trim());

  const kept = parts.filter(Boolean);
  if (kept.length <= maxParts) return kept;

  const result = kept.slice(0, maxParts);
  const last = result[maxParts - 1];
  const room = limit - byteLength(ELLIPSIS);
  const trimmed = byteLength(last) <= room ? last : cutToBytes(last, room);
  result[maxParts - 1] = trimmed.trimEnd() + ELLIPSIS;
  return result;
}
