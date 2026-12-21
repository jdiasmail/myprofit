# ADR 015 — Separar a variação do saldo do resultado acumulado

**Aceita.** A Visão geral apresenta a variação desde a aquisição das unidades atuais e o resultado líquido de todo o período registrado. Uma venda parcial muda o custo remanescente, mas não elimina o ganho já registrado. Por isso, não dividir o resultado acumulado pelo custo da posição atual nem por compras menos vendas: ambos podem zerar ou trocar de sinal.

O [replay WAC-1.3](../../packages/domain/src/accounting.ts) mantém o custo das saídas e as entradas brutas da carteira separadamente, sem gravar eventos adicionais. O custo transferido acompanha o saldo; a compra com caixa vinculado não duplica o aporte. A reaplicação sem vínculo não pode ser distinguida de dinheiro novo e conta novamente no volume bruto. Essa razão é identificada como “sobre entradas” e não como rentabilidade ajustada por fluxos.

O cálculo reutiliza as marcações, os resultados e a conversão histórica já existentes. A mudança acrescenta indicadores, não modifica posições, exposições, TWR, XIRR, cotações, registros fiscais ou históricos. Fórmulas e exemplo em [Retorno e risco](../../ACCOUNTING_SPEC.md#5-retorno-e-risco).
