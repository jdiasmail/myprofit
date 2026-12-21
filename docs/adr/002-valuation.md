# ADR 002 — Moeda histórica e exposição econômica

**Aceita.** Calcular cada base separadamente, usando câmbio do próprio lançamento ou preço. Usar Decimal.js e preservar null quando faltar evidência. Uma taxa paga em ativo é uma saída do estoque e uma despesa a valor justo. A alternativa de converter o lucro final pelo câmbio atual mistura ganhos do ativo e variação cambial.

A exposição é uma leitura do grafo vigente, não outro ativo em custódia. Propagar unidades e frações de custo separadamente. Uma composição de fundo multiativo no instante de corte não comprova a contribuição de cada constituinte no passado. Identificar a atribuição como gerencial e não usar a decomposição para recalcular patrimônio.
