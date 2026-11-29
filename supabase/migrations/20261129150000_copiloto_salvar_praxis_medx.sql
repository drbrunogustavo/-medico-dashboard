-- Copiloto de consulta: salvar na Praxis e no MedX com um clique, sem duplicar envio.

-- 1) Controle de envio ao MedX no histórico da consulta
alter table public.copiloto_historico
  add column if not exists medx_enviado_em timestamptz,
  add column if not exists medx_erro text,
  add column if not exists salvo_em timestamptz;

comment on column public.copiloto_historico.medx_enviado_em is 'Quando o prontuário desta consulta foi gravado no MedX. Nulo = ainda não enviado.';
comment on column public.copiloto_historico.medx_erro is 'Última falha no envio ao MedX. Limpo quando o envio funciona.';
comment on column public.copiloto_historico.salvo_em is 'Quando o médico revisou e clicou em Salvar.';

-- 2) Rascunho do relato (um por usuário), para não perder texto antes de gerar
create table if not exists public.copiloto_rascunhos (
  user_id       uuid primary key references auth.users(id) on delete cascade,
  paciente_id   text,
  paciente_nome text,
  tipo_consulta text,
  relato        text not null default '',
  dados         text not null default '',
  updated_at    timestamptz not null default now()
);

alter table public.copiloto_rascunhos enable row level security;

drop policy if exists copiloto_rascunhos_proprio on public.copiloto_rascunhos;
create policy copiloto_rascunhos_proprio on public.copiloto_rascunhos
  for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

notify pgrst, 'reload schema';
