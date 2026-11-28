-- Consentimento de gravação de voz do Copiloto (LGPD).
-- O código já grava e lê esta coluna; sem ela o PATCH de /api/perfil falha.
alter table public.perfis
  add column if not exists voz_gravacao_autorizada boolean not null default false;

notify pgrst, 'reload schema';
