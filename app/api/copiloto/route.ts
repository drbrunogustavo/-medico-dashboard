import { NextRequest, NextResponse } from "next/server"
import { checkAuth } from "@/lib/auth-check"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { getMedxClientForUser, getPacienteById } from "@/lib/medx"
import { AI_MODEL } from "@/lib/ai-config"
import { getAnthropicClient, captureAnthropicError } from "@/lib/anthropic"
import { logAiUsage } from "@/lib/log-ai-usage"
import { checkAiRateLimit } from "@/lib/rate-limit"
import { originGuard } from "@/lib/check-origin"


// eslint-disable-next-line @typescript-eslint/no-explicit-any
function parseAIJson(text: string): any {
  try { return JSON.parse(text) } catch { /* continua */ }
  const stripped = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/i, "").trim()
  try { return JSON.parse(stripped) } catch { /* continua */ }
  const m1 = stripped.match(/\{[\s\S]*\}/)
  if (m1) { try { return JSON.parse(m1[0]) } catch { /* continua */ } }
  const m2 = stripped.match(/\[[\s\S]*\]/)
  if (m2) { try { return JSON.parse(m2[0]) } catch { /* continua */ } }
  throw new Error(`IA retornou resposta n\u00e3o parse\u00e1vel como JSON: ${text.slice(0, 120)}\u2026`)
}
export const maxDuration = 60

function buildSystemPrompt(especialidade: string): string {
  return `Você é o Copiloto de Consulta do PRAXIS — assistente clínico especialista em ${especialidade}.\nRetorne APENAS JSON válido, sem markdown, sem texto antes ou depois do JSON.`
}

async function getMemoriaContext(userId: string, protocoloId?: string): Promise<string> {
  try {
    const supabase = createSupabaseServerClient()
    const parts: string[] = []

    if (protocoloId) {
      // Protocolo específico selecionado — injeta com prioridade, substitui favoritos automáticos
      const [{ data: protocolo }, { data: conhecimento }] = await Promise.all([
        supabase.from("memoria_clinica").select("titulo,conteudo").eq("id", protocoloId).eq("user_id", userId).single(),
        supabase.from("memoria_clinica").select("titulo,conteudo").eq("user_id", userId).eq("tipo", "conhecimento").limit(5),
      ])
      if (protocolo) parts.push(`PROTOCOLO APLICADO — ${(protocolo as { titulo: string; conteudo: string }).titulo}:\n${(protocolo as { titulo: string; conteudo: string }).conteudo.slice(0, 1500)}`)
      if (conhecimento?.length) parts.push("BASE DE CONHECIMENTO:\n" + conhecimento.map(d => `• ${(d as { titulo: string; conteudo: string }).titulo}: ${(d as { titulo: string; conteudo: string }).conteudo.slice(0, 300)}`).join("\n"))
    } else {
      // Comportamento padrão: todos os favoritos (limite 600 chars)
      const [{ data: conhecimento }, { data: protocolos }] = await Promise.all([
        supabase.from("memoria_clinica").select("titulo,conteudo").eq("user_id", userId).eq("tipo", "conhecimento").limit(5),
        supabase.from("memoria_clinica").select("titulo,conteudo").eq("user_id", userId).eq("tipo", "protocolo").eq("favorito", true).limit(3),
      ])
      if (conhecimento?.length) parts.push("BASE DE CONHECIMENTO:\n" + conhecimento.map(d => `• ${(d as { titulo: string; conteudo: string }).titulo}: ${(d as { titulo: string; conteudo: string }).conteudo.slice(0, 300)}`).join("\n"))
      if (protocolos?.length) parts.push("PROTOCOLOS ATIVOS:\n" + protocolos.map(d => `• ${(d as { titulo: string; conteudo: string }).titulo}: ${(d as { titulo: string; conteudo: string }).conteudo.slice(0, 600)}`).join("\n"))
    }

    return parts.length ? "\n\n" + parts.join("\n\n") : ""
  } catch (e) { console.error("[copiloto/route] getMemoriaContext falhou:", e); return "" }
}

function errMsg(e: unknown): string {
  if (e instanceof Error) return e.message
  return String(e)
}

// ── GET: fetch history ────────────────────────────────────────────────────────

export async function GET(req: NextRequest) {
  const auth = await checkAuth()
  if (!auth.authenticated) return auth.response

  try {
    const supabase = createSupabaseServerClient()

    if (req.nextUrl.searchParams.get("rascunho")) {
      const { data, error } = await supabase
        .from("copiloto_rascunhos")
        .select("paciente_id, paciente_nome, tipo_consulta, relato, dados, updated_at")
        .eq("user_id", auth.userId)
        .maybeSingle()
      if (error) {
        console.error("[api/copiloto GET rascunho]", error.message)
        return NextResponse.json({ error: "Erro ao processar solicitação" }, { status: 500 })
      }
      return NextResponse.json(data ?? null)
    }

    const { data, error } = await supabase
      .from("copiloto_historico")
      .select("id, paciente_id, paciente_nome, tipo_consulta, relato, resultado, created_at, medx_enviado_em, salvo_em")
      .eq("user_id", auth.userId)
      .order("created_at", { ascending: false })
      .limit(10)

    if (error) {
      console.error("[api/copiloto GET]", error.message)
      return NextResponse.json({ error: "Erro ao processar solicitação" }, { status: 500 })
    }
    return NextResponse.json(data ?? [])
  } catch (e) {
    captureAnthropicError(e, "/api/copiloto")
    console.error("[api/copiloto GET]", e)
    return NextResponse.json({ error: "Erro ao processar solicitação" }, { status: 500 })
  }
}

// ── DELETE: remove history entry ──────────────────────────────────────────────

export async function DELETE(req: NextRequest) {
  const originErr = originGuard(req)
  if (originErr) return originErr

  const auth = await checkAuth()
  if (!auth.authenticated) return auth.response

  const id = req.nextUrl.searchParams.get("id")
  if (!id) return NextResponse.json({ error: "id obrigatório" }, { status: 400 })

  try {
    const supabase = createSupabaseServerClient()
    const { error } = await supabase
      .from("copiloto_historico")
      .delete()
      .eq("id", id)
      .eq("user_id", auth.userId)

    if (error) {
      console.error("[api/copiloto DELETE]", error.message)
      return NextResponse.json({ error: "Erro ao processar solicitação" }, { status: 500 })
    }
    return NextResponse.json({ ok: true })
  } catch (e) {
    captureAnthropicError(e, "/api/copiloto")
    console.error("[api/copiloto DELETE]", e)
    return NextResponse.json({ error: "Erro ao processar solicitação" }, { status: 500 })
  }
}

// ── POST: gerar, salvar (Praxis + MedX) ou guardar rascunho ───────────────────────────────────────────

const curto = (v: unknown, max: number): string | undefined =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined

export async function POST(req: NextRequest) {
  const originErr = originGuard(req)
  if (originErr) return originErr

  const auth = await checkAuth()
  if (!auth.authenticated) return auth.response
  const client = getAnthropicClient()

  const action = req.nextUrl.searchParams.get("action") ?? "gerar"

  try {
    if (action === "rascunho") {
      const b = await req.json().catch(() => null) as Record<string, unknown> | null
      const relato = typeof b?.relato === "string" ? b.relato.slice(0, 20000) : ""
      const dados  = typeof b?.dados  === "string" ? b.dados.slice(0, 8000)   : ""
      const sb = createSupabaseServerClient()
      if (!relato.trim() && !dados.trim()) {
        await sb.from("copiloto_rascunhos").delete().eq("user_id", auth.userId)
        return NextResponse.json({ ok: true })
      }
      const { error } = await sb.from("copiloto_rascunhos").upsert({
        user_id:       auth.userId,
        paciente_id:   curto(b?.pacienteId, 60) ?? null,
        paciente_nome: curto(b?.nomePaciente, 120) ?? null,
        tipo_consulta: curto(b?.tipoConsulta, 60) ?? null,
        relato,
        dados,
        updated_at:    new Date().toISOString(),
      }, { onConflict: "user_id" })
      if (error) {
        console.error("[api/copiloto rascunho]", error.message)
        return NextResponse.json({ error: "Não foi possível guardar o rascunho." }, { status: 500 })
      }
      return NextResponse.json({ ok: true })
    }

    if (action === "salvar") {
      // Um clique grava na Praxis e no MedX. A Praxis sempre vem primeiro e nunca se perde se o MedX falhar.
      const b = await req.json().catch(() => null) as Record<string, unknown> | null
      const historicoId = curto(b?.historicoId, 60)
      if (!historicoId) return NextResponse.json({ error: "Consulta não encontrada para salvar." }, { status: 400 })
      const edits = (b?.resultado && typeof b.resultado === "object" ? b.resultado : {}) as Record<string, unknown>
      const idPacienteBody = curto(b?.idPaciente, 60)

      const sb = createSupabaseServerClient()
      const { data: row, error: errRow } = await sb
        .from("copiloto_historico")
        .select("id, paciente_id, resultado, medx_enviado_em")
        .eq("id", historicoId).eq("user_id", auth.userId)
        .maybeSingle()
      if (errRow || !row) return NextResponse.json({ error: "Consulta não encontrada." }, { status: 404 })

      const resultado = { ...((row.resultado ?? {}) as Record<string, unknown>) }
      for (const k of ["resumo", "plano", "orientacoes", "prontuario"] as const) {
        const v = curto(edits[k], 20000)
        if (v !== undefined) resultado[k] = v
      }
      const idPaciente = idPacienteBody ?? (row.paciente_id as string | null) ?? ""

      const agora = new Date().toISOString()
      const { error: errUp } = await sb
        .from("copiloto_historico")
        .update({ resultado, salvo_em: agora, ...(idPacienteBody ? { paciente_id: idPacienteBody } : {}) })
        .eq("id", historicoId).eq("user_id", auth.userId)
      if (errUp) {
        console.error("[api/copiloto salvar]", errUp.message)
        return NextResponse.json({ error: "Não foi possível salvar na Praxis." }, { status: 500 })
      }

      const prontuario = typeof resultado.prontuario === "string" ? resultado.prontuario : ""
      type MedxStatus = "enviado" | "ja_enviado" | "sem_paciente" | "sem_prontuario" | "erro"
      let medx: MedxStatus
      let medxEnviadoEm: string | null = (row.medx_enviado_em as string | null) ?? null

      if (!prontuario) medx = "sem_prontuario"
      else if (!idPaciente) medx = "sem_paciente"
      else if (row.medx_enviado_em) medx = "ja_enviado"
      else {
        // Reserva o envio antes de chamar o MedX: dois cliques ou duas abas não gravam a evolução duas vezes.
        const { data: reserva } = await sb
          .from("copiloto_historico")
          .update({ medx_enviado_em: agora, medx_erro: null })
          .eq("id", historicoId).eq("user_id", auth.userId).is("medx_enviado_em", null)
          .select("id")
        if (!reserva || reserva.length === 0) medx = "ja_enviado"
        else {
          try {
            const cliente = await getMedxClientForUser(auth.userId)
            await cliente.inserirProntuario(prontuario, idPaciente)
            medx = "enviado"
            medxEnviadoEm = agora
          } catch (e) {
            medx = "erro"
            await sb.from("copiloto_historico")
              .update({ medx_enviado_em: null, medx_erro: errMsg(e).slice(0, 300) })
              .eq("id", historicoId).eq("user_id", auth.userId)
            captureAnthropicError(e, "/api/copiloto")
            console.error("[api/copiloto salvar] MedX:", errMsg(e))
          }
        }
      }

      return NextResponse.json({ ok: true, praxis: true, medx, medx_enviado_em: medxEnviadoEm })
    }

    // action === "gerar"
    const bruto = await req.json().catch(() => null) as Record<string, unknown> | null
    const relatoValido = curto(bruto?.relato, 20000)
    if (!relatoValido) return NextResponse.json({ error: "O relato da consulta é obrigatório." }, { status: 400 })
    const body = {
      relato:       relatoValido,
      dados:        curto(bruto?.dados, 8000),
      tipoConsulta: curto(bruto?.tipoConsulta, 60),
      nomePaciente: curto(bruto?.nomePaciente, 120),
      pacienteId:   curto(typeof bruto?.pacienteId === "number" ? String(bruto.pacienteId) : bruto?.pacienteId, 60),
      protocoloId:  curto(bruto?.protocoloId, 60),
    }

    const nome = body.nomePaciente ?? "paciente"
    const tipo = body.tipoConsulta ?? "Consulta"
    const supabase = createSupabaseServerClient()
    const [memoriaCtx, { data: perfilEspec }, { data: planoData }] = await Promise.all([
      getMemoriaContext(auth.userId, body.protocoloId),
      supabase.from("perfis").select("especialidade").eq("user_id", auth.userId).maybeSingle(),
      supabase.from("user_planos").select("plano").eq("user_id", auth.userId).maybeSingle(),
    ])
    const especialidade = (perfilEspec?.especialidade as string | null) || "Clínica Geral"
    const { allowed } = await checkAiRateLimit(auth.userId, planoData?.plano ?? "trial", supabase)
    if (!allowed) {
      return NextResponse.json(
        { error: "Limite mensal de gerações atingido. Faça upgrade do plano." },
        { status: 429 }
      )
    }
    const SYSTEM = buildSystemPrompt(especialidade) + memoriaCtx

    const resp = await client.messages.create({
      model:      AI_MODEL,
      max_tokens: 7500,
      system:     SYSTEM,
      messages: [{
        role:    "user",
        content:
`Dados da consulta${nome !== "paciente" ? ` do(a) ${nome}` : ""}:
Tipo: ${tipo}

RELATO DA CONSULTA:
${body.relato}
${body.dados ? `\nDADOS OBJETIVOS:\n${body.dados}` : ""}

Retorne um JSON com exatamente estas 7 chaves:
{
  "resumo": "Resumo clínico estruturado em 2-3 parágrafos, incluindo quadro clínico, hipóteses diagnósticas e contexto",
  "plano": "Plano terapêutico narrativo: orientações não-farmacológicas, medicações com dose/posologia, data de retorno. Não listar exames aqui.",
  "exames_solicitados": ["Nome do exame 1", "Nome do exame 2"],
  "orientacoes": "Orientações claras e em linguagem acessível para o paciente seguir em casa",
  "followup": {
    "d1": "Mensagem completa e pronta para enviar via WhatsApp no dia seguinte à consulta (D+1)",
    "d7": "Mensagem completa e pronta para enviar via WhatsApp 7 dias após a consulta (D+7)",
    "d30": "Mensagem completa e pronta para enviar via WhatsApp 30 dias após a consulta (D+30)"
  },
  "conteudo": "2-3 ideias de conteúdo para redes sociais baseadas no tema clínico desta consulta, sem identificar o paciente",
  "prontuario": "QUEIXA PRINCIPAL:\\n...\\n\\nHISTÓRIA DA DOENÇA ATUAL:\\n...\\n\\nANTECEDENTES:\\n...\\n\\nEXAME FÍSICO:\\n...\\n\\nHIPÓTESES DIAGNÓSTICAS:\\n...\\n\\nCONDUTA:\\n...\\n\\nRETORNO:\\n..."
}`,
      }],
    })

    logAiUsage({ userId: auth.userId, rota: "copiloto", inputTokens: resp.usage.input_tokens, outputTokens: resp.usage.output_tokens })

    const raw   = (resp.content.find(b => b.type === "text") as { text: string } | undefined)?.text ?? ""
    const clean = raw.replace(/```json\s*/g, "").replace(/```\s*/g, "").trim()
    const start = clean.indexOf("{")
    const end   = clean.lastIndexOf("}")

    if (start === -1 || end === -1) {
      console.error("[api/copiloto] JSON não encontrado:", clean.slice(0, 200))
      return NextResponse.json({ error: "Claude não retornou JSON válido. Tente novamente." }, { status: 502 })
    }

    const parsed = parseAIJson(clean.slice(start, end + 1))

    // Save to history — never fails the response
    let historicoId: string | null = null
    try {
      const { data: ins, error: insErr } = await supabase.from("copiloto_historico").insert({
        user_id:         auth.userId,
        paciente_id:     body.pacienteId   ?? null,
        paciente_nome:   body.nomePaciente ?? null,
        tipo_consulta:   body.tipoConsulta ?? null,
        relato:          body.relato,
        dados_objetivos: body.dados ?? null,
        resultado:       parsed,
      }).select("id").single()
      if (insErr) throw insErr
      historicoId = (ins?.id as string | undefined) ?? null
      // O relato já virou consulta salva: o rascunho deixa de ser necessário.
      await supabase.from("copiloto_rascunhos").delete().eq("user_id", auth.userId)
    } catch (saveErr) {
      captureAnthropicError(saveErr, "/api/copiloto")
      console.error("[api/copiloto] Falha ao salvar histórico:", saveErr)
    }

    // Fire-and-forget: Primeira Consulta → schedule NPS + indicação D+1
    if (
      (body.tipoConsulta?.toLowerCase() === "primeira consulta" ||
       body.tipoConsulta?.toLowerCase() === "nova consulta") &&
      body.nomePaciente
    ) {
      ;(async () => {
        try {
          const sbFF = createSupabaseServerClient()
          // Gerar de novo para o mesmo paciente não duplica as mensagens: se já há pesquisa agendada, não agenda outra.
          const { data: jaAgendado } = await sbFF
            .from("nps_pesquisas").select("id")
            .eq("user_id", auth.userId).eq("paciente_nome", body.nomePaciente)
            .gte("agendado_para", new Date().toISOString()).limit(1)
          if (jaAgendado && jaAgendado.length > 0) return
          const d1   = new Date()
          d1.setDate(d1.getDate() + 1)
          const at = d1.toISOString()

          // Telefone do paciente via MedX — necessário para envio via WhatsApp
          let pacienteTelefone: string | null = null
          if (body.pacienteId) {
            try {
              const contato = await getPacienteById(String(body.pacienteId))
              pacienteTelefone =
                contato?.Telefone ?? contato?.telefone ??
                contato?.Celular  ?? contato?.celular  ??
                contato?.Telefone_Celular ?? contato?.Fone ?? null
            } catch { /* best-effort — telefone não bloqueia o agendamento */ }
          }

          await sbFF.from("nps_pesquisas").insert({
            user_id:           auth.userId,
            paciente_nome:     body.nomePaciente,
            paciente_telefone: pacienteTelefone,
            agendado_para:     at,
          })
          const d7  = new Date(); d7.setDate(d7.getDate() + 7)
          const d30 = new Date(); d30.setDate(d30.getDate() + 30)
          const indicacao   = `Olá, ${body.nomePaciente}! Foi um prazer ter você em consulta. Se você conhece alguém que também pode se beneficiar do nosso cuidado, agradeço muito a sua indicação. Qualquer dúvida, estou à disposição!`
          const mensagemD7  = `Olá, ${body.nomePaciente}! Já se passaram 7 dias desde nossa consulta. Como está se sentindo? Está conseguindo seguir as orientações? Qualquer dúvida, estou à disposição.`
          const mensagemD30 = `Olá, ${body.nomePaciente}! Já faz um mês desde nossa consulta. Que tal marcarmos um retorno para avaliarmos sua evolução? Será um prazer acompanhar seu progresso.`
          await sbFF.from("nurturing_sequencias").insert([
            { user_id: auth.userId, lead_id: null, paciente_telefone: pacienteTelefone, dia: 1,  mensagem: indicacao,   status: "pendente", agendado_para: at },
            { user_id: auth.userId, lead_id: null, paciente_telefone: pacienteTelefone, dia: 7,  mensagem: mensagemD7,  status: "pendente", agendado_para: d7.toISOString() },
            { user_id: auth.userId, lead_id: null, paciente_telefone: pacienteTelefone, dia: 30, mensagem: mensagemD30, status: "pendente", agendado_para: d30.toISOString() },
          ])
        } catch (e) {
          captureAnthropicError(e, "/api/copiloto")
          console.error("[copiloto] primeira-consulta automations:", e)
        }
      })()
    }

    return NextResponse.json(parsed && typeof parsed === "object" && !Array.isArray(parsed) ? { ...parsed, historico_id: historicoId } : parsed)
  } catch (e) {
    captureAnthropicError(e, "/api/copiloto")
    console.error("[api/copiloto]", errMsg(e))
    return NextResponse.json({ error: "Não foi possível processar agora. Tente de novo em instantes." }, { status: 500 })
  }
}
