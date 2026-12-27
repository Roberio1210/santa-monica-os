import "server-only";
import type { WhatsAppCloudApiConfig } from "./config";
import type { WhatsAppSendOutcome } from "./sendText";

const GRAPH_API_VERSION = "v21.0";

/** Detalhe seguro do erro da Meta (nunca contém credencial). */
async function describeError(response: Response): Promise<string> {
  const body = (await response.json().catch(() => null)) as { error?: { message?: string; code?: number } } | null;
  return `HTTP ${response.status}${body?.error ? `: ${body.error.message ?? "sem mensagem"} (code ${body.error.code ?? "?"})` : ""}`;
}

/** Envia um PDF em dois passos da Cloud API: sobe o arquivo e manda a mensagem de documento. */
export async function sendWhatsAppPdf(config: WhatsAppCloudApiConfig, phoneE164: string, file: Uint8Array<ArrayBuffer>, filename: string): Promise<WhatsAppSendOutcome> {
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
      body: JSON.stringify({ messaging_product: "whatsapp", to: phoneE164, type: "document", document: { id: mediaId, filename } }),
    });
    if (!response.ok) return { success: false, result: `Falha ao enviar o PDF (${await describeError(response)}).` };
    const data = (await response.json().catch(() => null)) as { messages?: Array<{ id?: string }> } | null;
    return { success: true, result: "PDF aceito pela Meta.", externalMessageId: data?.messages?.[0]?.id };
  } catch {
    return { success: false, result: "Erro de rede ao enviar o PDF." };
  }
}
