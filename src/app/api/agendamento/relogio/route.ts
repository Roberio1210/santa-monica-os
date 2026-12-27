import { NextResponse } from "next/server";
import { bookingMode, canUseBooking } from "@/lib/booking/config";
import { runBookingClock } from "@/lib/booking/flow";
import { getBookingDeps } from "@/lib/booking/runtime";

/**
 * Relógio do agendamento: confirma quem não respondeu em 4 horas e refaz envios que falharam.
 * Protegido por `CRON_SECRET`, como `/api/jumppark/sync`. `vercel.json` chama a cada
 * 15 minutos, das 8h às 20h45 de São Paulo (o plano Hobby não permite intervalo menor).
 */
export const maxDuration = 60;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  }
  if (bookingMode() === "desligado") return NextResponse.json({ status: "desligado" });
  const deps = getBookingDeps();
  if (!deps) return NextResponse.json({ error: "Banco indisponível." }, { status: 503 });
  return NextResponse.json({ status: "ok", ...(await runBookingClock(deps, canUseBooking)) });
}
