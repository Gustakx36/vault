# PROMPT — Otimização Completa de Performance (React Native)

## CONTEXTO DO PROBLEMA

Este é um app React Native já funcional em produção. A versão web equivalente carrega todos os dados em **no máximo 2 segundos**, com fluidez total. A versão mobile apresenta comportamento **inconsistente**: tempos de carregamento variáveis, congelamento (freeze) de tela inteira durante fetch/render de dados, e degradação perceptível em dispositivos de baixo desempenho (RAM limitada, CPU fraca, Android entry-level).

O objetivo é uma auditoria e otimização **profunda e sistemática** de performance, sem alterar em nenhuma hipótese o comportamento funcional, o layout visual ou a lógica de negócio das telas atuais. Trata-se exclusivamente de reescrita técnica orientada a performance — mesmo resultado visual e funcional, execução drasticamente mais eficiente.

---

## REGRAS INEGOCIÁVEIS

1. **Zero alteração de comportamento.** Nenhuma tela pode mudar de aparência, fluxo, ordem de dados exibidos, textos, cores, animações intencionais ou regras de negócio.
2. **Zero remoção de funcionalidade.** Toda função, hook, listener, ou efeito colateral existente deve continuar operando exatamente como opera hoje.
3. **Nenhuma função, componente, biblioteca ou API deve ser inventada.** Toda sugestão precisa referenciar APIs reais existentes no React Native, Hermes, ou nas bibliotecas já presentes no projeto (ou substitutos amplamente documentados e estáveis, citando a fonte/documentação).
4. **Preservar toda lógica existente.** Otimizar é reestruturar a forma de execução, não o resultado da execução.
5. Qualquer mudança que tenha risco de alterar comportamento observável deve ser **sinalizada explicitamente como tal antes de ser aplicada**, nunca aplicada silenciosamente.

---

## METODOLOGIA OBRIGATÓRIA (ordem de execução)

### Fase 1 — Diagnóstico (antes de qualquer alteração de código)
Antes de otimizar, é obrigatório fazer o levantamento completo do estado atual:

1. Mapear **arquitetura do app**: New Architecture (Fabric + TurboModules) habilitada ou Legacy Bridge? Hermes está ativo? Qual versão do React Native?
2. Identificar **telas críticas** (as que mais demoram/travam) e a árvore de componentes de cada uma.
3. Levantar **todas as fontes de dados**: quantas chamadas de rede por tela, se há paralelismo ou requisições sequenciais desnecessárias, se há cache, se há duplicação de fetch.
4. Mapear **listas renderizadas**: quais usam `FlatList`, `SectionList`, `ScrollView` com `.map()` (isso é um anti-padrão grave e deve ser sinalizado), e o tamanho médio/máximo de itens.
5. Levantar **uso de imagens**: formato, se há resize/compressão, se são carregadas via URI remota sem cache, se há uso de `Image` nativo vs. biblioteca otimizada (ex: `react-native-fast-image` ou equivalente do `expo-image`).
6. Verificar **re-renders desnecessários**: componentes sem `memo`, funções recriadas a cada render sem `useCallback`, objetos/arrays literais passados como props sem `useMemo`, Context API usado de forma que causa re-render em cascata.
7. Verificar **bloqueio da JS thread**: cálculos pesados síncronos, parsing de JSON grande na thread principal, uso de `JSON.parse`/`JSON.stringify` em payloads grandes sem otimização.
8. Verificar **bundle**: tamanho do bundle JS final, se há tree-shaking eficaz, dependências pesadas não usadas totalmente (ex: importar biblioteca inteira de ícones em vez de import seletivo), Hermes bytecode precompilado.
9. Verificar **configuração nativa**: ProGuard/R8 habilitado (Android), Hermes habilitado nos dois lados (iOS/Android), `enableSeparateBuildPerCPUArchitecture`, uso de `InteractionManager` para deferir trabalho não crítico.

**Cada item acima deve ser citado com o dado real encontrado no código — não presumido.** Se não for possível verificar algum item, deve ser listado como "não verificável sem acesso a X" em vez de assumido.

### Fase 2 — Hipótese de causa raiz
Com base no diagnóstico, formular por escrito:
- Qual é a causa mais provável do freeze de tela inteira (ex: render síncrono de lista grande sem virtualização, fetch bloqueando thread principal por parsing pesado, re-render em cascata via Context).
- Qual é a causa mais provável da variação de tempo de carregamento (ex: requisições sequenciais em vez de paralelas, ausência de cache, waterfall de rede, ausência de estado de loading incremental/streaming).
- Priorizar as causas por **impacto estimado x esforço de correção**, em formato de tabela.

### Fase 3 — Plano de otimização (apresentar antes de codar)
Para cada problema identificado, apresentar:
- Problema
- Causa técnica
- Solução proposta (com API real, nome da lib e versão se aplicável)
- Risco de regressão comportamental (baixo/médio/alto) e por quê
- Métrica que vai comprovar a melhoria

Somente depois de este plano estar completo e coerente, iniciar a implementação.

### Fase 4 — Implementação
Aplicar as otimizações por categoria, na seguinte ordem de prioridade (maior impacto primeiro, tipicamente):

1. **Rede e dados**
   - Paralelizar requisições independentes (`Promise.all`) em vez de sequenciais.
   - Implementar cache local (ex: `react-query`/`@tanstack/react-query`, SWR pattern, ou cache manual com `AsyncStorage`/`MMKV`) evitando refetch desnecessário.
   - Carregar dados de forma incremental/paginada em vez de payload único gigante, quando a tela permitir sem alterar comportamento visível.
   - Mover parsing pesado de JSON para fora da thread principal quando possível.

2. **Listas e renderização**
   - Substituir qualquer `.map()` dentro de `ScrollView` por `FlatList`/`FlashList` (se já disponível no projeto) com `keyExtractor`, `getItemLayout` (quando o item tiver altura fixa), `windowSize`, `maxToRenderPerBatch`, `initialNumToRender` e `removeClippedSubviews` ajustados.
   - Aplicar `React.memo` em componentes de item de lista.
   - Extrair funções inline passadas como props para `useCallback`, e objetos/estilos literais para `useMemo` ou `StyleSheet.create` (nunca estilo inline recriado a cada render).

3. **Imagens**
   - Garantir dimensões explícitas e resize adequado ao tamanho de exibição real (não carregar imagem 4K para exibir em 80px).
   - Uso de cache de imagem em disco, se a lib já usada no projeto suportar.
   - Lazy load de imagens fora do viewport.

4. **JS thread / UI thread**
   - Uso de `InteractionManager.runAfterInteractions` para adiar trabalho não crítico até depois de animações/transições.
   - Verificar necessidade de mover cálculo pesado para worklet (`react-native-reanimated`) se já estiver no projeto, sem introduzir nova lib se não existir.

5. **Bundle e startup**
   - Confirmar Hermes ativo e bytecode pré-compilado.
   - Import seletivo de bibliotecas (evitar `import * as` de libs grandes).
   - Lazy load de telas não críticas via `React.lazy`/code splitting de navegação, se a stack de navegação já usada suportar sem alterar comportamento.

6. **Nativo (Android/iOS)**
   - Confirmar ProGuard/R8 habilitado em release.
   - Confirmar arquitetura de build por CPU separada quando aplicável.

### Fase 5 — Validação com métricas (obrigatório antes/depois)

Cada otimização precisa ser validada, citando explicitamente o método de medição:

| Métrica | Ferramenta | Antes | Depois | Meta |
|---|---|---|---|---|
| Tempo até interativo (TTI) da tela crítica | `react-native-performance` / Flipper / Perf Monitor | X ms | Y ms | ≤ 2s (paridade com web) |
| FPS durante scroll de lista | Flipper (React DevTools Profiler + Perf Monitor) ou `react-native` dev menu "Show Perf Monitor" | X fps | Y fps | ≥ 55-60 fps |
| Quantidade de re-renders por interação | React DevTools Profiler | X | Y | redução mensurável |
| Tempo de resposta de rede (waterfall) | Flipper Network Plugin / Chrome DevTools (debug remoto) | X ms | Y ms | requisições paralelas, sem redundância |
| Tamanho do bundle JS final | `npx react-native-bundle-visualizer` ou análise do `.jsbundle`/`index.android.bundle` | X MB | Y MB | redução mensurável |
| Uso de memória em runtime | Xcode Instruments / Android Studio Profiler | X MB | Y MB | redução ou estabilidade |
| Frames congelados (JS thread bloqueada) | Flipper Perf Monitor / Systrace (Android) | X ocorrências | Y ocorrências | 0 no fluxo crítico |

**Cada métrica reportada precisa ser citada com a ferramenta usada para obtê-la — nunca estimada sem instrumentação real.**

---

## FORMATO DE ENTREGA ESPERADO

1. Relatório de diagnóstico (Fase 1 e 2) por escrito, antes de qualquer código.
2. Plano de otimização (Fase 3) em tabela, com risco e métrica associados.
3. Implementação incremental por categoria (Fase 4), com o código completo dos arquivos alterados — nunca trechos parciais ou pseudocódigo.
4. Tabela de métricas antes/depois preenchida com valores reais obtidos via profiling (Fase 5), não estimativas.
5. Lista final de itens que **não puderam ser otimizados sem risco de alterar comportamento**, com justificativa técnica de por que foram deixados como estão.

---

## LEMBRETE FINAL PARA QUEM FOR EXECUTAR ESTE PROMPT

Não presuma bibliotecas que não estão no projeto. Não proponha reescrever a arquitetura de navegação ou estado global "do zero" — o objetivo é otimização cirúrgica do que já existe. Se uma otimização exigir uma dependência nova, isso deve ser explicitamente sinalizado como uma decisão a ser aprovada antes, nunca instalado silenciosamente. Priorize sempre a causa raiz real (medida) sobre suposições genéricas de "boas práticas" — toda otimização proposta deve estar amarrada a um dado de diagnóstico específico deste app.
