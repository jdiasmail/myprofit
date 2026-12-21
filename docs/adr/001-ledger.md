# ADR 001 — Eventos, partidas e replay

**Aceita.** Alterações retroativas invalidam saldos derivados. Persistir o evento original, seus pares de controle por unidade e as reversões, em vez de editar saldos. A projeção contabiliza o evento uma vez: somar eventos e partidas duplicaria valores. Cada par tem montante positivo e duas contas distintas; a view o expande para +montante e −montante. Um multiplicador societário não é quantidade recebida.

Alternativa descartada: persistir apenas posições e preço médio, perdendo memória após uma venda total. Consequência: leituras reprocessam o histórico; snapshots futuros serão caches reconstruíveis, nunca fonte primária. Uma atualização da metodologia exige nova versão, exemplos de migração e comparação de resultados.
