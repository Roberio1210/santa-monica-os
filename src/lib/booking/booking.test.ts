import { beforeEach, describe, expect, it } from "vitest";
import { handleBookingInbound, runBookingClock, type BookingDeps } from "./flow";
import { createMemoryBookingStore } from "./memoryStore";
import { readFileSync } from "node:fs";
import { classifyReply, parseBookingRequest, parseTimeChoice, wantsToBook } from "./parse";
import { buildConfirmationPdf } from "./pdf";
import { checkPrice } from "./pricing";
import { autoConfirmAt, CLOSED_DATES, freeSlots, mergeUse, reminderAt, slotInstant, slotProblem, slotsFor, toSlotTime, type ExternalUse } from "./rules";

const at = (date: string, time: string) => slotInstant(date, time);
const PHONE = "+5548999990000";
const request = (over: Partial<Record<"dia" | "hora" | "valor" | "nome", string>> = {}) => `Olá! Quero agendar na Estética Automotiva Santa Mônica.

*Nome:* ${over.nome ?? "João Conceição"}
*Veículo:* SUV / Sedan (Compass preto, ABC1D23)
*Serviços:*
• Pacote Gold – R$ 240
• Hidratação de couro – R$ 150
*Valor estimado:* R$ ${over.valor ?? "390"}
*Dia:* ${over.dia ?? "terça-feira, 29/12"}
*Horário:* ${over.hora ?? "09:00"}

Pode confirmar o meu agendamento?`;

describe("vagas", () => {
  const now = at("2026-12-28", "09:00");
  it("respeita dias fechados, sábado e almoço", () => {
    for (const d of ["2026-12-25", "2026-12-26", "2026-12-27", "2027-01-01", "2027-01-02"]) expect(slotsFor(d)).toEqual([]);
    expect(slotsFor("2027-01-09")).toEqual(["08:00", "09:00", "10:00", "11:00"]);
    expect(slotsFor("2026-12-29")).not.toContain("12:00");
    expect(slotsFor("2026-12-29")).toHaveLength(9);
  });
  it("limita a 2 por horário e 6 por período", () => {
    const d = "2026-12-29";
    const use = (...times: string[]) => times.map((time) => ({ date: d, time }));
    expect(slotProblem(d, "09:00", use("09:00"), now)).toBeNull();
    expect(slotProblem(d, "09:00", use("09:00", "09:00"), now)).toBe("horario_lotado");
    const six = use("08:00", "08:00", "09:00", "09:00", "10:00", "10:00");
    expect(slotProblem(d, "11:00", six, now)).toBe("periodo_lotado");
    expect(freeSlots(d, six, now)).toEqual(["13:00", "14:00", "15:00", "16:00", "17:00"]);
    expect(slotProblem("2026-12-28", "08:00", [], now)).toBe("ja_passou");
  });
  it("de manhã cabem 5, ou 6 quando há um carro às 08:00; à tarde, 6", () => {
    const d = "2026-12-29";
    const use = (...times: string[]) => times.map((time) => ({ date: d, time }));
    const five = use("09:00", "09:00", "10:00", "10:00", "11:00");
    expect(slotProblem(d, "11:00", five, now)).toBe("periodo_lotado");
    expect(slotProblem(d, "08:00", five, now)).toBeNull();
    expect(slotProblem(d, "11:00", use("08:00", "09:00", "09:00", "10:00", "10:00"), now)).toBeNull();
    expect(slotProblem(d, "17:00", use("13:00", "13:00", "14:00", "14:00", "15:00"), now)).toBeNull();
    expect(slotProblem(d, "17:00", use("13:00", "13:00", "14:00", "14:00", "15:00", "15:00"), now)).toBe("periodo_lotado");
  });
  it("soma a agenda do JumpPark sem contar o mesmo carro duas vezes", () => {
    const d = "2026-12-29";
    const ours = [{ date: d, time: "09:00", vehicle: "SUV / Sedan (Compass, ABC1D23)", phoneE164: "+5548999990000" }];
    const ext = (plate: string | null, ...phones: string[]): ExternalUse => ({ date: d, time: "09:00", plate, phones });
    expect(mergeUse(ours, [ext("abc-1d23"), ext(null, "(48) 99999-0000"), ext("XYZ9Z99")])).toHaveLength(2);
    expect(mergeUse(ours, [ext("XYZ9Z99")], { vehicle: "Hatch XYZ9Z99", phoneE164: null })).toHaveLength(1);
    expect(mergeUse(ours, [ext("XYZ9Z99"), ext("XYZ-9Z99"), ext(null), ext(null)])).toHaveLength(4);
    expect(["07:30", "08:30", "12:15", "17:45", "19:00"].map(toSlotTime)).toEqual(["08:00", "08:00", "13:00", "17:00", "17:00"]);
  });
  it("lembrete na véspera, ou às 8h do dia para quem marcou em cima", () => {
    const slot = (time: string) => ({ date: "2026-12-30", time });
    expect(reminderAt(slot("09:00"), at("2026-12-28", "09:00"))).toEqual(at("2026-12-29", "10:00"));
    expect(reminderAt(slot("14:00"), at("2026-12-29", "15:00"))).toEqual(at("2026-12-30", "08:00"));
    expect(reminderAt(slot("09:00"), at("2026-12-29", "15:00"))).toBeNull();
    expect(reminderAt(slot("14:00"), at("2026-12-30", "09:00"))).toBeNull();
  });
});

describe("relógio de 4 horas", () => {
  const cases: Array<[string, Date, Date, Date]> = [
    ["dentro do dia", at("2026-12-28", "09:00"), at("2026-12-30", "09:00"), at("2026-12-28", "13:00")],
    ["pedido à noite conta da abertura", at("2026-12-28", "21:00"), at("2026-12-30", "09:00"), at("2026-12-29", "12:00")],
    ["fim da tarde continua no dia seguinte", at("2026-12-28", "16:00"), at("2026-12-30", "09:00"), at("2026-12-29", "10:00")],
    ["horário próximo: 1h antes", at("2026-12-28", "09:00"), at("2026-12-28", "11:00"), at("2026-12-28", "10:00")],
  ];
  it.each(cases)("%s", (_n, asked, slot, expected) => expect(autoConfirmAt(asked, asked, slot)).toEqual(expected));
  it("sempre cabe na janela de 24h da Meta e nunca de madrugada", () => {
    for (let h = 0; h < 24 * 8; h++) {
      const asked = new Date(at("2026-12-28", "00:00").getTime() + h * 3_600_000);
      const due = autoConfirmAt(asked, asked, at("2027-01-08", "09:00"));
      expect(due.getTime() - asked.getTime()).toBeLessThan(24 * 3_600_000);
      expect(due > asked).toBe(true);
      const hour = (due.getUTCHours() + 21) % 24 + due.getUTCMinutes() / 60;
      if (hour < 8 || hour > 20) throw new Error(`${asked.toISOString()} -> ${due.toISOString()}`);
    }
  });
});

describe("leitura", () => {
  const now = at("2026-12-28", "09:00");
  it("lê o pedido da página", () => {
    expect(parseBookingRequest(request(), now)).toEqual({ name: "João Conceição", vehicle: "SUV / Sedan (Compass preto, ABC1D23)", services: ["Pacote Gold", "Hidratação de couro"], informedTotal: 390, date: "2026-12-29", time: "09:00", notes: null });
    expect(parseBookingRequest(request({ dia: "segunda-feira, 04/01" }), now)?.date).toBe("2027-01-04");
    expect(parseBookingRequest(request({ dia: "31/02" }), now)).toBeNull();
    expect(parseBookingRequest("Oi, quanto custa a lavação?", now)).toBeNull();
  });
  it.each(["sim", "Sim!", "SIM, pode confirmar", "ok 👍🏽", "Pode sim, obrigado", "👍", "Isso mesmo".slice(0, 4), "Confirmado, bom dia"])("sim: %s", (t) => expect(classifyReply(t)).toBe("sim"));
  it.each(["não", "Nao, obrigado", "não posso nesse dia", "cancela por favor"])("não: %s", (t) => expect(classifyReply(t)).toBe("nao"));
  it.each(["sim, mas pode ser às 10?", "pode ser às 10", "não tem problema, confirma", "Pode ser amanhã", "quanto fica?", "ok, mas troca o pacote", "sim não", "😡", ""])("equipe: %s", (t) => expect(classifyReply(t)).toBe("outro"));
  it("só agradecimento não confirma", () => expect(classifyReply("Obrigado!")).toBe("neutro"));
  it("lê a escolha de horário", () => {
    expect(["10:00", "10h", "às 9", "pode ser 14h00"].map(parseTimeChoice)).toEqual(["10:00", "10:00", "09:00", "14:00"]);
    expect(["10 ou 11", "10:30", "dia 29/12", "de manhã"].map(parseTimeChoice)).toEqual([null, null, null, null]);
  });
  it("não aceita valor alterado nem serviço inventado", () => {
    expect(checkPrice("SUV / Sedan (Compass)", ["Pacote Gold"], 240).total).toBe(240);
    expect(checkPrice("SUV / Sedan", ["Pacote Gold"], 24).total).toBeNull();
    expect(checkPrice("SUV / Sedan", ["constructor"], 0).total).toBeNull();
    expect(checkPrice("Hatch", ["Só adicionais, sem lavação", "Martelinho de ouro"], 0)).toEqual({ total: 0, hasQuoteItems: true });
  });
});

describe("conversa", () => {
  let now: Date;
  let sent: string[];
  let fail: boolean;
  let store: ReturnType<typeof createMemoryBookingStore>;
  let deps: BookingDeps;
  let external: ExternalUse[];
  let seq = 0;
  const say = (textBody: string | null, phoneE164 = PHONE) => handleBookingInbound(deps, { phoneE164, messageId: `m${++seq}`, textBody, receivedAt: now });
  const clock = () => runBookingClock(deps, () => true);
  beforeEach(() => {
    now = at("2026-12-28", "09:00");
    sent = [];
    fail = false;
    external = [];
    store = createMemoryBookingStore();
    const send = (what: string) => {
      if (fail) return { success: false, result: "falhou" };
      sent.push(what);
      return { success: true, result: "ok" };
    };
    deps = { store, now: () => now, sendText: async (_p, t) => send(t), sendPdf: async () => send("PDF"), sendReminder: async () => send("LEMBRETE"), externalUse: async () => external };
  });

  it("pergunta e, com o sim, confirma e manda o PDF uma única vez", async () => {
    expect((await say(request())).action).toBe("perguntou");
    expect(sent[0]).toContain("Posso confirmar o seu agendamento?");
    expect((await say("Sim")).action).toBe("confirmado");
    expect(sent).toHaveLength(3);
    expect(sent[1]).toContain("*confirmado*");
    expect(sent[2]).toBe("PDF");
    now = at("2026-12-28", "17:00");
    await clock();
    expect(sent).toHaveLength(3);
    expect((await say("Sim")).handled).toBe(false);
    expect((await say(request())).action).toBe("ja_confirmado");
    expect(store.all()).toHaveLength(1);
  });
  it("sem resposta, só confirma depois de 4 horas", async () => {
    await say(request());
    now = at("2026-12-28", "12:59");
    expect((await clock()).confirmed).toBe(0);
    now = at("2026-12-28", "13:00");
    expect((await clock()).confirmed).toBe(1);
    expect(sent.at(-1)).toBe("PDF");
    expect(store.all()[0].confirmedBy).toBe("tempo");
  });
  it("não: libera a vaga, avisa a equipe e o relógio não confirma", async () => {
    await say(request());
    expect((await say("Não")).action).toBe("recusado");
    now = at("2026-12-28", "18:00");
    expect((await clock()).confirmed).toBe(0);
    expect(store.all()[0].status).toBe("cancelado");
    expect(await store.listNeedingAttention("2026-12-28")).toHaveLength(1);
  });
  it("outra resposta para o relógio, e um sim posterior fica com a equipe", async () => {
    await say(request());
    expect((await say("pode ser às 10?")).action).toBe("equipe_responde");
    expect((await say("sim")).action).toBe("equipe_responde");
    now = at("2026-12-28", "18:00");
    expect((await clock()).confirmed).toBe(0);
    expect(sent).toHaveLength(1);
  });
  it("horário lotado oferece os livres e aceita a escolha", async () => {
    await say(request(), "+5548911110001");
    await say(request(), "+5548911110002");
    expect((await say(request())).action).toBe("horario_indisponivel");
    expect(sent.at(-1)).toContain("08:00, 10:00");
    expect((await say("10h")).action).toBe("perguntou");
    expect((await say("ok")).action).toBe("confirmado");
    expect(store.all().at(-1)).toMatchObject({ time: "10:00", status: "confirmado" });
  });
  it("valor alterado não é perguntado nem confirmado sozinho", async () => {
    expect((await say(request({ valor: "39" }))).action).toBe("valor_nao_confere");
    now = at("2026-12-28", "18:00");
    await clock();
    expect(sent).toHaveLength(0);
  });
  it("envio que falha é refeito sem repetir o que já foi", async () => {
    await say(request());
    deps.sendPdf = async () => ({ success: false, result: "falhou" });
    await say("sim");
    expect(sent).toHaveLength(2);
    deps.sendPdf = async () => (sent.push("PDF"), { success: true, result: "ok" });
    expect((await clock()).resent).toBe(0);
    now = at("2026-12-28", "09:06");
    expect((await clock()).resent).toBe(1);
    expect(sent.filter((s) => s.includes("*confirmado*"))).toHaveLength(1);
  });
  it("pergunta que não saiu nunca vira confirmação automática", async () => {
    fail = true;
    await say(request());
    fail = false;
    now = at("2026-12-28", "18:00");
    expect((await clock()).confirmed).toBe(0);
  });
  it("horário cheio no JumpPark não é vendido de novo", async () => {
    external = ["AAA1A11", "BBB2B22"].map((plate) => ({ date: "2026-12-29", time: "09:00", plate, phones: [] }));
    expect((await say(request())).action).toBe("horario_indisponivel");
    expect((await say("9h")).action).toBe("horario_indisponivel");
    expect((await say("10h")).action).toBe("perguntou");
  });
  it("lembra uma vez só, na véspera, e avisa a equipe se não sair", async () => {
    await say(request({ dia: "quarta-feira, 30/12" }));
    await say("sim");
    now = at("2026-12-29", "09:45");
    expect((await clock()).reminded).toBe(0);
    now = at("2026-12-29", "10:00");
    expect((await clock()).reminded).toBe(1);
    expect((await clock()).reminded).toBe(0);
    expect(sent.filter((s) => s === "LEMBRETE")).toHaveLength(1);
    await say(request({ dia: "quinta-feira, 31/12" }));
    await say("sim");
    now = at("2026-12-30", "10:00");
    fail = true;
    expect((await clock()).reminded).toBe(0);
    expect(store.all()[1].attention).toContain("lembrete");
  });
  it("quem escreve com as próprias palavras recebe o link da página", async () => {
    expect((await say("Boa tarde! Gostaria de agendar")).action).toBe("enviou_link");
    expect(sent[0]).toContain("https://santa-monica-os.vercel.app/agendar");
    expect(store.all()).toHaveLength(0);
    expect((await say(request())).action).toBe("perguntou");
  });
  it("pedido antigo sem resposta não impede um novo", async () => {
    await say(request({ hora: "09:00" }));
    await say("pode ser outro dia?");
    now = at("2026-12-29", "10:00");
    expect((await say("quero agendar")).action).toBe("enviou_link");
    expect(store.all()[0].status).toBe("cancelado");
  });
  it("conversa comum não é tratada aqui", async () => expect((await say("Oi, tudo bem?")).handled).toBe(false));
});

describe("intenção de agendar", () => {
  it.each(["Gostaria de fazer um agendamento", "Boa tarde! Gostaria de agendar", "Lavação Gold é uma higienização interna. Meu carro é um compass preto, gostaria de agendar para amanhã 28/12 às 10:00.", "quero marcar uma lavação", "tem horário amanhã?", "Tem vaga hoje?", "dá pra agendar pra sexta?", "Agendar", "Olá, posso deixar meu carro aí amanhã?"])("sim: %s", (t) => expect(wantsToBook(t)).toBe(true));
  it.each(["Oi, tudo bem?", "quanto custa o pacote gold?", "quero cancelar meu agendamento", "preciso remarcar o horário", "quais os agendamentos de hoje?", "quero ver os agendamentos de amanhã", "qual o faturamento de hoje?", "que horas vocês fecham?", "já agendei ontem"])("não: %s", (t) => expect(wantsToBook(t)).toBe(false));
});

describe("página /agendar", () => {
  const html = readFileSync("public/agendar.html", "utf8");
  const page = new Function(`${/const LAV=\[[\s\S]*?\n\];/.exec(html)![0]}${/const all=.*/.exec(html)![0]}${/const ADD=\[[\s\S]*?\n\];/.exec(html)![0]}${/const FECHADO=.*/.exec(html)![0]}return {LAV,ADD,FECHADO}`)() as { LAV: [string, string, Array<number | null>][]; ADD: [string, [string, string, Array<number | null> | "c"][]][]; FECHADO: Record<string, string> };
  it("tem os mesmos preços que o sistema confere", () => {
    const vehicles = ["Hatch", "SUV / Sedan", "Caminhonete", "Moto"];
    for (const [, name, price] of [...page.LAV, ...page.ADD.flatMap((g) => g[1])]) {
      vehicles.forEach((v, i) => {
        if (price === "c") expect(checkPrice(v, [name], 0), name).toEqual({ total: 0, hasQuoteItems: true });
        else expect(checkPrice(v, [name], price[i] ?? 0).total, `${name} ${v}`).toBe(price[i]);
      });
    }
  });
  it("tem os mesmos dias fechados", () => expect(Object.keys(page.FECHADO)).toEqual(Object.keys(CLOSED_DATES)));
});

describe("PDF", () => {
  it("tem estrutura válida com nome acentuado, parênteses e emoji", () => {
    const pdf = Buffer.from(buildConfirmationPdf({ customerName: "João (Zé) 🚗", vehicle: "SUV / Sedan", services: Array(20).fill("Hidratação de couro"), total: 390, hasQuoteItems: false, date: "2026-12-29", time: "09:00" })).toString("latin1");
    expect(pdf.startsWith("%PDF-1.4")).toBe(true);
    expect(pdf).toContain("João \\(Zé\\) ) Tj");
    const xref = Number(/startxref\n(\d+)/.exec(pdf)![1]);
    expect(pdf.slice(xref, xref + 4)).toBe("xref");
    const length = Number(/\/Length (\d+)/.exec(pdf)![1]);
    const start = pdf.indexOf("stream\n") + 7;
    expect(pdf.slice(start + length, start + length + 10)).toBe("\nendstream");
  });
});
