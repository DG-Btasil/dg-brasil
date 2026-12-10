-- 091 · Cadastro do cliente: só o nome é obrigatório (2026-12-10).
--
-- O escritório cadastra clientes que ainda não mandaram o CPF/CNPJ. Até aqui a
-- tabela exigia o documento de toda PF (CPF) e PJ (CNPJ); agora ele pode
-- ficar em branco e ser preenchido depois.
--
--   1. clients_identifier_matches_kind: PF nunca tem CNPJ e PJ nunca tem CPF
--      (como antes), mas o documento do próprio tipo pode ser nulo. A unique
--      (clients_cpf_key/clients_cnpj_key) já ignora nulos.
--   2. clients_guard: PREENCHER o documento de um cliente que está sem ele
--      é permitido a qualquer usuário interno (quem cadastrou completa
--      depois). TROCAR ou APAGAR um documento existente continua só do ADMIN.
--
-- O envio de caso pelo parceiro (partner_submit_case) continua exigindo o
-- CPF/CNPJ: é por ele que o banco acha o cliente que já existe.

alter table public.clients drop constraint clients_identifier_matches_kind;
alter table public.clients add constraint clients_identifier_matches_kind check (
  (kind = 'INDIVIDUAL' and cnpj is null)
  or
  (kind = 'COMPANY' and cpf is null)
);

-- Cópia de 045, com a exceção do documento em branco.
create or replace function private.clients_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_origin record;
begin
  if tg_op = 'INSERT' then
    new.created_by := coalesce(new.created_by, auth.uid());
  else
    if new.kind is distinct from old.kind then
      raise exception 'O tipo do cliente (PF/PJ) não pode ser alterado' using errcode = '23514';
    end if;
    if (new.cpf is distinct from old.cpf or new.cnpj is distinct from old.cnpj)
       and auth.uid() is not null and not private.is_admin()
       and not (old.cpf is null and old.cnpj is null and private.is_internal_user()) then
      raise exception 'Somente ADMIN interno pode corrigir CPF/CNPJ' using errcode = '42501';
    end if;
  end if;

  -- Excluir (soft delete) ou restaurar cliente é decisão de ADMIN.
  if tg_op = 'UPDATE' and new.deleted_at is distinct from old.deleted_at
     and auth.uid() is not null and not private.is_admin() then
    raise exception 'Somente ADMIN interno exclui ou restaura cliente' using errcode = '42501';
  end if;

  if tg_op = 'INSERT' or new.origin_organization_id is distinct from old.origin_organization_id then
    select o.type, o.status, o.deleted_at into v_origin
    from public.organizations o where o.id = new.origin_organization_id;

    if v_origin.deleted_at is not null then
      raise exception 'Organização de origem excluída' using errcode = '23514';
    end if;
    if v_origin.type = 'PARTNER' and v_origin.status <> 'ACTIVE' then
      raise exception 'Origem só pode ser parceiro ATIVO' using errcode = '23514';
    end if;
    -- Parceiro só atribui a origem a si mesmo ou ao escritório proprietário.
    if private.is_partner_user()
       and new.origin_organization_id is distinct from private.current_partner_organization_id()
       and v_origin.type <> 'OWNER' then
      raise exception 'Parceiro só pode atribuir origem ao próprio escritório ou ao escritório proprietário'
        using errcode = '42501';
    end if;
  end if;

  return new;
end
$$;
