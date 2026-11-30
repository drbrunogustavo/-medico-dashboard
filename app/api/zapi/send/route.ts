import { NextRequest, NextResponse } from "next/server"
import { checkAuth } from "@/lib/auth-check"
import { erroInterno } from "@/lib/api-erro"
import { enviarTextoZapi, getZapiCredsForUser } from "@/lib/zapi"

export async function POST(req: NextRequest) {
  const auth = await checkAuth()
  if (!auth.authenticated) return auth.response

  const creds = await getZapiCredsForUser(auth.userId)
  if (!creds) {
    return NextResponse.json(
      { error: "WhatsApp não configurado. Preencha a Z-API em Configurações, Integrações." },
      { status: 503 }
    )
  }

  const body = await req.json().catch(() => null) as { phone?: string; message?: string } | null
  const phone   = body?.phone
  const message = body?.message

  if (!phone?.trim() || !message?.trim()) {
    return NextResponse.json({ error: "phone e message são obrigatórios" }, { status: 400 })
  }

  try {
    const r = await enviarTextoZapi(creds, phone, message)
    if (!r.ok) return NextResponse.json({ error: r.error ?? "Não foi possível enviar a mensagem." }, { status: 502 })
    return NextResponse.json({ success: true, zaapId: r.id })
  } catch (e) {
    console.error("[api/zapi/send]", e)
    return erroInterno("[zapi/send]", e)
  }
}
