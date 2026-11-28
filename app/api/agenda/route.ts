import { NextRequest, NextResponse } from "next/server"
import { checkAuth } from "@/lib/auth-check"
import {
  getAgenda, getAgendaByUsuario, getDisponibilidade,
  getUsuariosAgenda, inserirAgendamento, atualizarAgendamento,
} from "@/lib/medx"
import { erroInterno } from "@/lib/api-erro"

// ── MedX → camelCase normalization ────────────────────────────────────────────
// O MedX devolve campos PascalCase/underscore (Inicio, Descricao, Status numérico,
// Id_Agendamento, …). O frontend espera camelCase. Traduzimos aqui, num ponto só.

const STATUS_MAP: Record<number, string> = {
  0:  "Agendado",
  1:  "Desmarcado",
  2:  "Faltou",
  3:  "Primeira Consulta",
  4:  "Retorno",
  5:  "Consulta Nova",
  6:  "Remarcado",
  7:  "Implante Hormonal",
  8:  "Reposição EV/IM",
  9:  "Flebotomia",
  10: "Iniciado Atendimento",
  11: "Finalizado Atendimento",
  12: "Black List",
}

function normalizeMedXAppointment(a: Record<string, unknown>) {
  const descricao    = String(a.Descricao ?? "")
  const nomePaciente = descricao.split(",")[0].trim()
  const inicio       = String(a.Inicio ?? "")
  const statusNum    = Number(a.Status ?? 0)

  return {
    idAgendamento:    String(a.Id_Agendamento ?? ""),
    idContato:        String(a.Id_Paciente ?? ""),
    data:             inicio.split("T")[0] ?? "",
    dataAgendamento:  inicio.split("T")[0] ?? "",
    hora:             inicio.split("T")[1]?.slice(0, 5) ?? "",
    horaInicio:       inicio.split("T")[1]?.slice(0, 5) ?? "",
    horaFim:          String(a.Fim ?? "").split("T")[1]?.slice(0, 5) ?? "",
    paciente:         nomePaciente,
    nomePaciente:     nomePaciente,
    nomeContato:      nomePaciente,
    nomeStatus:       STATUS_MAP[statusNum] ?? String(statusNum),
    status:           STATUS_MAP[statusNum] ?? String(statusNum),
    procedimento:     String(a.TipoAgendamento ?? ""),
    nomeProcedimento: String(a.TipoAgendamento ?? ""),
    setor:            String(a.Setor ?? ""),
    descricao:        descricao,
    _raw:             a,
  }
}

export async function GET(req: NextRequest) {
  const auth = await checkAuth()
  if (!auth.authenticated) return auth.response

  const { searchParams } = req.nextUrl
  const action = searchParams.get("action") ?? "agenda"

  try {
    switch (action) {
      case "agenda": {
        const inicio = searchParams.get("inicio") ?? ""
        const fim    = searchParams.get("fim")    ?? ""
        const raw    = await getAgenda(inicio, fim)
        const normalized = Array.isArray(raw) ? raw.map(normalizeMedXAppointment) : []
        return NextResponse.json(normalized)
      }
      case "agenda-usuario": {
        const inicio    = searchParams.get("inicio")    ?? ""
        const fim       = searchParams.get("fim")       ?? ""
        const idUsuario = searchParams.get("idUsuario") ?? ""
        if (!idUsuario) return NextResponse.json({ error: "Profissional não informado." }, { status: 400 })
        const raw       = await getAgendaByUsuario(inicio, fim, idUsuario)
        const normalized = Array.isArray(raw) ? raw.map(normalizeMedXAppointment) : []
        return NextResponse.json(normalized)
      }
      case "disponibilidade": {
        const dti      = searchParams.get("dti")      ?? ""
        const dtf      = searchParams.get("dtf")      ?? ""
        const proId    = searchParams.get("proId")    ?? ""
        const intervalo= searchParams.get("intervalo")?? "30"
        const data     = await getDisponibilidade(dti, dtf, proId, intervalo)
        return NextResponse.json(data)
      }
      case "usuarios":
        return NextResponse.json(await getUsuariosAgenda())
      case "status":
        // Fonte única de verdade: mesmo STATUS_MAP usado em normalizeMedXAppointment.
        // Garante labels não-vazios e consistência com os cards (o endpoint MedX
        // GetStatusNomeAgenda devolve nomes de campo imprevisíveis → dropdown em branco).
        return NextResponse.json(
          Object.entries(STATUS_MAP).map(([id, nome]) => ({ Id: Number(id), Nome: nome })),
        )
      default:
        return NextResponse.json({ error: "Action inválida" }, { status: 400 })
    }
  } catch (e) {
    console.error("[api/agenda]", e)
    return erroInterno("[agenda]", e)
  }
}

export async function POST(req: NextRequest) {
  const auth = await checkAuth()
  if (!auth.authenticated) return auth.response
  try {
    const body = await req.json()
    const data = await inserirAgendamento(body)
    return NextResponse.json(data)
  } catch (e) {
    return erroInterno("[agenda]", e)
  }
}

export async function PUT(req: NextRequest) {
  const auth = await checkAuth()
  if (!auth.authenticated) return auth.response
  try {
    const body = await req.json()
    const data = await atualizarAgendamento(body)
    return NextResponse.json(data)
  } catch (e) {
    return erroInterno("[agenda]", e)
  }
}
