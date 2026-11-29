import { NextRequest, NextResponse } from "next/server"
import { checkAuth } from "@/lib/auth-check"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { erroInterno } from "@/lib/api-erro"

function errMsg(e: unknown) { return e instanceof Error ? e.message : String(e) }

const CAMPOS = [
  "meta_faturamento", "meta_novos_pacientes", "meta_consultas_mes", "meta_leads", "meta_conteudos", "meta_ticket_medio",
  "realizado_faturamento", "realizado_pacientes", "realizado_consultas", "objetivo_principal", "plano_ia",
] as const

// Início e fim (exclusivo) do mês "AAAA-MM" em UTC, para contar leads criados no período.
function intervaloMes(mesAno: string): [string, string] | null {
  const m = /^(\d{4})-(\d{2})$/.exec(mesAno)
  if (!m) return null
  const a = Number(m[1]), mes = Number(m[2])
  if (mes < 1 || mes > 12) return null
  return [new Date(Date.UTC(a, mes - 1, 1)).toISOString(), new Date(Date.UTC(a, mes, 1)).toISOString()]
}

function mesAtual() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`
}

export async function GET(req: NextRequest) {
  const auth = await checkAuth()
  if (!auth.authenticated) return auth.response

  const mesAno = req.nextUrl.searchParams.get("mes_ano") ?? mesAtual()

  try {
    const supabase = createSupabaseServerClient()
    const { data, error } = await supabase
      .from("metas_mensais")
      .select("*")
      .eq("user_id", auth.userId)
      .eq("mes_ano", mesAno)
      .maybeSingle()

    if (error) return erroInterno("[metas]", error)

    // Leads realizados no mês vêm do CRM; não são digitados nem gravados em metas_mensais.
    let realizadoLeads = 0
    const intervalo = intervaloMes(mesAno)
    if (intervalo) {
      const { count } = await supabase
        .from("crm_leads")
        .select("id", { count: "exact", head: true })
        .eq("user_id", auth.userId)
        .gte("created_at", intervalo[0])
        .lt("created_at", intervalo[1])
      realizadoLeads = count ?? 0
    }
    return NextResponse.json({ ...(data ?? { mes_ano: mesAno }), realizado_leads: realizadoLeads })
  } catch (e) {
    return erroInterno("[metas]", e)
  }
}

export async function POST(req: NextRequest) {
  const auth = await checkAuth()
  if (!auth.authenticated) return auth.response

  try {
    const body     = await req.json()
    const mesAno   = typeof body.mes_ano === "string" && intervaloMes(body.mes_ano) ? body.mes_ano : mesAtual()
    const campos: Record<string, unknown> = {}
    for (const c of CAMPOS) if (body[c] !== undefined) campos[c] = body[c]
    const supabase = createSupabaseServerClient()

    const { data, error } = await supabase
      .from("metas_mensais")
      .upsert({ ...campos, mes_ano: mesAno, user_id: auth.userId }, { onConflict: "user_id,mes_ano" })
      .select()
      .single()

    if (error) return erroInterno("[metas]", error)
    return NextResponse.json(data)
  } catch (e) {
    return erroInterno("[metas]", e)
  }
}
