import "server-only";
import type { WhatsAppCloudApiConfig } from "./config";
import type { WhatsAppSendOutcome } from "./sendText";
import type { WhatsAppTemplateRef } from "./templates";

const GRAPH_API_VERSION = "v21.0";

/** Detalhe seguro do erro da Meta (nunca contém credencial). */
async function describeError(response: Response): Promise<string> {
  const body = (await response.json().catch(() => null)) as { error?: { message?: string; code?: number } } | null;
  return `HTTP ${response.status}${body?.error ? `: ${body.error.message ?? "sem mensagem"} (code ${body.error.code ?? "?"})` : ""}`;
}

/** Dois passos da Cloud API: sobe o arquivo e manda a mensagem que o cita. */
async function sendWithPdf(config: WhatsAppCloudApiConfig, phoneE164: string, file: Uint8Array<ArrayBuffer>, filename: string, message: (mediaId: string) => object): Promise<WhatsAppSendOutcome> {
  const base = `https://graph.facebook.com/${GRAPH_API_VERSION}/${config.phoneNumberId}`;
  const headers = { Authorization: `Bearer ${config.accessToken}` };
  try {
    const form = new FormData();
    form.set("messaging_product", "whatsapp");
    form.set("type", "application/pdf");
    form.set("file", new Blob([file], { type: "application/pdf" }), filename);
    const upload = await fetch(`${base}/media`, { method: "POST", headers, body: form });
    if (!upload.ok) return { success: false, result: `Falha ao subir o PDF (${await describeError(upload)}).` };
    const mediaId = ((await upload.json().catch(() => null)) as { id?: string } | null)?.id;
    if (!mediaId) return { success: false, result: "A Meta não devolveu o identificador do PDF." };

    const response = await fetch(`${base}/messages`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", to: phoneE164, ...message(mediaId) }),
    });
    if (!response.ok) return { success: false, result: `Falha ao enviar o PDF (${await describeError(response)}).` };
    const data = (await response.json().catch(() => null)) as { messages?: Array<{ id?: string }> } | null;
    return { success: true, result: "PDF aceito pela Meta.", externalMessageId: data?.messages?.[0]?.id };
  } catch {
    return { success: false, result: "Erro de rede ao enviar o PDF." };
  }
}

export function sendWhatsAppPdf(config: WhatsAppCloudApiConfig, phoneE164: string, file: Uint8Array<ArrayBuffer>, filename: string): Promise<WhatsAppSendOutcome> {
  return sendWithPdf(config, phoneE164, file, filename, (id) => ({ type: "document", document: { id, filename } }));
}

/** Modelo aprovado pela Meta com o PDF no cabeçalho: o único envio aceito fora da janela de 24h. */
export function sendWhatsAppPdfTemplate(config: WhatsAppCloudApiConfig, phoneE164: string, template: WhatsAppTemplateRef, params: string[], file: Uint8Array<ArrayBuffer>, filename: string): Promise<WhatsAppSendOutcome> {
  return sendWithPdf(config, phoneE164, file, filename, (id) => ({
    type: "template",
    template: {
      name: template.name,
      language: { code: template.language },
      components: [
        { type: "header", parameters: [{ type: "document", document: { id, filename } }] },
        { type: "body", parameters: params.map((text) => ({ type: "text", text })) },
      ],
    },
  }));
}
