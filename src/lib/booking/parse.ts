import { addDaysIso, saoPauloDateISO } from "@/lib/utils/timezone";

export interface BookingRequest {
  name: string | null;
  vehicle: string;
  services: string[];
  informedTotal: number | null;
  date: string;
  time: string;
  notes: string | null;
}

const clip = (s: string, max: number) => s.replace(/\s+/g, " ").trim().slice(0, max);

/** Lê o pedido montado pela página de agendamento. `null` = não é um pedido (conversa comum). */
export function parseBookingRequest(raw: string, now: Date): BookingRequest | null {
  const text = raw.replace(/\*/g, "").replace(/\r/g, "");
  if (!/quero agendar na est[ée]tica automotiva/i.test(text)) return null;
  const field = (label: string) => new RegExp(`^[ \\t]*${label}:[ \\t]*(.+)$`, "mi").exec(text)?.[1]?.trim() ?? "";

  const day = /(\d{1,2})\/(\d{1,2})/.exec(field("Dia"));
  const time = /^(\d{2}:\d{2})$/.exec(field("Hor[áa]rio"))?.[1];
  const vehicle = clip(field("Ve[íi]culo"), 80);
  if (!day || !time || !vehicle) return null;

  // A página manda só dia/mês: vale a próxima ocorrência dessa data.
  const today = saoPauloDateISO(now);
  const monthDay = `${day[2].padStart(2, "0")}-${day[1].padStart(2, "0")}`;
  let date = `${today.slice(0, 4)}-${monthDay}`;
  if (date < today) date = `${Number(today.slice(0, 4)) + 1}-${monthDay}`;
  if (Number.isNaN(Date.parse(`${date}T12:00:00Z`)) || addDaysIso(date, 0) !== date) return null;

  const services = [...text.matchAll(/^[ \t]*•[ \t]*(.+)$/gm)]
    .map((m) => clip(m[1].replace(/\s+[–-]\s+(R\$\s*[\d.,]+|a consultar|—)\s*$/i, ""), 120))
    .filter(Boolean)
    .slice(0, 40);
  const total = /R\$\s*([\d.]+(?:,\d{2})?)/.exec(field("Valor estimado"))?.[1];
  const name = clip(field("Nome"), 80);
  return {
    name: name && name !== "(não informado)" ? name : null,
    vehicle,
    services,
    informedTotal: total ? Number(total.replace(/\./g, "").replace(",", ".")) : null,
    date,
    time,
    notes: clip(field("Obs\\."), 500) || null,
  };
}

const WANTS = /\b(quero|queria|quer|gostaria|gostava|posso|poderia|consigo|conseguiria|preciso|vamos|da para|da pra|tem como|como faco para|como faco pra|bora)\b/;
const BOOK = /\b(agendar|agendamento|agenda (um|uma|para|pra|meu)|(marcar|reservar|fazer|deixar)\b.{0,25}\b(horario|hora|lavacao|lavagem|carro|vaga|polimento|higienizacao))\b/;
const ASKS_SLOT = /\btem\b.{0,20}\b(horario|vaga|hora)s?\b/;

/** Pessoa pedindo para agendar com as próprias palavras. Consulta sobre a agenda não conta. */
export function wantsToBook(raw: string): boolean {
  const text = raw.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim();
  if (/\b(cancel|desmarc|remarc|reagend)/.test(text) || /\bagendamentos\b/.test(text)) return false;
  return (WANTS.test(text) && BOOK.test(text)) || ASKS_SLOT.test(text) || /^(ola|oi|bom dia|boa tarde|boa noite)?[ ,!.]*(agendar|agendamento|marcar horario)\b/.test(text);
}

export type ReplyKind = "sim" | "nao" | "neutro" | "outro";

const YES = new Set("sim s ss ok okay okey pode podem confirmo confirma confirmar confirmado confirmada isso certo claro perfeito beleza blz fechado combinado quero positivo 👍 ✅ 👌".split(" "));
const FILLER = new Set(
  "obrigado obrigada obg valeu por favor pfv esta ta tudo bem bom boa dia tarde noite ola oi com certeza mim ser o a meu minha agendamento horario ate la esse este que eu e gente voces muito aguardo 🙏 😊 🙂 😀 ❤ 😉 👏".split(" "),
);

/** Só vira "sim" quando a mensagem inteira é uma concordância. Na dúvida, "outro": a equipe responde. */
export function classifyReply(raw: string): ReplyKind {
  if (raw.includes("?")) return "outro";
  const words = raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f\ufe0f\u{1f3fb}-\u{1f3ff}]/gu, "")
    .replace(/(\p{Extended_Pictographic})/gu, " $1 ")
    .replace(/[^\p{L}\p{N}\p{Extended_Pictographic}]+/gu, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
  if (words.length === 0) return "outro";
  if (/^(nao|n|cancela|cancelar|cancele|desisto|desisti)$/.test(words[0])) {
    return words.length <= 8 && !words.some((w) => /^(confirm|problema|tem|sim|ok)/.test(w)) ? "nao" : "outro";
  }
  if (!words.every((w) => YES.has(w) || FILLER.has(w))) return "outro";
  return words.some((w) => YES.has(w)) ? "sim" : "neutro";
}

/** "10:00", "10h", "às 10" → "10:00". Só horas cheias; ambíguo ou ausente → `null`. */
export function parseTimeChoice(raw: string): string | null {
  const found = [...raw.matchAll(/(?<![\d/:])([01]?\d)(?:[:h]([0-5]\d)?)?(?![\d/])/gi)];
  if (found.length !== 1 || raw.length > 60) return null;
  const [, hour, minutes] = found[0];
  if (minutes && minutes !== "00") return null;
  return `${hour.padStart(2, "0")}:00`;
}
