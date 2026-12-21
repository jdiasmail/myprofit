# ADR 007 — Renomear contas sem alterar sua identidade

**Aceita.** O nome da conta é um rótulo editável. O identificador, o proprietário e a corretora permanecem imutáveis, assim como os lançamentos que referenciam a conta. Mantemos a unicidade de nomes por carteira e corretora. A API valida o proprietário pela sessão.

A migração libera apenas a atualização do nome e preserva a proibição de remover ou truncar contas. Um trigger registra o nome anterior e o novo na auditoria privada, na mesma transação. Reenviar o mesmo nome não cria outra entrada. A exportação inclui a trilha; as telas usam o nome atual mesmo ao exibir operações antigas.
