/**
 * A cover letter as a one-page PDF, made here: the chat AI writes only the letter's text, and the user's name and
 * contact line are added on this side, so they never go to it.
 */
import type { ResumeFile } from './types.ts';

/** Widths of Times-Roman, one of the fonts every PDF reader has, for the characters from space to ~ (1/1000 of the size). */
const WIDTHS = (
  '250 333 408 500 500 833 778 180 333 333 500 564 250 333 250 278 500 500 500 500 500 500 500 500 500 500 278 278 564 564 564 444 ' +
  '921 722 667 667 722 611 556 722 722 333 389 722 611 889 722 722 556 722 667 556 611 722 722 944 722 722 611 333 278 333 469 500 ' +
  '333 444 500 444 500 444 333 500 500 278 278 500 278 778 500 500 500 500 333 389 278 500 500 722 500 500 444 480 200 480 541'
).split(' ').map(Number);
/** The characters Windows' own code page has between 128 and 159. */
const CP1252 = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';

/** One byte per character, as the font's encoding wants; what it does not have becomes a plain letter or "?". */
function toBytes(s: string): number[] {
  return [...s].map((ch) => {
    const c = ch.codePointAt(0)!;
    if (c < 128 || (c >= 160 && c < 256)) return c;
    const win = CP1252.indexOf(ch);
    if (win >= 0) return 128 + win;
    const plain = ch.normalize('NFD').codePointAt(0)!;
    return plain < 128 ? plain : 63;
  });
}
const widthOf = (s: string, size: number): number => (toBytes(s).reduce((n, c) => n + (WIDTHS[c - 32] ?? 500), 0) * size) / 1000;

function wrap(text: string, size: number, max: number): string[] {
  const out: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (line && widthOf(next, size) > max) {
      out.push(line);
      line = word;
    } else line = next;
  }
  if (line) out.push(line);
  return out;
}

export interface LetterHead {
  name: string;
  /** City, phone and email on one line. */
  contact: string;
  date: string;
}

/** The file, or null if the text does not fit on one page. */
export function letterPdf(body: string, head: LetterHead, fileName: string): ResumeFile | null {
  const [W, H, MARGIN] = [612, 792, 72];
  const paragraphs = body.replace(/\r/g, '').split(/\n\s*\n|\n/).map((p) => p.trim()).filter(Boolean);
  // The sign-off is added below, whether or not the text has one.
  while (paragraphs.length > 1 && (paragraphs.at(-1) === head.name || /^(sincerely|best( regards)?|(kind |warm )?regards|respectfully|thank you),?$/i.test(paragraphs.at(-1)!))) paragraphs.pop();
  const blocks = [[head.name, head.contact].filter(Boolean), [head.date], ...paragraphs.map((p) => [p]), ['Sincerely,'], [head.name]];
  for (const size of [12, 11.5, 11, 10.5, 10]) {
    const lead = size * 1.2;
    const ops: string[] = [];
    let y = H - MARGIN - size;
    for (const block of blocks) {
      for (const line of block.flatMap((l) => wrap(l, size, W - 2 * MARGIN))) {
        const text = toBytes(line).map((c) => (c < 32 || c > 126 || c === 40 || c === 41 || c === 92 ? `\\${c.toString(8).padStart(3, '0')}` : String.fromCharCode(c))).join('');
        ops.push(`BT /F1 ${size} Tf ${MARGIN} ${y.toFixed(1)} Td (${text}) Tj ET`);
        y -= lead;
      }
      y -= lead * 0.8;
    }
    if (y < MARGIN - lead) continue;
    const stream = ops.join('\n');
    const objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>`,
      '<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman /Encoding /WinAnsiEncoding >>',
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    ];
    let pdf = '%PDF-1.4\n';
    const at = objects.map((o, i) => {
      const start = pdf.length;
      pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
      return start;
    });
    const xref = pdf.length;
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}`;
    pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return { name: fileName, type: 'application/pdf', data: btoa(pdf) }; // everything in it is plain ASCII
  }
  return null;
}
