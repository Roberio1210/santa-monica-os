import "server-only";
import { isJumpParkConfigured } from "@/lib/config/env";
import { JumpParkRequestError, jumpParkClient } from "./client";

/**
 * Agenda do JumpPark, só leitura (`GET /event_scheduling/calendar/list`). Exige o pacote premium do
 * JumpPark: sem ele a API responde 400. Documentação: https://docs.jumpparkapi.com.br/public/
 */
export interface JumpParkAppointment {
  id: string;
  /** YYYY-MM-DD e HH:mm, horário local do estabelecimento. */
  date: string;
  time: string;
  customerName: string | null;
  phones: string[];
  plate: string | null;
  vehicle: string | null;
  services: string[];
  situation: string | null;
}

export type JumpParkAgenda = { ok: true; appointments: JumpParkAppointment[] } | { ok: false; reason: "nao_configurado" | "sem_permissao" | "indisponivel" };

const CANCELLED = 5;

interface RawEvent {
  id?: string | number;
  startDateTime?: string;
  situationId?: number;
  situationName?: string | null;
  plate?: string | null;
  title?: string | null;
  services?: Array<{ serviceName?: string | null }> | null;
  client?: { name?: string | null; phones?: string[] | null } | null;
  vehicle?: { vehicleModel?: string | null; vehicleColor?: string | null } | null;
}

export function parseAgenda(raw: unknown, date: string): JumpParkAppointment[] | null {
  const list = (raw as { data?: { data?: unknown } } | null)?.data?.data;
  if (!Array.isArray(list)) return null;
  return (list as RawEvent[]).flatMap((e) => {
    const start = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/.exec(e.startDateTime ?? "");
    // A API devolve tudo o que toca o dia; aqui só interessa o que começa nele.
    if (!start || start[1] !== date || Number(e.situationId) === CANCELLED) return [];
    return [
      {
        id: String(e.id),
        date,
        time: start[2],
        customerName: e.client?.name ?? e.title ?? null,
        phones: e.client?.phones ?? [],
        plate: e.plate ?? null,
        vehicle: [e.vehicle?.vehicleModel, e.vehicle?.vehicleColor].filter(Boolean).join(" ") || null,
        services: (e.services ?? []).flatMap((s) => (s.serviceName ? [s.serviceName] : [])),
        situation: e.situationName ?? null,
      },
    ];
  });
}

async function load(read: () => Promise<JumpParkAppointment[] | null>): Promise<JumpParkAgenda> {
  if (!isJumpParkConfigured()) return { ok: false, reason: "nao_configurado" };
  try {
    const appointments = await read();
    return appointments ? { ok: true, appointments } : { ok: false, reason: "indisponivel" };
  } catch (error) {
    const denied = error instanceof JumpParkRequestError && [400, 401, 403].includes(error.status);
    return { ok: false, reason: denied ? "sem_permissao" : "indisponivel" };
  }
}

export function fetchJumpParkAgenda(date: string): Promise<JumpParkAgenda> {
  return load(async () => parseAgenda(await jumpParkClient.request<unknown>("/event_scheduling/calendar/list", { startDateTime: date, endDateTime: date }), date));
}

interface RawOrder {
  serviceOrderId?: string | number;
  entryDateTime?: string;
  plate?: string | null;
  vehicleModel?: string | null;
  vehicleColor?: string | null;
  clientName?: string | null;
  operationSituationName?: string | null;
  services?: Array<{ description?: string | null }> | null;
}

/** Só ordens com serviço: carro que veio apenas estacionar não ocupa vaga da estética. */
export function parseArrivals(raw: unknown, date: string): JumpParkAppointment[] | null {
  const list = (raw as { data?: { content?: unknown } } | null)?.data?.content;
  if (!Array.isArray(list)) return null;
  return (list as RawOrder[]).flatMap((o) => {
    const entry = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/.exec(o.entryDateTime ?? "");
    if (!entry || entry[1] !== date || !o.services?.length) return [];
    return [
      {
        id: String(o.serviceOrderId),
        date,
        time: entry[2],
        customerName: o.clientName ?? null,
        phones: [],
        plate: o.plate ?? null,
        vehicle: [o.vehicleModel, o.vehicleColor].filter(Boolean).join(" ") || null,
        services: o.services.flatMap((s) => (s.description ? [s.description] : [])),
        situation: o.operationSituationName ?? null,
      },
    ];
  });
}

/** `operationSituation` da API: canceladas (3) ficam de fora. */
const IN_YARD = "1";
const LEFT = "2";

/** Carros que deram entrada para lavação no dia: os que ainda estão no pátio e os que já saíram. */
export function fetchJumpParkArrivals(date: string): Promise<JumpParkAgenda> {
  return load(async () => {
    const lists = await Promise.all(
      [IN_YARD, LEFT].map(async (operationSituation) => parseArrivals(await jumpParkClient.request<unknown>("/serviceorders/export/json", { startDate: date, endDate: date, operationSituation }), date)),
    );
    if (lists.some((l) => l === null)) return null;
    return [...new Map(lists.flatMap((l) => l ?? []).map((o) => [o.id, o])).values()].sort((a, b) => a.time.localeCompare(b.time));
  });
}
