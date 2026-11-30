import { NextResponse } from "next/server"
import { checkAuth } from "@/lib/auth-check"
import { getZapiCredsForUser, zapiAlvo } from "@/lib/zapi"

interface ZapiStatusResponse {
  connected?:            boolean
  smartphoneConnected?:  boolean
  error?:                string
  value?: {
    connected?:           boolean
    smartphoneConnected?: boolean
  }
}

export async function POST() {
  const auth = await checkAuth()
  if (!auth.authenticated) return auth.response

  const creds = await getZapiCredsForUser(auth.userId)
  if (!creds) {
    return NextResponse.json({
      ok: false,
      error: "Credenciais não configuradas. Preencha o ID e o token, salve e teste de novo.",
    })
  }

  try {
    const alvo = zapiAlvo(creds, "status")
    const res = await fetch(alvo.url, { method: "GET", headers: alvo.headers })

    if (!res.ok) {
      const text = await res.text().catch(() => `HTTP ${res.status}`)
      // O Omni não informa o status do WhatsApp Web pela camada de compatibilidade (422).
      // Essa resposta só vem depois de aceitar a chave e achar o canal, então as credenciais estão certas.
      if (alvo.omni && res.status === 422 && /not available/i.test(text)) {
        return NextResponse.json({ ok: true, semStatus: true })
      }
      return NextResponse.json({ ok: false, error: `${alvo.omni ? "Omni" : "Z-API"} retornou ${res.status}: ${text.slice(0, 200)}` })
    }

    const data = await res.json() as ZapiStatusResponse
    const connected           = data.connected           ?? data.value?.connected           ?? false
    const smartphoneConnected = data.smartphoneConnected ?? data.value?.smartphoneConnected ?? false

    return NextResponse.json({ ok: true, connected, smartphoneConnected })
  } catch (e) {
    console.error("[zapi-test]", e)
    return NextResponse.json({ ok: false, error: "Não foi possível falar com o servidor de WhatsApp." })
  }
}
