-- 092 · CPF/CNPJ volta a ser obrigatório no cadastro do cliente (2026-12-11).
--
-- A 091 deixou cadastrar só com o nome. A dona decidiu voltar atrás: o CPF é
-- essencial, e o obrigatório é nome + CPF (PJ: razão social + CNPJ), no
-- escritório e no envio de caso do parceiro.
--
-- Entre a 091 e a 092, a produção recebeu clientes sem CPF. Eles continuam
-- existindo; por isso a regra não volta como CHECK da tabela (recusaria esses
-- cadastros) e sim no trigger:
--   1. clients_guard: INSERT exige o documento do próprio tipo; UPDATE não
--      deixa apagar um documento gravado. Preencher o documento em branco
--      continua permitido (091): é assim que os cadastros sem CPF se
--      corrigem (equipe pela edição do cliente; parceiro pela pendência de
--      documentos, 088/091).
--   2. partner_submit_case: sem client_id, o CPF/CNPJ é obrigatório de novo
--      (volta a mensagem "Informe um CPF (11 dígitos) ou CNPJ (14 dígitos)").
--      O envio pelo id de cliente da carteira (091) continua.
--
-- Ficam da 091: client_missing_fields e partner_complete_client com o
-- documento ('document') para os cadastros sem CPF que já existem.

-- Cópia de 091, com o documento obrigatório no INSERT e sem apagar no UPDATE.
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
    -- 092: cliente novo sempre com o documento do próprio tipo.
    if new.kind = 'INDIVIDUAL' and new.cpf is null then
      raise exception 'Informe o CPF do cliente' using errcode = '23514';
    end if;
    if new.kind = 'COMPANY' and new.cnpj is null then
      raise exception 'Informe o CNPJ do cliente' using errcode = '23514';
    end if;
  else
    if new.kind is distinct from old.kind then
      raise exception 'O tipo do cliente (PF/PJ) não pode ser alterado' using errcode = '23514';
    end if;
    if (new.cpf is distinct from old.cpf or new.cnpj is distinct from old.cnpj)
       and auth.uid() is not null and not private.is_admin()
       and not (old.cpf is null and old.cnpj is null and (private.is_internal_user() or private.is_partner_user())) then
      raise exception 'Somente ADMIN interno pode corrigir CPF/CNPJ' using errcode = '42501';
    end if;
    -- 092: documento gravado não volta a ficar em branco.
    if ((old.cpf is not null and new.cpf is null) or (old.cnpj is not null and new.cnpj is null))
       and auth.uid() is not null then
      raise exception 'O CPF/CNPJ do cliente não pode ficar em branco' using errcode = '23514';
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

-- Cópia de 091, sem o envio de cliente novo sem documento.
create or replace function private.partner_submit_case(p_client jsonb, p_case jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_partner  uuid := private.current_partner_organization_id();
  v_digits   text := regexp_replace(coalesce(p_client ->> 'document', ''), '\D', '', 'g');
  v_given    uuid := nullif(p_client ->> 'client_id', '')::uuid;
  v_kind     public.client_kind;
  v_client   uuid;
  v_deleted  timestamptz;
  v_existed  boolean := false;
  v_case     uuid := gen_random_uuid();
  v_address  jsonb := p_client -> 'address';
  v_channel  text := nullif(coalesce(p_case ->> 'acquisition_channel', p_client ->> 'acquisition_channel'), '');
begin
  if auth.uid() is null or not private.is_partner_user() or v_partner is null then
    raise exception 'Operação exclusiva do Portal do Parceiro' using errcode = '42501';
  end if;
  if v_channel is not null and not private.is_acquisition_channel(v_channel) then
    raise exception 'Canal de aquisição inválido' using errcode = '22023';
  end if;

  if v_given is not null then
    -- Cliente que o parceiro já acessa (091): vale o id (inclusive cliente
    -- cadastrado sem CPF entre a 091 e a 092).
    select c.id, c.kind into v_client, v_kind from public.clients c where c.id = v_given and c.deleted_at is null;
    if v_client is null or not private.can_access_client(v_client) then
      raise exception 'Cliente não encontrado' using errcode = '42501';
    end if;
    v_existed := true;
  else
    if length(v_digits) not in (11, 14) then
      raise exception 'Informe um CPF (11 dígitos) ou CNPJ (14 dígitos)' using errcode = '22023';
    end if;
    v_kind := case when length(v_digits) = 11 then 'INDIVIDUAL' else 'COMPANY' end;
    if (p_client ->> 'kind') is distinct from v_kind::text then
      raise exception 'O tipo do cliente não corresponde ao documento informado' using errcode = '22023';
    end if;

    select c.id, c.deleted_at into v_client, v_deleted from public.clients c
    where (v_kind = 'INDIVIDUAL' and c.cpf = v_digits) or (v_kind = 'COMPANY' and c.cnpj = v_digits);

    if v_client is not null then
      if v_deleted is not null then
        -- Não revela que o cadastro foi excluído: a equipe interna resolve.
        raise exception 'Não foi possível usar este CPF/CNPJ. Fale com o escritório Barbara Cardoso.' using errcode = 'P0001';
      end if;
      -- Cliente canônico existente: nunca sobrescreve dados de outro escritório.
      v_existed := true;
      if not private.can_access_client(v_client) then
        perform private.record_audit_event('CLIENT_PARTNER_LINKED', 'clients', v_client,
          jsonb_build_object('organization_id', v_partner));
      end if;
    end if;
  end if;

  if v_client is null then
    insert into public.clients (kind, cpf, cnpj, origin_organization_id, acquisition_channel, acquisition_detail)
    values (v_kind,
            case when v_kind = 'INDIVIDUAL' then nullif(v_digits, '') end,
            case when v_kind = 'COMPANY' then nullif(v_digits, '') end,
            (p_client ->> 'origin_organization_id')::uuid,
            nullif(p_client ->> 'acquisition_channel', ''),
            nullif(btrim(coalesce(p_client ->> 'acquisition_detail', '')), ''))
    returning id into v_client;

    if v_kind = 'INDIVIDUAL' then
      insert into public.individual_client_details (client_id, full_name, birth_date, nationality, marital_status, profession)
      values (v_client, btrim(p_client ->> 'full_name'), nullif(p_client ->> 'birth_date', '')::date,
              nullif(btrim(coalesce(p_client ->> 'nationality', '')), ''),
              nullif(p_client ->> 'marital_status', ''),
              nullif(btrim(coalesce(p_client ->> 'profession', '')), ''));
    else
      insert into public.company_client_details (client_id, legal_name, trade_name)
      values (v_client, btrim(p_client ->> 'legal_name'), nullif(btrim(coalesce(p_client ->> 'trade_name', '')), ''));
    end if;

    if nullif(btrim(coalesce(p_client ->> 'email', '')), '') is not null then
      insert into public.client_contacts (client_id, type, value, is_primary)
      values (v_client, 'EMAIL', lower(btrim(p_client ->> 'email')), true);
    end if;
    if nullif(btrim(coalesce(p_client ->> 'phone', '')), '') is not null then
      insert into public.client_contacts (client_id, type, value, is_primary)
      values (v_client, 'PHONE', regexp_replace(p_client ->> 'phone', '\D', '', 'g'), true);
    end if;
    if v_address is not null and jsonb_typeof(v_address) = 'object' then
      insert into public.client_addresses
        (client_id, postal_code, street, number, complement, neighborhood, city, state, is_primary)
      values (v_client,
              nullif(regexp_replace(coalesce(v_address ->> 'postal_code', ''), '\D', '', 'g'), ''),
              nullif(btrim(coalesce(v_address ->> 'street', '')), ''),
              nullif(btrim(coalesce(v_address ->> 'number', '')), ''),
              nullif(btrim(coalesce(v_address ->> 'complement', '')), ''),
              nullif(btrim(coalesce(v_address ->> 'neighborhood', '')), ''),
              nullif(btrim(coalesce(v_address ->> 'city', '')), ''),
              nullif(upper(btrim(coalesce(v_address ->> 'state', ''))), '')::public.uf_code,
              true);
    end if;
  end if;

  -- Caso do próprio escritório. Origem (parceiro ou proprietário), estado
  -- inicial e relacionamento são garantidos pelos triggers da 006. O canal
  -- vazio herda o do cliente (trigger da 045).
  insert into public.legal_cases
    (id, client_id, legal_area_id, case_type_id, title, summary, opposing_party, status,
     partner_organization_id, origin_organization_id, partner_notes, acquisition_channel, acquisition_detail)
  values
    (v_case, v_client,
     (p_case ->> 'legal_area_id')::uuid,
     nullif(p_case ->> 'case_type_id', '')::uuid,
     btrim(p_case ->> 'title'),
     nullif(btrim(coalesce(p_case ->> 'summary', '')), ''),
     nullif(btrim(coalesce(p_case ->> 'opposing_party', '')), ''),
     'SUBMITTED',
     v_partner,
     (p_case ->> 'origin_organization_id')::uuid,
     nullif(btrim(coalesce(p_case ->> 'partner_notes', '')), ''),
     v_channel,
     nullif(btrim(coalesce(p_case ->> 'acquisition_detail', p_client ->> 'acquisition_detail', '')), ''));

  return jsonb_build_object('client_id', v_client, 'legal_case_id', v_case, 'client_existed', v_existed);
end
$$;
