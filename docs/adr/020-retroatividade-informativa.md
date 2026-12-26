# ADR 020 — Retroatividade não é pendência financeira

**Aceita.** A ordem de cadastro não demonstra divergência de saldo. O replay já ordena os eventos pela data efetiva, preservando a ordem estável em empates e os registros originais.

Remover o aviso RETROACTIVE da lista de pendências produzida pelo domínio. Um cadastro retroativo correto deixa de acionar a conciliação, o contador e o aviso do painel. Déficits na data efetiva, ausência de custo, câmbio e demais inconsistências continuam sendo detectados normalmente, ainda que o saldo final seja positivo. Nenhum cálculo financeiro muda.

Os eventos, correções e registros antigos de conciliação permanecem intactos. No histórico visual, entradas antigas RETROACTIVE são identificadas como **Informativo**, sem reinterpretar seu status armazenado como pendência atual. Uma gravação futura segue o mecanismo normal de transições da conciliação. Não há alteração retroativa de lançamentos ou migração de valores.

Cobertura: replay determinístico de eventos cadastrados fora de ordem e manutenção do alerta de saída sem estoque quando a sequência efetiva realmente o exige.
