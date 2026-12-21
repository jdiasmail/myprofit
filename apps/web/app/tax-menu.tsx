import { ChevronDown, ReceiptText } from 'lucide-react'
import { useRef } from 'react'
import { usePortfolio } from './ui'

export const taxPages = [
  ['darf', 'Meu DARF', 'Imposto mensal, pagamentos e saldos por código de receita.'],
  [
    'tributada',
    'Ficha renda variável tributada',
    'Operações comuns e day trade, com compensações separadas.',
  ],
  [
    'isenta',
    'Ficha renda variável isenta',
    'Ganhos elegíveis de ações à vista. A isenção não se estende a ETFs e BDRs.',
  ],
  ['fii', 'Ficha fundos imobiliários', 'Alienações, rendimentos e amortizações de fundos imobiliários.'],
  [
    'cripto',
    'Ganho de Capital Criptos',
    'Vendas, permutas e taxas. Aplicações no exterior seguem a apuração anual.',
  ],
  [
    'obrigacoes',
    'Cripto – IN 1888 / DeCripto',
    'Obrigação de informar operações, independente do imposto a pagar.',
  ],
  [
    'exterior',
    'Ganhos no exterior',
    'Aplicações financeiras no exterior, incluindo criptoativos enquadrados.',
  ],
  ['informe', 'Informe anual', 'Posições a custo fiscal, rendimentos e impostos da carteira.'],
  [
    'declaracao',
    'Gerador de declaração',
    'Roteiro auxiliar para preencher o IRPF. Não é um arquivo de importação.',
  ],
] as const

export function TaxMenu({ active }: { active?: string }) {
  const { go } = usePortfolio()
  const panel = useRef<HTMLDivElement>(null)
  return (
    <>
      <button className={`taxTrigger ${active ? 'current' : ''}`} popoverTarget="taxNav" type="button">
        <ReceiptText size={18} /> I.R. <ChevronDown className="ml-auto" size={15} />
      </button>
      <div popover="auto" ref={panel} id="taxNav">
        <strong>Imposto de Renda</strong>
        {taxPages.map(([key, name]) => (
          <a
            href={`#ir/${key}`}
            key={key}
            aria-current={active === key ? 'page' : undefined}
            onClick={(event) => {
              event.preventDefault()
              panel.current?.hidePopover()
              go(`ir/${key}`)
            }}
          >
            {name}
          </a>
        ))}
      </div>
    </>
  )
}
