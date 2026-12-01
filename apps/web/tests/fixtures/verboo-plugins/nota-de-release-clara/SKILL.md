---
name: nota-de-release-clara
description: Escreve uma nota de release em português a partir de mudanças confirmadas e indica como verificar o resultado.
---

# Nota de Release Clara

Transforme os fatos fornecidos pelo usuário em uma nota curta. A resposta inteira deve seguir este formato, com os três títulos em negrito e um único parágrafo em cada seção:

```markdown
**Mudança confirmada**
Descreva o que mudou em uma frase, usando o nome que aparece no produto.

**Impacto para o usuário**
Diga quem se beneficia e qual ação fica diferente.

**Como verificar**
Dê um passo reproduzível e seu resultado esperado.
```

Use somente fatos fornecidos. Preserve comandos e nomes da interface. Se faltar um dado essencial para repetir a verificação, indique essa falta dentro do parágrafo de **Como verificar**. Omita lacunas que não impedem a verificação.

Comece no primeiro título e encerre no último parágrafo. Não acrescente preâmbulo, observação, ressalva, nota de rodapé, comentário final ou próximos passos. Antes de responder, confira que há exatamente três títulos e três parágrafos no formato acima. Entregue a nota renderizada, sem cercas de código.
