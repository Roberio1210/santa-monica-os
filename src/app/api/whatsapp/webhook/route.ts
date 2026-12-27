import { NextResponse } from "next/server";
import { loadWebhookVerifyToken, loadWebhookAppSecret } from "@/lib/integrations/whatsapp/config";
import { verifyWebhookSubscription, verifyMetaWebhookSignature, parseInboundWhatsAppPayload, parseWhatsAppStatusUpdates } from "@/lib/integrations/whatsapp/webhook";
import { normalizeBrazilianPhoneToE164 } from "@/lib/integrations/whatsapp/phone";
import { recordInboundMessage } from "@/lib/management/inboundMessages";
import { resolveWhatsAppAdminActor } from "@/lib/zezinho/generative/orchestrator";
import { handleAdminConversationalMessage } from "@/lib/zezinho/generative/whatsappConversation";
import { recordDeliveryStatusUpdate, isKnownDeliveryStatus } from "@/lib/management/whatsappConversations";
import { maskPhone } from "@/lib/utils/mask";
import { canUseBooking } from "@/lib/booking/config";
import { handleBookingInbound } from "@/lib/booking/flow";
import { getBookingDeps } from "@/lib/booking/runtime";

/**
 * Missão Z6.2 (seção 8) — endpoint do webhook oficial da Meta. Rota pública (ver `PUBLIC_PATHS` em
 * `middleware.ts`, mesmo padrão de `/api/jumppark/sync`/`/api/stone/sync`, que usam `CRON_SECRET`
 * no lugar de Basic Auth) — a autenticação aqui é a própria assinatura da Meta
 * (`X-Hub-Signature-256`), nunca Basic Auth.
 *
 * Missão Z6.3 (achado real desta missão, corrigido aqui) — GET e POST usam SÓ a configuração
 * mínima que cada um precisa (`loadWebhookVerifyToken`/`loadWebhookAppSecret`), nunca
 * `loadWhatsappCloudApiConfig()` (que exige `WHATSAPP_ENABLED=true` + as credenciais de envio).
 * Isso é o que permite a Meta confirmar a URL de callback na "Etapa 2" do painel SEM habilitar
 * envio real — a implementação anterior exigia `WHATSAPP_ENABLED=true` até para o GET de
 * verificação, o que teria forçado a habilitar envio só para validar o webhook. `WHATSAPP_ENABLED`
 * continua controlando exclusivamente o ENVIO (`cloudApiChannel.ts`), nunca o recebimento.
 *
 * GET: responde com base só no `WHATSAPP_WEBHOOK_VERIFY_TOKEN` configurado. Sem essa variável,
 * 404 (nada para verificar). Token errado, 403. Nunca revela o valor esperado em nenhuma resposta.
 *
 * POST: exige `WHATSAPP_APP_SECRET` configurado para processar qualquer evento — sem ele, 503
 * (fail closed: sem segredo não há como autenticar o remetente, então nenhum payload é sequer
 * lido além do necessário para responder). Com o segredo configurado, assinatura inválida -> 401.
 *
 * Nenhuma mensagem recebida aciona qualquer ação administrativa aqui — só grava em
 * `inbound_messages` (idempotente por `externalMessageId`) e loga se o remetente foi reconhecido
 * como admin. A única resposta automática a cliente é a do agendamento
 * (`src/lib/booking/`), desligada por padrão (`BOOKING_WHATSAPP_MODE`).
 *
 * Missão Z6.4 — observabilidade segura: cada mensagem persistida gera uma linha de log
 * estruturada (timestamp, provider, external_message_id, tipo, telefone MASCARADO, customer_id,
 * se foi inserção nova ou duplicata) — nunca o texto da mensagem, nunca o telefone completo, nunca
 * token/app secret.
 *
 * Missão Z6.5 — `resolveWhatsAppAdminActor` (orquestrador) resolve, a partir do telefone JÁ
 * VERIFICADO (assinatura validada acima, nunca do texto da mensagem), se o remetente é um admin
 * cadastrado em `whatsapp_admin_numbers`.
 *
 * Missão Z6.6 — só para remetentes reconhecidos como admin (número fora da allowlist NUNCA chega
 * a este bloco — a checagem estrutural acontece aqui, na entrada, antes de qualquer coisa),
 * `handleAdminConversationalMessage` (mesmo Zézinho da sessão Web, `toolPolicy:
 * "conversational_read_only"` — nenhuma ferramenta com efeito colateral) gera e, se
 * `WHATSAPP_ENABLED` estiver habilitado, envia a resposta. Prevenção de loop: uma mensagem cujo
 * remetente é o PRÓPRIO número comercial (`value.metadata.display_phone_number`) é descartada
 * antes de qualquer processamento — nunca é tratada como mensagem de cliente/admin.
 *
 * Missão Z6.7 (achado real: "accepted" ≠ entregue) — processa também `value.statuses[]` (evento
 * assíncrono de entrega: sent/delivered/read/failed), num bloco totalmente independente do
 * processamento de `messages[]` — cada bloco tem seu próprio try/catch, um nunca impede o outro
 * de rodar, e nenhum dos dois impede a resposta 200 final. Correlaciona pelo wamid de SAÍDA
 * (`externalMessageId`), nunca pelo wamid de entrada. Um `status` fora dos 4 valores documentados
 * pela Meta é logado e ignorado, nunca gravado (a coluna é um enum estrito).
 */

export async function GET(request: Request) {
  const verifyToken = loadWebhookVerifyToken();
  if (!verifyToken) {
    return new NextResponse("Webhook não configurado neste ambiente (verify token ausente).", { status: 404 });
  }

  const url = new URL(request.url);
  const challenge = verifyWebhookSubscription(
    {
      mode: url.searchParams.get("hub.mode"),
      token: url.searchParams.get("hub.verify_token"),
      challenge: url.searchParams.get("hub.challenge"),
    },
    verifyToken,
  );

  if (!challenge) {
    return new NextResponse("Token de verificação inválido.", { status: 403 });
  }

  return new NextResponse(challenge, { status: 200 });
}

export async function POST(request: Request) {
  const appSecret = loadWebhookAppSecret();
  if (!appSecret) {
    return NextResponse.json({ error: "Webhook ainda não está pronto para receber eventos (assinatura não configurada neste ambiente)." }, { status: 503 });
  }

  // Corpo BRUTO, nunca `request.json()` direto — a assinatura é calculada sobre os bytes exatos recebidos.
  const rawBody = await request.text();
  const signature = request.headers.get("x-hub-signature-256");
  if (!verifyMetaWebhookSignature(rawBody, signature, appSecret)) {
    return NextResponse.json({ error: "Assinatura inválida." }, { status: 401 });
  }

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Payload inválido (JSON malformado)." }, { status: 400 });
  }

  // Missão Z6.7 — messages[] e statuses[] são processados em blocos independentes: um erro
  // inesperado em qualquer mensagem individual (ou no processamento de status) nunca impede o
  // outro array de ser processado, e nunca derruba a resposta 200 que a Meta espera.
  try {
    const parsedMessages = parseInboundWhatsAppPayload(body);
    for (const parsed of parsedMessages) {
      const phoneE164 = normalizeBrazilianPhoneToE164(parsed.phoneRaw);
      if (!phoneE164) continue; // nunca persiste um telefone que não conseguimos validar

      // Missão Z6.6 (seção 9, prevenção de loop) — uma mensagem "de" o próprio número comercial
      // nunca é processada como mensagem de cliente/admin. Descartada ANTES de persistir.
      const businessPhoneE164 = normalizeBrazilianPhoneToE164(parsed.businessPhoneRaw);
      if (businessPhoneE164 && businessPhoneE164 === phoneE164) {
        console.log(JSON.stringify({ scope: "whatsapp-webhook-inbound", loggedAt: new Date().toISOString(), status: "descartada_auto_mensagem_bloqueio_loop", externalMessageId: parsed.externalMessageId }));
        continue;
      }

      const record = await recordInboundMessage({
        phoneE164,
        externalMessageId: parsed.externalMessageId,
        messageType: parsed.type,
        textBody: parsed.textBody,
        receivedAt: parsed.receivedAt,
      });

      // Agendamento vem antes do Zézinho: um "sim" do gestor ao próprio agendamento não é pergunta para a IA.
      let bookingAction: string | null = null;
      if (record.wasNewInsert && canUseBooking(record.phoneE164)) {
        try {
          const deps = getBookingDeps();
          const booking = deps ? await handleBookingInbound(deps, { phoneE164: record.phoneE164, messageId: record.externalMessageId, textBody: record.textBody, receivedAt: new Date(record.receivedAt) }) : null;
          if (booking?.handled) bookingAction = booking.action;
        } catch (error) {
          // Falha no agendamento nunca impede as outras mensagens do lote.
          bookingAction = "erro";
          console.log(JSON.stringify({ scope: "booking", loggedAt: new Date().toISOString(), status: "erro_no_agendamento", externalMessageId: record.externalMessageId, errorName: error instanceof Error ? error.constructor.name : "unknown" }));
        }
      }

      // Missão Z6.5 — resolve identidade (telefone verificado -> actor), nunca do texto da mensagem.
      const adminActor = await resolveWhatsAppAdminActor(record.phoneE164);

      // Missão Z6.6 — só entra no fluxo conversacional quem já foi reconhecido como admin, e só
      // numa entrega NOVA (uma duplicata já foi tratada por `recordInboundMessage`; evita round-trip
      // redundante — `handleAdminConversationalMessage` tem sua própria idempotência de saída de
      // qualquer forma, então isto é só uma otimização, nunca uma segunda camada de correção).
      let conversation: { replied: boolean; reason: string; outboundReplyId: string | null; toolsCalled: string[] } | null = null;
      if (adminActor && record.wasNewInsert && bookingAction === null) {
        conversation = await handleAdminConversationalMessage({
          phoneE164: record.phoneE164,
          actor: adminActor,
          inboundExternalMessageId: record.externalMessageId,
          textBody: record.textBody,
        });
      }

      // Missão Z6.4 — observabilidade segura: nunca loga texto da mensagem, telefone completo, token ou app secret.
      console.log(
        JSON.stringify({
          scope: "whatsapp-webhook-inbound",
          loggedAt: new Date().toISOString(),
          provider: "meta_whatsapp_cloud_api",
          externalMessageId: record.externalMessageId,
          messageType: record.messageType,
          phoneMasked: maskPhone(record.phoneE164),
          customerId: record.customerId,
          receivedAt: record.receivedAt,
          wasNewInsert: record.wasNewInsert,
          status: record.wasNewInsert ? "recebida_e_persistida" : "duplicada_ignorada_idempotencia",
          remetenteReconhecidoComoAdmin: adminActor !== null,
          adminActorId: adminActor?.id ?? null,
          bookingAction,
          conversationalReplied: conversation?.replied ?? null,
          conversationalReason: conversation?.reason ?? null,
          conversationalToolsCalled: conversation?.toolsCalled ?? null,
        }),
      );
    }
  } catch (error) {
    console.log(JSON.stringify({ scope: "whatsapp-webhook-inbound", loggedAt: new Date().toISOString(), status: "erro_inesperado_no_processamento_de_mensagens", errorName: error instanceof Error ? error.constructor.name : "unknown" }));
  }

  // Missão Z6.7 — processamento de status assíncrono da Meta (value.statuses[]), independente do
  // bloco de mensagens acima. Correlaciona pelo wamid de SAÍDA (`externalMessageId` em
  // `whatsapp_outbound_replies`) — nunca confunde com o wamid do inbound que originou a resposta.
  try {
    const parsedStatuses = parseWhatsAppStatusUpdates(body);
    for (const update of parsedStatuses) {
      if (!isKnownDeliveryStatus(update.status)) {
        console.log(JSON.stringify({ scope: "whatsapp-status-update", loggedAt: new Date().toISOString(), wamid: update.wamid, status: update.status, outcome: "status_desconhecido_ignorado" }));
        continue;
      }

      const firstError = update.errors[0] ?? null;
      const result = await recordDeliveryStatusUpdate({
        wamid: update.wamid,
        status: update.status,
        error: firstError,
        rawErrors: update.errors.length > 0 ? update.errors : null,
      });

      // Nunca loga telefone completo, token ou app secret — só o recipient_id mascarado e o resultado estruturado do erro (nunca credencial).
      console.log(
        JSON.stringify({
          scope: "whatsapp-status-update",
          loggedAt: new Date().toISOString(),
          wamid: update.wamid,
          status: update.status,
          recipientIdMasked: update.recipientId ? maskPhone(update.recipientId) : null,
          correlationFound: result.correlationFound,
          outboundReplyId: result.outboundReplyId,
          hasError: update.errors.length > 0,
          errorCode: firstError?.code ?? null,
          errorTitle: firstError?.title ?? null,
        }),
      );
    }
  } catch (error) {
    console.log(JSON.stringify({ scope: "whatsapp-status-update", loggedAt: new Date().toISOString(), status: "erro_inesperado_no_processamento_de_status", errorName: error instanceof Error ? error.constructor.name : "unknown" }));
  }

  // A Meta exige 200 rápido mesmo quando o payload não tinha mensagem relevante (ex.: eventos de status/entrega).
  return NextResponse.json({ status: "ok" });
}
