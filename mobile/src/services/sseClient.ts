// ── Cliente SSE mínimo sobre XMLHttpRequest ──────────────────────────────────
// React Native não tem EventSource; o XHR do RN entrega responseText incremental
// (readyState LOADING), o que basta para o streaming progressivo de /api/library.

export interface SseConnection {
  close(): void;
}

// ── Por que o parse é AGENDADO e não roda a cada chunk ───────────────────────
// `xhr.responseText` é a resposta INTEIRA acumulada: o XMLHttpRequest.js do RN
// faz `this._response += chunk` a cada flush do NetworkingModule
// (MAX_CHUNK_SIZE_BETWEEN_FLUSHES = 8KB, ou 100ms). Essa concatenação vira uma
// rope, e QUALQUER indexOf/slice nela precisa ACHATÁ-LA — cópia O(n) por
// chamada de parse. Parsear a cada chunk custa O(n²):
//
//     payload   parse por chunk    com recuo
//       1 MB          19 ms          0,8 ms
//       4 MB         248 ms          3,8 ms
//       8 MB         975 ms         12,9 ms       (medido em V8/Node)
//
// Pior: o evento `basic` sozinho é ~90% do payload de /api/library e não produz
// NENHUM evento completo enquanto chega — eram centenas de achatamentos da
// string inteira sem entregar nada, travando a thread de JS no boot.
//
// Estratégia: se um parse não encontrou nenhum evento completo, exige o DOBRO
// de bytes novos antes da próxima tentativa; assim que encontra, volta ao passo
// fino. A sequência de eventos entregue é idêntica (mesmo conteúdo, mesma
// ordem) — só o número de tentativas cai.
const PARSE_STEP_BYTES = 32 * 1024;
const PARSE_MAX_BACKOFF_BYTES = 1024 * 1024;
// Rede lenta (ou pausa no meio do payload): entrega o que já chegou mesmo sem
// atingir o limiar de bytes, preservando a revelação progressiva do catálogo.
const PARSE_TAIL_DELAY_MS = 80;

export function connectSse(
  url: string,
  handlers: {
    onEvent: (event: string, data: string) => void;
    // Fim de uma passada de parse que entregou eventos: ponto para o consumidor
    // aplicar UM notify() por lote em vez de um por evento.
    onBatch?: () => void;
    onError: () => void;
    onDone: () => void;
  },
): SseConnection {
  const xhr = new XMLHttpRequest();
  let parsedOffset = 0;
  let closed = false;
  let nextParseAt = PARSE_STEP_BYTES;
  let backoffBytes = PARSE_STEP_BYTES;
  let tailTimer: ReturnType<typeof setTimeout> | null = null;

  const clearTailTimer = () => {
    if (tailTimer) {
      clearTimeout(tailTimer);
      tailTimer = null;
    }
  };

  const parseBuffer = (final: boolean) => {
    clearTailTimer();
    const text = xhr.responseText || '';
    let delivered = 0;
    // eventos completos terminam em \n\n
    while (true) {
      const boundary = text.indexOf('\n\n', parsedOffset);
      if (boundary < 0) break;
      const rawEvent = text.slice(parsedOffset, boundary);
      parsedOffset = boundary + 2;
      let eventName = 'message';
      const dataLines: string[] = [];
      for (const line of rawEvent.split('\n')) {
        if (line.startsWith('event:')) eventName = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
      }
      if (dataLines.length > 0 && !closed) {
        handlers.onEvent(eventName, dataLines.join('\n'));
        delivered++;
      }
    }

    // achou evento → próxima tentativa no passo fino; não achou → dobra a exigência
    backoffBytes = delivered > 0 ? PARSE_STEP_BYTES : Math.min(backoffBytes * 2, PARSE_MAX_BACKOFF_BYTES);
    nextParseAt = text.length + backoffBytes;

    if (delivered > 0 && !closed) handlers.onBatch?.();
    if (final && !closed) {
      closed = true;
      handlers.onDone();
    }
  };

  xhr.onreadystatechange = () => {
    if (closed) return;
    if (xhr.readyState === 3) {
      // .length numa rope é O(1) (não achata): dá para medir o que chegou barato
      if (xhr.responseText.length >= nextParseAt) parseBuffer(false);
      else if (!tailTimer) {
        tailTimer = setTimeout(() => {
          tailTimer = null;
          if (!closed) parseBuffer(false);
        }, PARSE_TAIL_DELAY_MS);
      }
    } else if (xhr.readyState === 4) {
      if (xhr.status >= 200 && xhr.status < 300) parseBuffer(true);
      else {
        clearTailTimer();
        closed = true;
        handlers.onError();
      }
    }
  };
  xhr.onerror = () => {
    if (!closed) {
      clearTailTimer();
      closed = true;
      handlers.onError();
    }
  };

  xhr.open('GET', url);
  xhr.setRequestHeader('Accept', 'text/event-stream');
  xhr.send();

  return {
    close() {
      closed = true;
      clearTailTimer();
      try {
        xhr.abort();
      } catch {
        // já finalizado
      }
    },
  };
}
