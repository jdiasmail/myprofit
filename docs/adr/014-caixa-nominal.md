# ADR 014 — Caixa na própria moeda tem unidade de valor 1

**Aceita.** Na projeção WAC-1.2, caixa e moeda fiduciária em USD e BRL têm preço de mercado 1 na própria moeda em toda a série, incluindo saldos de liquidação e conversão. A identificação usa a classe e a moeda do cadastro, não o ticker. Não inserir marcações artificiais no banco. O indicador na outra moeda continua exigindo referência cambial; o câmbio executado de uma conversão continua vindo das duas quantidades.

Em operações monetárias simples e taxas em caixa na mesma moeda, completar o preço ausente com 1, inclusive no replay gerencial e fiscal. Quando informado, o bruto de uma movimentação nominal deve equivaler à quantidade absoluta. A API rejeita novos valores incompatíveis, inclusive em importação e correção. O replay preserva os preços e brutos de execução explícitos do histórico, sem editar originais. Não reescrever versões fiscais confirmadas nem importar de novo. Uma correção continua exigindo estorno, motivo e substituição.

Uma unidade de stablecoin, ETF ou outro instrumento não é uma unidade de dinheiro. Não inferir cotação de mercado nem preço contratual por similaridade de nome. Testes: [replay de caixa](../../packages/domain/test/cash.test.ts), [API](../../apps/api/test/api.test.ts) e [fluxo no navegador](../../scripts/browser-smoke.mjs).
