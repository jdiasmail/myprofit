# ADR 008 — Corrigir negociações sem sobrescrever o histórico

**Aceita.** Edição de uma operação ativa é estorno com motivo mais um lançamento substituto. A API valida as referências na mesma carteira, aplica a correção em uma transação e recalcula a conciliação. Se qualquer passo falhar, inclusive a validação do novo lançamento, o original continua ativo. Uma tentativa de corrigir uma versão já estornada não cria outro lançamento. O identificador externo permanece o mesmo e a exportação registra o vínculo entre as versões.

O replay ordena por data/hora efetiva e usa a sequência do lançamento inicial como desempate de toda a cadeia de correções. A sequência real de gravação continua imutável. Assim, corrigir um valor de uma compra não faz uma venda registrada no mesmo instante passar à sua frente. Uma correção de data muda a ordem efetiva como esperado. A PTAX preservada no original não é atribuída a uma data nova; a taxa executada de conversões é recalculada pelos valores corrigidos.

Entradas financeiras usam máscara decimal no navegador e continuam sendo validadas no servidor. Nenhum valor é calculado com número binário pela máscara, que preserva as casas digitadas e não deduz moeda ou cotação.
