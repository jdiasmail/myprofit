# 010 — Taxa de negociação ausente vale zero

**Status:** aceita.

No cálculo e na prévia, taxa omitida ou nula equivale a zero. Uma taxa informada continua sendo considerada normalmente. A ausência de câmbio ou cotação para valorar uma taxa efetivamente paga, quando necessária, continua sendo uma pendência distinta.

O replay já utilizava zero no cálculo quando a taxa não era informada. A mudança alinha a prévia e a conciliação a esse cálculo, e trata taxa omitida, nula ou zero da mesma forma na detecção de reimportação. Nenhuma partida é gerada por uma taxa de valor zero. O conteúdo dos lançamentos anteriores permanece inalterado. A migração acrescenta um registro de resolução para cada alerta antigo desse tipo ainda aberto, sem apagar a trilha de conciliação.
