"use client";

import { useRef, useState } from "react";
import { ArrowLeftRight, HandCoins } from "lucide-react";
import { callAction } from "@/lib/actions/result";
import { AsyncPicker, type PickerOption } from "@/components/ui/async-picker";
import { Callout } from "@/components/feedback/states";
import { ChoiceCards, Field } from "@/components/ui/form";
import { FinanceDialog } from "@/features/finance/components/finance-dialogs";
import { getProcessFeesAction, searchFeeProcessesAction } from "@/server/domain/fees/actions";
import type { FeeProcessOptionDTO, ProcessFeesDTO } from "@/server/domain/fees/dto";
import type { FeeEntryKind } from "@/server/domain/fees/schemas";
import { feeProcessOption } from "../labels";
import { FeeEntryDialog } from "./fee-dialogs";

/**
 * "Novo lançamento" da aba Lançamentos (096): escolhe o processo e se foi um
 * recebimento ou um repasse; depois abre o MESMO formulário da aba Financeiro
 * do processo (com as sugestões de valor e o comprovante). O escritório busca
 * em todos os processos; o parceiro, só nos dele (o banco filtra).
 */
export function NewFeeEntryDialog({ onClose }: { onClose: () => void }) {
  const [process, setProcess] = useState<PickerOption | null>(null);
  const [kind, setKind] = useState<FeeEntryKind>("ENTRY");
  const [data, setData] = useState<ProcessFeesDTO>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);
  // O que a busca devolveu (parceria e finalização de cada processo).
  const found = useRef(new Map<string, FeeProcessOptionDTO>());
  const [picked, setPicked] = useState<FeeProcessOptionDTO>();

  async function search(q: string) {
    const r = await callAction(() => searchFeeProcessesAction({ q: q.trim() || undefined }));
    if (!r.ok) return { ok: false as const, message: r.error.message };
    for (const p of r.data) found.current.set(p.id, p);
    return { ok: true as const, options: r.data.map(feeProcessOption) };
  }

  async function next() {
    if (!process) return setError("Escolha o processo.");
    if (picked?.finalized) return setError("Este processo está finalizado. Para lançar, reabra pela aba Financeiro do processo.");
    if (kind === "TRANSFER" && picked && !picked.hasPartnership) return setError("Processo sem parceria não tem repasse.");
    setLoading(true);
    const r = await callAction(() => getProcessFeesAction({ processId: process.id }));
    setLoading(false);
    if (!r.ok) return setError(r.error.message);
    if (r.data.finalized) return setError("Este processo está finalizado. Para lançar, reabra pela aba Financeiro do processo.");
    setData(r.data);
  }

  // Segunda etapa: o formulário de sempre, já com o processo carregado.
  if (data) return <FeeEntryDialog data={data} kind={kind} onClose={onClose} />;

  const canTransfer = !picked || picked.hasPartnership;
  return (
    <FinanceDialog size="lg" title="Novo lançamento" description="Escolha o processo e o que aconteceu. Em seguida, informe o valor, a data e, se tiver, o comprovante." confirmLabel="Continuar" saving={loading} onConfirm={next} onClose={onClose}>
      <Field label="Processo" requirement="required" error={error && !process ? error : undefined}>
        {(p) => (
          <AsyncPicker
            {...p}
            value={process}
            onChange={(o) => {
              setProcess(o);
              setError(undefined);
              const dto = o ? found.current.get(o.id) : undefined;
              setPicked(dto);
              if (dto && !dto.hasPartnership) setKind("ENTRY");
            }}
            search={search}
            placeholder="Buscar por cliente, título ou número CNJ"
            emptyText="Nenhum processo encontrado."
          />
        )}
      </Field>
      <Field label="O que aconteceu?" requirement="required">
        {() => (
          <ChoiceCards<FeeEntryKind>
            name="new-fee-kind"
            legend="Tipo de lançamento"
            value={kind}
            onChange={(v) => {
              setKind(v);
              setError(undefined);
            }}
            options={[
              { value: "ENTRY", label: "Recebi honorários", description: "Contratual, sucumbência ou outro. A outra parte confirma.", icon: <HandCoins className="size-4" aria-hidden /> },
              ...(canTransfer
                ? [{ value: "TRANSFER" as const, label: "Fiz um repasse", description: "Mandei a parte da outra parte. Ela confirma o recebimento.", icon: <ArrowLeftRight className="size-4" aria-hidden /> }]
                : []),
            ]}
          />
        )}
      </Field>
      {error && process && (
        <Callout tone="warning" title="Não dá para seguir">
          {error}
        </Callout>
      )}
    </FinanceDialog>
  );
}
