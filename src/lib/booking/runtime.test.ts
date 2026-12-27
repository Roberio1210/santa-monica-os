import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/db/client", () => ({ getDb: () => ({}), isDatabaseConfigured: () => false }));

const WHATS = { WHATSAPP_ENABLED: "true", WHATSAPP_PHONE_NUMBER_ID: "1", WHATSAPP_BUSINESS_ACCOUNT_ID: "2", WHATSAPP_ACCESS_TOKEN: "t", WHATSAPP_WEBHOOK_VERIFY_TOKEN: "v", WHATSAPP_APP_SECRET: "s" };
const fetchMock = vi.fn();
const booking = { customerName: "Ana", vehicle: "Hatch", services: ["Pacote Gold"], total: 200, hasQuoteItems: false, date: "2026-12-29", time: "09:00" } as never;

beforeEach(() => {
  for (const [k, v] of Object.entries(WHATS)) vi.stubEnv(k, v);
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string) => Response.json(url.endsWith("/media") ? { id: "media1" } : { messages: [{ id: "wamid.1" }] }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("trava de números", () => {
  it.each([
    ["", ""],
    ["TESTE", "48999990000"],
    ["teste", ""],
    ["teste", "48988887777"],
  ])("modo %j com lista %j não envia nada", async (mode, phones) => {
    vi.stubEnv("BOOKING_WHATSAPP_MODE", mode);
    vi.stubEnv("BOOKING_TEST_PHONES", phones);
    const { getBookingDeps } = await import("./runtime");
    const deps = getBookingDeps()!;
    expect((await deps.sendText("+5548999990000", "oi")).success).toBe(false);
    expect((await deps.sendPdf("+5548999990000", booking)).success).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("em teste, o número autorizado recebe o PDF em dois passos, com ou sem o nono dígito", async () => {
    vi.stubEnv("BOOKING_WHATSAPP_MODE", "teste");
    vi.stubEnv("BOOKING_TEST_PHONES", "(48) 99999-0000");
    const { getBookingDeps } = await import("./runtime");
    expect((await getBookingDeps()!.sendPdf("+554899990000", booking)).success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const file = (fetchMock.mock.calls[0][1].body as FormData).get("file") as File;
    expect(file.name).toBe("Agendamento Ana 29-12-2026.pdf");
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({ type: "document", document: { id: "media1" } });
  });
});

describe("lembrete", () => {
  const late = { ...(booking as object), lastInboundAt: null, pdfSentAt: null } as never;
  beforeEach(() => {
    vi.stubEnv("BOOKING_WHATSAPP_MODE", "teste");
    vi.stubEnv("BOOKING_TEST_PHONES", "48999990000");
  });
  it("fora das 24h e sem modelo aprovado, não tenta enviar", async () => {
    vi.stubEnv("BOOKING_REMINDER_TEMPLATE", "");
    const { getBookingDeps } = await import("./runtime");
    expect((await getBookingDeps()!.sendReminder("+5548999990000", late)).success).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("com modelo aprovado, manda o modelo com o PDF", async () => {
    vi.stubEnv("BOOKING_REMINDER_TEMPLATE", "lembrete_agendamento");
    const { getBookingDeps } = await import("./runtime");
    expect((await getBookingDeps()!.sendReminder("+5548999990000", late)).success).toBe(true);
    const body = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(body).toMatchObject({ type: "template", template: { name: "lembrete_agendamento", language: { code: "pt_BR" } } });
    expect(body.template.components[1].parameters.map((p: { text: string }) => p.text)).toEqual(["Ana", "terça-feira, 29/12", "09:00", "Hatch"]);
  });
});

describe("relógio", () => {
  it("exige o segredo e não faz nada desligado", async () => {
    vi.stubEnv("CRON_SECRET", "abc");
    const { GET } = await import("@/app/api/agendamento/relogio/route");
    expect((await GET(new Request("https://x.test"))).status).toBe(401);
    const off = await GET(new Request("https://x.test", { headers: { authorization: "Bearer abc" } }));
    expect(await off.json()).toEqual({ status: "desligado" });
  });
});
