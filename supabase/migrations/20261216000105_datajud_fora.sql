-- 105 · O DataJud sai do DG Brasil.
--
-- Por quê (16/12/2026)
--   O escritório não usa mais o DataJud. Ele só trazia andamentos, com semanas
--   de atraso, e enchia a tela de "ainda não aparece" e de avisos de falha. Os
--   prazos nascem das publicações do DJEN, que não mudam em nada aqui.
--
-- Como fica
--   · O site não consulta mais o DataJud (o código saiu junto com esta migration).
--   · A opção fica desligada, também como padrão: o agendador do banco
--     (private.judicial_cron_kick, 043) só chama a rota quando há OAB por ler.
--   · Somem do sino os avisos de falha que eram só do DataJud; dos mistos, some
--     só a parte dele.
--   · Os andamentos que ele já trouxe CONTINUAM na linha do tempo dos processos.
--   · As funções antigas (fila e gravação) ficam no banco, sem quem as chame:
--     dividem código com as do DJEN, e mexer nelas arriscaria os prazos.
--
-- 001–104 não são alteradas. Rodar de novo não quebra nem duplica.

alter table public.judicial_settings alter column datajud_enabled set default false;
update public.judicial_settings set datajud_enabled = false where datajud_enabled;

comment on table public.process_external_refs is
  'Histórico da leitura do DataJud, fora de uso desde a 105. Nada mais consulta o DataJud.';

-- O aviso de falha traz uma linha por motivo ("DataJud: ...", "OAB UF 123: ...").
delete from public.notifications n
 where n.type = 'JUDICIAL_SYNC_FAILED'
   and n.message like 'DataJud:%'
   and not exists (select 1 from regexp_split_to_table(n.message, E'\n') l where btrim(l) <> '' and l not like 'DataJud:%');
update public.notifications n
   set message = (select string_agg(x.l, E'\n' order by x.o)
                  from regexp_split_to_table(n.message, E'\n') with ordinality x(l, o) where x.l not like 'DataJud:%')
 where n.type = 'JUDICIAL_SYNC_FAILED'
   and exists (select 1 from regexp_split_to_table(n.message, E'\n') l where l like 'DataJud:%');

-- Descrição da agente de viabilidade, que aparece na lista de agentes.
update public.agents
   set description = replace(description, 'tirada do DJEN e do DataJud', 'tirada de julgados públicos oficiais')
 where slug = 'vera-viabilidade-dg' and description like '%tirada do DJEN e do DataJud%';
