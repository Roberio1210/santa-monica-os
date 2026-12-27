import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchJumpParkAgenda, fetchJumpParkArrivals, parseAgenda } from "./scheduling";

const event = (over: object = {}) => ({ id: "1", startDateTime: "2026-12-29 08:30:00", endDateTime: "2026-12-29 10:00:00", situationId: 2, situationName: "Aguardando início", plate: "RGT4B21", typeId: 1, title: null, services: [{ serviceName: "Lavagem completa" }], client: { name: "Camila", phones: ["+5531987654321"] }, vehicle: { vehicleModel: "Corolla", vehicleColor: "Prata" }, ...over });
const reply = (...events: object[]) => ({ response: "success", data: { total: events.length, data: events } });

describe("agenda do JumpPark", () => {
  it("lê o formato documentado e ignora cancelados e outros dias", () => {
    const list = parseAgenda(reply(event(), event({ situationId: 5 }), event({ startDateTime: "2026-12-28 17:00:00" }), event({ id: 2, client: undefined, vehicle: undefined, services: null, plate: null, title: "Polimento" })), "2026-12-29");
    expect(list).toHaveLength(2);
    expect(list![0]).toMatchObject({ time: "08:30", customerName: "Camila", plate: "RGT4B21", vehicle: "Corolla Prata", services: ["Lavagem completa"] });
    expect(list![1]).toMatchObject({ id: "2", customerName: "Polimento", plate: null });
    expect(parseAgenda({ response: "error", data: "x" }, "2026-12-29")).toBeNull();
  });

  describe("chamada", () => {
    const fetchMock = vi.fn();
    beforeEach(() => {
      for (const [k, v] of Object.entries({ JUMPPARK_API_BASE_URL: "https://jp.test", JUMPPARK_API_TOKEN: "t", JUMPPARK_API_USER_ID: "1", JUMPPARK_ESTABLISHMENT_ID: "2" })) vi.stubEnv(k, v);
      vi.stubGlobal("fetch", fetchMock.mockReset());
    });
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    });
    it("só consulta (GET) o dia pedido", async () => {
      fetchMock.mockResolvedValue(Response.json(reply(event())));
      expect(await fetchJumpParkAgenda("2026-12-29")).toMatchObject({ ok: true, appointments: [{ time: "08:30" }] });
      expect(String(fetchMock.mock.calls[0][0])).toBe("https://jp.test/api/1/public/establishment/2/event_scheduling/calendar/list?startDateTime=2026-12-29&endDateTime=2026-12-29");
      expect(fetchMock.mock.calls[0][1].method).toBe("GET");
    });
    it("carros que chegaram: soma pátio e já saídos, sem estacionamento nem repetido", async () => {
      const order = (id: number, over: object = {}) => ({ serviceOrderId: id, entryDateTime: "2026-12-29 09:20:00", exitDateTime: "0001-01-01 00:00:00", plate: `AAA${id}A11`, vehicleModel: "Gol", vehicleColor: "Preto", clientName: null, operationSituationName: "No pátio", services: [{ description: "Lavagem simples" }], ...over });
      const orders = (...content: object[]) => Response.json({ response: "success", data: { content } });
      fetchMock.mockImplementation(async (url: URL) => (url.searchParams.get("operationSituation") === "1" ? orders(order(1), order(2, { services: [] })) : orders(order(1), order(3, { entryDateTime: "2026-12-29 08:05:00" }), order(4, { entryDateTime: "2026-12-28 17:00:00" }))));
      const result = await fetchJumpParkArrivals("2026-12-29");
      expect(result.ok && result.appointments.map((a) => [a.id, a.time])).toEqual([["3", "08:05"], ["1", "09:20"]]);
      expect(fetchMock.mock.calls.every((c) => c[1].method === "GET")).toBe(true);
    });
    it("sem premium ou fora do ar, diz o motivo em vez de quebrar", async () => {
      fetchMock.mockResolvedValue(Response.json({ response: "error" }, { status: 400 }));
      expect(await fetchJumpParkAgenda("2026-12-29")).toEqual({ ok: false, reason: "sem_permissao" });
      fetchMock.mockRejectedValue(new Error("rede"));
      expect(await fetchJumpParkAgenda("2026-12-29")).toEqual({ ok: false, reason: "indisponivel" });
    });
  });
});
