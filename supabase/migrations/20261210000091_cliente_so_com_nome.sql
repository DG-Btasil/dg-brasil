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
--      é permitido à equipe e, pelas funções do Portal, ao parceiro (o
--      parceiro não tem UPDATE direto na tabela; save_client recusa o
--      documento vindo dele). TROCAR ou APAGAR um documento existente
--      continua só do ADMIN.
--   3. partner_submit_case: o parceiro envia caso de cliente NOVO sem CPF/CNPJ
--      (aí o nome é obrigatório e o cliente é sempre novo: não há com o que
--      comparar). Caso para cliente que já está na carteira dele pode vir
--      pelo id do cliente (client_id), que não depende do documento.
--   4. client_missing_fields: CPF/CNPJ em branco entra nos "dados do cliente
--      que faltam" ('document'), pedidos na pendência de documentos (088);
--      partner_complete_client grava o documento (só se estiver em branco e
--      não for de outro cliente).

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
       and not (old.cpf is null and old.cnpj is null and (private.is_internal_user() or private.is_partner_user())) then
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

-- ─── 3. Envio de caso do parceiro (cópia de 045) ──────────────────────────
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
    -- Cliente que o parceiro já acessa (091): vale o id, com ou sem documento.
    select c.id, c.kind into v_client, v_kind from public.clients c where c.id = v_given and c.deleted_at is null;
    if v_client is null or not private.can_access_client(v_client) then
      raise exception 'Cliente não encontrado' using errcode = '42501';
    end if;
    v_existed := true;
  elsif v_digits = '' then
    -- Sem CPF/CNPJ (091): cliente novo, identificado só pelo nome.
    if (p_client ->> 'kind') not in ('INDIVIDUAL', 'COMPANY') then
      raise exception 'Tipo de cliente inválido' using errcode = '22023';
    end if;
    v_kind := (p_client ->> 'kind')::public.client_kind;
    if nullif(btrim(coalesce(p_client ->> case when v_kind = 'INDIVIDUAL' then 'full_name' else 'legal_name' end, '')), '') is null then
      raise exception '%', case when v_kind = 'INDIVIDUAL' then 'Informe o nome completo do cliente' else 'Informe a razão social do cliente' end
        using errcode = '22023';
    end if;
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

-- ─── 4. Dados do cliente que faltam (cópia de 088, com o documento) ───────
create or replace function private.client_missing_fields(p_client_id uuid)
returns text[]
language sql
stable
security definer
set search_path = ''
as $$
  select array_remove(array[
    case when c.cpf is null and c.cnpj is null then 'document' end,
    case when c.kind = 'INDIVIDUAL' and nullif(btrim(coalesce(i.nationality, '')), '') is null then 'nationality' end,
    case when c.kind = 'INDIVIDUAL' and i.marital_status is null then 'marital_status' end,
    case when c.kind = 'INDIVIDUAL' and nullif(btrim(coalesce(i.profession, '')), '') is null then 'profession' end,
    case when not exists (select 1 from public.client_contacts cc where cc.client_id = c.id and cc.type = 'EMAIL' and cc.is_primary) then 'email' end,
    case when not exists (select 1 from public.client_contacts cc where cc.client_id = c.id and cc.type = 'PHONE' and cc.is_primary) then 'phone' end,
    case when not exists (select 1 from public.client_addresses a where a.client_id = c.id and a.is_primary
                            and a.postal_code is not null and nullif(btrim(coalesce(a.street, '')), '') is not null
                            and nullif(btrim(coalesce(a.number, '')), '') is not null and nullif(btrim(coalesce(a.neighborhood, '')), '') is not null
                            and nullif(btrim(coalesce(a.city, '')), '') is not null and a.state is not null) then 'address' end
  ], null)
  from public.clients c
  left join public.individual_client_details i on i.client_id = c.id
  where c.id = p_client_id
$$;

-- Cópia de 088, com o documento.
create or replace function public.partner_complete_client(p_request_id uuid, p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_q       public.partner_requests := private.documents_request_for_update(p_request_id);
  v_client  uuid;
  v_kind    public.client_kind;
  v_missing text[];
  v_contact jsonb := '{}';
  v_save    jsonb := '{}';
  v_a       jsonb := p_data -> 'address';
  v_email   text := lower(nullif(btrim(coalesce(p_data ->> 'email', '')), ''));
  v_phone   text := nullif(regexp_replace(coalesce(p_data ->> 'phone', ''), '\D', '', 'g'), '');
  v_marital text := nullif(btrim(coalesce(p_data ->> 'marital_status', '')), '');
  v_doc     text := nullif(regexp_replace(coalesce(p_data ->> 'document', ''), '\D', '', 'g'), '');
begin
  if jsonb_typeof(coalesce(p_data, '{}')) <> 'object' then
    raise exception 'Dados inválidos' using errcode = '22023';
  end if;
  select c.client_id, cl.kind into v_client, v_kind
  from public.legal_cases c join public.clients cl on cl.id = c.client_id
  where c.id = v_q.legal_case_id;
  v_missing := private.client_missing_fields(v_client);

  if 'document' = any (v_missing) and v_doc is not null then
    if v_doc !~ (case when v_kind = 'INDIVIDUAL' then '^[0-9]{11}$' else '^[0-9]{14}$' end) or v_doc ~ '^(.)\1*$' then
      raise exception '%', case when v_kind = 'INDIVIDUAL' then 'CPF inválido: informe os 11 dígitos' else 'CNPJ inválido: informe os 14 dígitos' end
        using errcode = '22023';
    end if;
    if exists (select 1 from public.clients o where o.id <> v_client and (o.cpf = v_doc or o.cnpj = v_doc)) then
      raise exception 'Este CPF/CNPJ já está em outro cadastro. Fale com o escritório Barbara Cardoso.' using errcode = 'P0001';
    end if;
    update public.clients c
       set cpf  = case when v_kind = 'INDIVIDUAL' then v_doc else c.cpf end,
           cnpj = case when v_kind = 'COMPANY' then v_doc else c.cnpj end
     where c.id = v_client;
  end if;

  if v_marital is not null and v_marital not in ('SINGLE', 'MARRIED', 'DIVORCED', 'WIDOWED', 'SEPARATED') then
    raise exception 'Estado civil inválido' using errcode = '22023';
  end if;
  if v_email is not null and (v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(v_email) > 200) then
    raise exception 'E-mail inválido' using errcode = '22023';
  end if;
  if v_phone is not null and v_phone !~ '^[1-9][0-9]{9,10}$' then
    raise exception 'Telefone inválido: informe com DDD' using errcode = '22023';
  end if;
  if 'address' = any (v_missing) and v_a is not null and jsonb_typeof(v_a) = 'object' then
    if regexp_replace(coalesce(v_a ->> 'postal_code', ''), '\D', '', 'g') !~ '^[0-9]{8}$'
       or nullif(btrim(coalesce(v_a ->> 'street', '')), '') is null or nullif(btrim(coalesce(v_a ->> 'number', '')), '') is null
       or nullif(btrim(coalesce(v_a ->> 'neighborhood', '')), '') is null or nullif(btrim(coalesce(v_a ->> 'city', '')), '') is null
       or upper(coalesce(v_a ->> 'state', '')) !~ '^[A-Z]{2}$' then
      raise exception 'Endereço incompleto: CEP, logradouro, número, bairro, município e UF' using errcode = '22023';
    end if;
    v_save := v_save || jsonb_build_object('address', jsonb_build_object(
      'postal_code', regexp_replace(v_a ->> 'postal_code', '\D', '', 'g'), 'street', left(btrim(v_a ->> 'street'), 200),
      'number', left(btrim(v_a ->> 'number'), 20), 'complement', left(nullif(btrim(coalesce(v_a ->> 'complement', '')), ''), 100),
      'neighborhood', left(btrim(v_a ->> 'neighborhood'), 100), 'city', left(btrim(v_a ->> 'city'), 100),
      'state', upper(v_a ->> 'state'), 'country', 'BR'));
  end if;

  update public.individual_client_details i
     set nationality = case when 'nationality' = any (v_missing) then coalesce(left(nullif(btrim(coalesce(p_data ->> 'nationality', '')), ''), 80), i.nationality) else i.nationality end,
         marital_status = case when 'marital_status' = any (v_missing) then coalesce(v_marital, i.marital_status) else i.marital_status end,
         profession = case when 'profession' = any (v_missing) then coalesce(left(nullif(btrim(coalesce(p_data ->> 'profession', '')), ''), 120), i.profession) else i.profession end
   where i.client_id = v_client;

  if 'email' = any (v_missing) and v_email is not null then v_contact := v_contact || jsonb_build_object('email', v_email); end if;
  if 'phone' = any (v_missing) and v_phone is not null then v_contact := v_contact || jsonb_build_object('phone', v_phone); end if;
  if v_contact <> '{}' then v_save := v_save || jsonb_build_object('contact', v_contact); end if;
  if v_save <> '{}' then
    perform private.save_client(v_client, v_save);
  end if;
  return jsonb_build_object('client_id', v_client, 'missing', to_jsonb(private.client_missing_fields(v_client)));
end
$$;
