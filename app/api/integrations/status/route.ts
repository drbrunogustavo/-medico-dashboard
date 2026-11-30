import { NextResponse } from "next/server"
import { checkAuth } from "@/lib/auth-check"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { lerConfig } from "@/lib/cripto-config"

export async function GET() {
  const auth = await checkAuth()
  if (!auth.authenticated) return auth.response

  // Z-API e MedX também funcionam com as credenciais salvas pelo próprio usuário em Integrações.
  const supabase = createSupabaseServerClient()
  const { data } = await supabase
    .from("integracoes_usuario")
    .select("tipo, config")
    .eq("user_id", auth.userId)
    .eq("ativo", true)
    .in("tipo", ["zapi", "medx"])
  const cfg = (tipo: string) => lerConfig(data?.find(r => r.tipo === tipo)?.config) as Record<string, string>
  const z = cfg("zapi")
  const m = cfg("medx")

  return NextResponse.json({
    medx:      !!(process.env.MEDX_URL && process.env.MEDX_INTEGRATION_TOKEN) || !!(m.url && m.integration_token),
    zapi:      !!(process.env.ZAPI_INSTANCE_ID && process.env.ZAPI_TOKEN) || !!(z.instance_id && z.token),
    instagram: !!(process.env.META_ACCESS_TOKEN && process.env.META_IG_USER_ID),
    stripe:    !!(process.env.STRIPE_SECRET_KEY && process.env.STRIPE_PRICE_STARTER_MONTHLY),
    resend:    !!process.env.RESEND_API_KEY,
  })
}
