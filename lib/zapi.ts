import { lerConfig } from "@/lib/cripto-config"
import { createSupabaseServiceClient } from "@/lib/supabase-service"

type ZapiResult = { ok: boolean; error?: string }

/**
 * Duas formas de falar com a Z-API:
 * - clássica: https://api.z-api.io/instances/{id}/token/{token}/..., cabeçalho Client-Token (opcional)
 * - Omni (camada de compatibilidade): https://zapi.omni.z-api.io/channels/{canal}/token/{token}/..., cabeçalho Authorization: Bearer {chave secreta}
 * Com omniSecret preenchida, usa o Omni.
 */
export interface ZapiCreds { instanceId: string; token: string; clientToken?: string; omniSecret?: string }

const BASE_CLASSICA = "https://api.z-api.io"
const BASE_OMNI     = "https://zapi.omni.z-api.io"

export function zapiAlvo(c: ZapiCreds, rota: string): { url: string; headers: Record<string, string>; omni: boolean } {
  const headers: Record<string, string> = { "Content-Type": "application/json" }
  if (c.omniSecret) {
    headers.Authorization = `Bearer ${c.omniSecret}`
    return { url: `${BASE_OMNI}/channels/${c.instanceId}/token/${c.token}/${rota}`, headers, omni: true }
  }
  if (c.clientToken) headers["Client-Token"] = c.clientToken
  return { url: `${BASE_CLASSICA}/instances/${c.instanceId}/token/${c.token}/${rota}`, headers, omni: false }
}

/** Credenciais salvas pelo usuário em Integrações; sem elas, as variáveis do servidor. Nunca mistura as duas origens. */
export async function getZapiCredsForUser(userId: string): Promise<ZapiCreds | null> {
  const supabase = createSupabaseServiceClient()
  const { data } = await supabase
    .from("integracoes_usuario")
    .select("config")
    .eq("user_id", userId)
    .eq("tipo", "zapi")
    .eq("ativo", true)
    .maybeSingle()

  const cfg = lerConfig(data?.config) as { instance_id?: string; token?: string; client_token?: string; omni_secret?: string }
  if (cfg.instance_id && cfg.token) {
    return { instanceId: cfg.instance_id, token: cfg.token, clientToken: cfg.client_token || undefined, omniSecret: cfg.omni_secret || undefined }
  }
  const instanceId = process.env.ZAPI_INSTANCE_ID
  const token      = process.env.ZAPI_TOKEN
  if (!instanceId || !token) return null
  return { instanceId, token, clientToken: process.env.ZAPI_CLIENT_TOKEN || undefined, omniSecret: process.env.ZAPI_OMNI_SECRET || undefined }
}

export async function enviarTextoZapi(creds: ZapiCreds, phone: string, message: string): Promise<ZapiResult & { id?: string }> {
  try {
    const alvo = zapiAlvo(creds, "send-text")
    const res = await fetch(alvo.url, {
      method:  "POST",
      headers: alvo.headers,
      body:    JSON.stringify({ phone: phone.replace(/\D/g, ""), message }),
    })
    const data = await res.json().catch(() => null) as { message?: string; error?: string; zaapId?: string; messageId?: string } | null
    if (!res.ok) return { ok: false, error: data?.message ?? data?.error ?? `Erro Z-API ${res.status}` }
    return { ok: true, id: data?.zaapId ?? data?.messageId }
  } catch (e) {
    return { ok: false, error: String(e) }
  }
}

export async function sendZapiForUser(userId: string, phone: string, message: string): Promise<ZapiResult> {
  const creds = await getZapiCredsForUser(userId)
  if (!creds) return { ok: false, error: "Z-API não configurada" }
  return enviarTextoZapi(creds, phone, message)
}
