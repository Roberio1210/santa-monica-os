import { longDate, valueLabel } from "./messages";
import type { Booking } from "./types";

/**
 * PDF de confirmação, uma página, sem dependência externa — mesmo desenho aprovado pelo gestor no
 * painel (27/12/2026). Usa as fontes padrão do PDF (Helvetica) em WinAnsi.
 */
const W = 420;
const H = 640;

// Larguras AFM da Helvetica / Helvetica-Bold, do código 32 ao 126 (milésimos do corpo).
const REGULAR = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
const BOLD = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];
const WIN_ANSI: Record<string, number> = { "•": 0x95, "–": 0x96, "—": 0x97, "“": 0x93, "”": 0x94, "‘": 0x91, "’": 0x92, "…": 0x85, "€": 0x80 };

/** Só o que a fonte sabe desenhar: emoji e afins saem do texto, nunca viram símbolo quebrado. */
function encode(text: string): string {
  let out = "";
  for (const ch of text.normalize("NFC")) {
    const code = WIN_ANSI[ch] ?? ch.codePointAt(0)!;
    if (code < 32 || code > 255 || code === 127) continue;
    if (code >= 128 && code < 160 && !(ch in WIN_ANSI)) continue;
    out += String.fromCharCode(code);
  }
  return out;
}

function widthOf(text: string, size: number, bold: boolean): number {
  const table = bold ? BOLD : REGULAR;
  let sum = 0;
  for (const ch of text.normalize("NFD")) {
    const code = ch.codePointAt(0)!;
    if (code >= 0x300 && code <= 0x36f) continue;
    sum += code >= 32 && code <= 126 ? table[code - 32] : 1000;
  }
  return (sum * size) / 1000;
}

function wrap(text: string, size: number, bold: boolean, max: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (let word of text.split(/\s+/).filter(Boolean)) {
    while (widthOf(word, size, bold) > max) {
      let n = word.length;
      while (n > 1 && widthOf(word.slice(0, n), size, bold) > max) n--;
      if (line) lines.push(line);
      line = "";
      lines.push(word.slice(0, n));
      word = word.slice(n);
    }
    const next = line ? `${line} ${word}` : word;
    if (widthOf(next, size, bold) > max) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

const rgb = (hex: string) => `${[1, 3, 5].map((i) => (parseInt(hex.slice(i, i + 2), 16) / 255).toFixed(3)).join(" ")} rg`;
const YELLOW = "#ffc220";
const WHITE = "#f5f5f4";
const GRAY = "#a8a8b0";
const INK = "#141005";

export function buildConfirmationPdf(b: Pick<Booking, "customerName" | "vehicle" | "services" | "total" | "hasQuoteItems" | "date" | "time">): Uint8Array<ArrayBuffer> {
  const ops: string[] = [];
  const rect = (x: number, y: number, w: number, h: number, c: string) => ops.push(rgb(c), `${x} ${H - y - h} ${w} ${h} re f`);
  const text = (s: string, x: number, y: number, size: number, c: string, bold = false) =>
    ops.push("BT", rgb(c), `/F${bold ? 2 : 1} ${size} Tf ${x} ${H - y} Td (${encode(s).replace(/[\\()]/g, "\\$&")}) Tj ET`);

  rect(0, 0, W, H, "#0b0b0c");
  const k = 0.062;
  const point = (x: number, y: number) => `${(32 + (x - 40) * k).toFixed(2)} ${(H - 34 - (y - 18) * k).toFixed(2)}`;
  ops.push(rgb(YELLOW));
  for (const a of [[400, 232, 40, 232, 400, 211], [638, 472, 282, 472, 638, 450], [880, 712, 520, 712, 880, 691]]) {
    ops.push(`${point(a[0], 18)} m ${point(a[1], 18)} l ${point(a[2], 255)} l ${point(a[3], 492)} l ${point(a[4], 492)} l ${point(a[5], 255)} l h f`);
  }
  text("STA MONICA", 96, 46, 14, WHITE, true);
  text("Estética automotiva", 96, 61, 10.5, GRAY);
  text("Agendamento confirmado", 32, 112, 23, WHITE, true);

  rect(0, 134, W, 92, YELLOW);
  const day = longDate(b.date);
  text(day.charAt(0).toUpperCase() + day.slice(1), 32, 166, 17, INK, true);
  text(`às ${b.time}`, 32, 205, 31, INK, true);

  let y = 258;
  const field = (label: string, lines: string[]) => {
    if (lines.length === 0) return;
    text(label, 32, y, 10.5, GRAY);
    y += 18;
    for (const line of lines) {
      text(line, 32, y, 13, WHITE, true);
      y += 18;
    }
    y += 11;
  };
  const value = valueLabel(b);
  if (b.customerName) field("Cliente", wrap(b.customerName, 13, true, W - 64).slice(0, 2));
  field("Veículo", wrap(b.vehicle, 13, true, W - 64).slice(0, 2));
  let services = b.services.flatMap((s) => wrap(s, 13, true, W - 64));
  const room = Math.max(1, Math.floor((506 - y - (value ? 50 : 0)) / 18));
  if (services.length > room) services = [...services.slice(0, room - 1), "e outros serviços combinados"];
  field("Serviços", services);
  if (value) field("Valor", [value]);

  rect(32, 528, W - 64, 1, "#3a3a40");
  text("Rua Vereador Guido Bott, 211, esquina com a Rua Walter Mussi", 32, 552, 10.5, WHITE);
  text("Santa Mônica, Florianópolis/SC", 32, 568, 10.5, WHITE);
  text("WhatsApp (48) 99174-1102", 32, 592, 10.5, YELLOW, true);
  text("Precisa remarcar? É só avisar pelo WhatsApp.", 32, 608, 10.5, GRAY);

  const stream = ops.join("\n");
  const objects = [
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${W} ${H}]/Contents 4 0 R/Resources<</Font<</F1 5 0 R/F2 6 0 R>>>>>>`,
    `<</Length ${stream.length}>>\nstream\n${stream}\nendstream`,
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>",
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica-Bold/Encoding/WinAnsiEncoding>>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((o, i) => {
    const at = pdf.length;
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return at;
  });
  const xref = pdf.length;
  pdf += `xref\n0 7\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<</Size 7/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
  return Uint8Array.from(pdf, (c) => c.charCodeAt(0));
}

export function pdfFilename(b: Pick<Booking, "customerName" | "date">): string {
  const name = (b.customerName ?? "").replace(/[^\p{L}\p{N} ]/gu, "").trim() || "cliente";
  return `Agendamento ${name} ${b.date.split("-").reverse().join("-")}.pdf`;
}
