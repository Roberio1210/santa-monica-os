import Link from "next/link";
import { EmptyState } from "@/components/shared/empty-state";
import { PageHeader } from "@/components/shared/page-header";
import { Button } from "@/components/ui/button";
import { bookingMode } from "@/lib/booking/config";
import { longDate, valueLabel } from "@/lib/booking/messages";
import { CLOSED_DATES, freeSlots, mergeUse, slotsFor } from "@/lib/booking/rules";
import { getBookingStore, loadJumpParkDay } from "@/lib/booking/runtime";
import type { JumpParkAgenda } from "@/lib/integrations/jumppark/scheduling";
import type { Booking } from "@/lib/booking/types";
import { addDaysIso, isValidIsoDate, saoPauloDateISO, saoPauloTimeHM } from "@/lib/utils/timezone";
import { addBookingAction, cancelBookingAction, confirmBookingAction, resolveAttentionAction } from "./actions";

export const dynamic = "force-dynamic";

const FIELD = "h-10 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground";
const STATUS: Record<Booking["status"], string> = {
  escolhendo_horario: "Escolhendo horário",
  aguardando_confirmacao: "Aguardando resposta",
  confirmado: "Confirmado",
  cancelado: "Cancelado",
};
const JUMPPARK_OFF = {
  nao_configurado: "O JumpPark não está configurado neste ambiente. As vagas acima não contam estes carros.",
  sem_permissao: "O JumpPark não liberou esta consulta (a agenda exige o pacote premium). As vagas acima não contam estes carros.",
  indisponivel: "O JumpPark não respondeu agora. As vagas acima não contam estes carros.",
};
const MODE = { desligado: "Envio automático desligado", teste: "Modo teste: só números autorizados", ativo: "Envio automático ligado" };

function BookingCard({ b, date }: { b: Booking; date: string }) {
  const value = valueLabel(b);
  const open = b.status === "aguardando_confirmacao" || b.status === "escolhendo_horario";
  return (
    <li className="flex flex-col gap-2 rounded-xl border border-border p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <p className="font-medium text-foreground">
          {b.time} · {b.customerName ?? "Sem nome"}
        </p>
        <p className="text-xs text-foreground-muted">{STATUS[b.status]}</p>
      </div>
      <p className="text-sm text-foreground-muted">{[b.date === date ? null : longDate(b.date), b.vehicle, ...b.services, value].filter(Boolean).join(" · ")}</p>
      {b.notes ? <p className="text-sm text-foreground-muted">Obs.: {b.notes}</p> : null}
      {b.attention ? <p className="text-sm font-medium text-warning">{b.attention}</p> : null}
      {b.status === "aguardando_confirmacao" && b.autoConfirmAt && !b.attention ? (
        <p className="text-xs text-foreground-muted">
          Confirma sozinho {longDate(saoPauloDateISO(b.autoConfirmAt))} às {saoPauloTimeHM(b.autoConfirmAt)}
        </p>
      ) : null}
      {b.status === "confirmado" && b.lastInboundAt ? <p className="text-xs text-foreground-muted">{b.pdfSentAt ? "PDF enviado" : "PDF ainda não enviado"}</p> : null}
      {b.reminderAt ? <p className="text-xs text-foreground-muted">Lembrete tratado {longDate(saoPauloDateISO(b.reminderAt))} às {saoPauloTimeHM(b.reminderAt)}</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        {open ? (
          <form action={confirmBookingAction} className="flex items-center gap-2">
            <input type="hidden" name="id" value={b.id} />
            <input type="hidden" name="date" value={date} />
            <select name="time" defaultValue={b.time} aria-label="Horário" className="h-8 rounded-lg border border-border bg-background px-2 text-sm">
              {slotsFor(b.date).map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
            <Button size="sm">Confirmar e enviar PDF</Button>
          </form>
        ) : null}
        {b.attention ? (
          <form action={resolveAttentionAction}>
            <input type="hidden" name="id" value={b.id} />
            <input type="hidden" name="date" value={date} />
            <Button size="sm" variant="outline">
              Já resolvi
            </Button>
          </form>
        ) : null}
        {b.status !== "cancelado" ? (
          <form action={cancelBookingAction}>
            <input type="hidden" name="id" value={b.id} />
            <input type="hidden" name="date" value={date} />
            <Button size="sm" variant="ghost">
              Cancelar horário
            </Button>
          </form>
        ) : null}
      </div>
    </li>
  );
}

function JumpParkSection({ title, empty, result }: { title: string; empty: string; result: JumpParkAgenda }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-base font-semibold text-foreground">{title}</h2>
      {!result.ok ? <p className="text-sm text-warning">{JUMPPARK_OFF[result.reason]}</p> : null}
      {result.ok && result.appointments.length === 0 ? <p className="text-sm text-foreground-muted">{empty}</p> : null}
      {result.ok && result.appointments.length > 0 ? (
        <ul className="flex flex-col gap-3">
          {result.appointments.map((a) => (
            <li key={a.id} className="rounded-xl border border-border p-4">
              <p className="font-medium text-foreground">
                {a.time} · {a.customerName ?? a.vehicle ?? "Sem nome"}
              </p>
              <p className="text-sm text-foreground-muted">{[a.customerName ? a.vehicle : null, a.plate, ...a.services, a.situation].filter(Boolean).join(" · ")}</p>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/** Agenda dos pedidos do WhatsApp. Fora do menu e só para administrador, até o gestor liberar. */
export default async function AgendamentosPage({ searchParams }: { searchParams: Promise<{ date?: string; erro?: string }> }) {
  const params = await searchParams;
  const now = new Date();
  const today = saoPauloDateISO(now);
  const date = params.date && isValidIsoDate(params.date) ? params.date : today;
  const store = getBookingStore();
  if (!store) return <EmptyState title="Banco indisponível" description="Os agendamentos aparecem aqui quando o banco estiver configurado." />;

  const [bookings, attention, jumpPark] = await Promise.all([store.listByDate(date), store.listNeedingAttention(today), loadJumpParkDay(date)]);
  const free = freeSlots(date, mergeUse(bookings.filter((b) => b.status !== "escolhendo_horario"), jumpPark.use), now);
  const day = longDate(date);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Agendamentos do WhatsApp" description={MODE[bookingMode()]} />
      {params.erro ? (
        <p role="alert" className="rounded-lg border border-warning/40 p-3 text-sm text-warning">
          {params.erro.slice(0, 200)}
        </p>
      ) : null}

      {attention.length > 0 ? (
        <section className="flex flex-col gap-3">
          <h2 className="text-base font-semibold text-foreground">Precisa de você ({attention.length})</h2>
          <ul className="flex flex-col gap-3">
            {attention.map((b) => (
              <BookingCard key={b.id} b={b} date={date} />
            ))}
          </ul>
        </section>
      ) : null}

      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-foreground">{day.charAt(0).toUpperCase() + day.slice(1)}</h2>
          <nav className="flex gap-2">
            <Button asChild size="sm" variant="outline">
              <Link href={`/agendamentos?date=${addDaysIso(date, -1)}`}>Dia anterior</Link>
            </Button>
            <Button asChild size="sm" variant="outline">
              <Link href={`/agendamentos?date=${addDaysIso(date, 1)}`}>Próximo dia</Link>
            </Button>
          </nav>
        </div>
        <p className="text-sm text-foreground-muted">
          {free.length > 0 ? `Horários com vaga: ${free.join(", ")}` : slotsFor(date).length === 0 ? `Fechado${CLOSED_DATES[date] ? ` (${CLOSED_DATES[date]})` : ""}` : "Sem vagas neste dia"}
        </p>
        {bookings.length > 0 ? (
          <ul className="flex flex-col gap-3">
            {bookings.map((b) => (
              <BookingCard key={b.id} b={b} date={date} />
            ))}
          </ul>
        ) : (
          <EmptyState title="Nenhum agendamento neste dia" />
        )}
      </section>

      {jumpPark.arrivals ? <JumpParkSection title="Carros que chegaram hoje (JumpPark)" empty="Nenhum carro deu entrada para lavação hoje." result={jumpPark.arrivals} /> : null}
      <JumpParkSection title="Agenda do JumpPark" empty="Nada marcado no JumpPark neste dia." result={jumpPark.agenda} />

      {free.length > 0 ? (
        <section className="flex flex-col gap-3">
          <h2 className="text-base font-semibold text-foreground">Lançar horário marcado pela equipe</h2>
          <form action={addBookingAction} className="grid gap-3 sm:grid-cols-2">
            <input type="hidden" name="date" value={date} />
            <label className="text-sm text-foreground-muted">
              Horário
              <select name="time" className={FIELD}>
                {free.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </label>
            <label className="text-sm text-foreground-muted">
              Veículo
              <input name="vehicle" required maxLength={80} className={FIELD} />
            </label>
            <label className="text-sm text-foreground-muted">
              Cliente
              <input name="name" maxLength={80} className={FIELD} />
            </label>
            <label className="text-sm text-foreground-muted">
              Telefone
              <input name="phone" type="tel" className={FIELD} />
            </label>
            <label className="text-sm text-foreground-muted sm:col-span-2">
              Serviço
              <input name="services" maxLength={120} className={FIELD} />
            </label>
            <div>
              <Button>Lançar horário</Button>
            </div>
          </form>
          <p className="text-xs text-foreground-muted">Lançar aqui ocupa a vaga e não envia mensagem ao cliente.</p>
        </section>
      ) : null}
    </div>
  );
}
