# 009 — Cotação automática de criptoativos

**Status:** aceita.

## Decisão

- Consultar [CoinGecko Simple Price](https://docs.coingecko.com/demo/reference/simple-price) ao iniciar a API e a cada 30 minutos. Consultar todos os criptoativos e stablecoins ativos do catálogo com identificador CoinGecko, em lotes de até 100 IDs. O provedor recebe apenas esses identificadores públicos; não recebe posições nem dados pessoais.
- Buscar USD e BRL diretamente, com precisão completa e instante do provedor. Preservar os decimais como texto na leitura, antes de gravar a última cotação em `numeric`. A cotação de uma stablecoin não é fixada em 1. O preço em BRL não representa uma conversão PTAX.
- Guardar um cache público por ID do catálogo, separado de preços manuais e do razão. Um erro ou uma cotação mais antiga não sobrescreve a última referência válida. A cotação pode continuar aparecendo com sinalização de defasagem após duas horas, medidas pela hora do provedor. Usar a chave Demo se configurada; com 400 ativos, o coletor envia até quatro requisições por ciclo normalmente.
- Aplicar a marca somente ao final da projeção, na moeda do relatório, se for mais recente que a marca manual e que o último evento que a invalida. Não usar cotações posteriores ao corte do relatório. Manter a série de patrimônio, a precificação de execuções e a contabilidade independentes do cache. O cache não é um serviço de cotações históricas.

## Escopo

O vínculo privado usa identidade inequívoca do catálogo, não igualdade de ticker. As demais classes e cadastros sem vínculo continuam manuais; novas fontes precisam de identificação, precisão e políticas próprias.
