import { createClient } from "npm:@supabase/supabase-js@2";
import type { User } from "npm:@supabase/supabase-js@2";

/**
 * verify-reading — segunda leitura independente da folha de respostas
 * pela Gemini visão (decisão do Francisco em 2026-12-13).
 *
 * Recebe a imagem reduzida da folha + a leitura do OMR. A leitura do OMR
 * NÃO entra no prompt (para a Gemini ler sem viés); a concordância por
 * questão é calculada aqui, depois da leitura da IA, e também no cliente.
 *
 * Retorna { model, readings: [{questionNumber, marked[]}], agreement:
 * [{questionNumber, omrMarked, geminiMarked, agree}] }.
 *
 * verify_jwt ligado (config.toml) + checagem de usuário autenticado,
 * mesmo padrão das outras funções. A chave GEMINI_API_KEY é a secret já
 * configurada no projeto — nunca vai para o frontend.
 */

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

interface VerifyQuestion {
  questionNumber: number;
  omrMarked: string[];
  omrStatus: string;
}

interface VerifyRequest {
  imageBase64: string;
  mimeType: string;
  questions: VerifyQuestion[];
}

const LABELS = ["A", "B", "C", "D", "E"];
// Imagem reduzida no cliente (≤1280px JPEG): teto generoso só contra abuso.
const MAX_IMAGE_BASE64_CHARS = 6_000_000;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function errorResponse(message: string, status: number): Response {
  return jsonResponse({ error: message }, status);
}

function extractJson(content: string): unknown {
  const trimmed = content.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (fenced) return JSON.parse(fenced[1].trim());
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start !== -1 && end > start) return JSON.parse(trimmed.slice(start, end + 1));
    throw new Error("Não foi possível extrair JSON da resposta");
  }
}

function buildPrompt(questionNumbers: number[]): string {
  return `Você está lendo a foto de uma folha de respostas de prova (gabarito do aluno).
A folha tem um quadro de respostas com moldura preta grossa. Dentro dele, cada questão aparece pelo número, seguida de 5 bolhas (círculos) com as letras A, B, C, D, E. As questões podem estar em duas colunas: leia pelo NÚMERO impresso de cada questão, não pela posição.

Leia independentemente, questão por questão, quais bolhas estão marcadas pelo aluno:
- Bolha preenchida de preto/caneta = marcada.
- Bolha com X, risco ou rasura = marcada (conte a letra).
- Duas ou mais bolhas marcadas na mesma questão = liste todas as letras.
- Nenhuma bolha marcada = lista vazia (em branco).
- Não chute: só liste letra com marca visível dentro da bolha.

Questões a ler (exatamente estas, nesta ordem): ${questionNumbers.join(", ")}.

Leia também o NOME MANUSCRITO do aluno no cabeçalho da folha (campo "Nome:"). Transcreva exatamente o que está escrito à mão, sem completar nem corrigir. Se o campo estiver em branco ou ilegível, devolva name vazio e confidence 0. confidence é sua certeza na transcrição, de 0 a 1.

Retorne APENAS JSON válido, sem texto adicional, neste formato:
{"studentName": {"name": "Maria Silva", "confidence": 0.9}, "readings": [{"questionNumber": ${questionNumbers[0] ?? 1}, "marked": ["A"]}, {"questionNumber": ${questionNumbers[1] ?? 2}, "marked": []}]}
Uma entrada para CADA questão pedida. "marked" só pode conter letras de A a E.`;
}

async function callGeminiVision(
  prompt: string,
  imageBase64: string,
  mimeType: string,
): Promise<{ model: string; readings: { questionNumber: number; marked: string[] }[]; studentName: { name: string; confidence: number } | null }> {
  const apiKey = Deno.env.get("GEMINI_API_KEY");
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY não configurada");
  }

  // Mesmos modelos gratuitos já usados na generate-questions.
  const models = ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite"];
  // Orçamento por modelo: visão com imagem de 1280px raramente responde
  // em <9s no flash (o teto antigo de 9s/modelo + 15s no cliente
  // derrubava a conferência — 2026-12-13 10:48). Primeiro modelo ganha
  // 12s; os de reserva, o que restar do teto total de 24s (cliente: 28s).
  const budgets = [12000, 7000, 7000];
  let lastError = "";
  const deadline = Date.now() + 24000;
  const retried = new Set<string>();

  for (let i = 0; i < models.length; i++) {
    const model = models[i];
    const remaining = deadline - Date.now();
    if (remaining < 4000) break;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(Math.min(budgets[i], remaining)),
        body: JSON.stringify({
          system_instruction: {
            parts: [{
              text: "Você lê folhas de respostas de prova e retorna apenas JSON válido, sem inventar marcações.",
            }],
          },
          contents: [
            {
              role: "user",
              parts: [
                { text: prompt },
                { inline_data: { mime_type: mimeType, data: imageBase64 } },
              ],
            },
          ],
          generation_config: {
            temperature: 0,
            // 1200 incluía os tokens de raciocínio do modelo e podia
            // truncar/esvaziar a resposta; a leitura em si é curta.
            max_output_tokens: 4096,
            response_mime_type: "application/json",
          },
        }),
      });

      if (!response.ok) {
        lastError = `Gemini API error ${response.status}: ${(await response.text()).slice(0, 300)}`;
        // 429/503 transitório: uma repetição curta do mesmo modelo,
        // dentro do teto total, antes de cair para o de reserva.
        if (
          (response.status === 429 || response.status === 503) &&
          !retried.has(model) &&
          deadline - Date.now() > 6000
        ) {
          retried.add(model);
          await new Promise((r) => setTimeout(r, 1200));
          i--;
        }
        continue;
      }

      const data = await response.json();
      const candidate = data.candidates?.[0];
      const content = (candidate?.content?.parts ?? [])
        .map((p: { text?: string }) => p.text ?? "")
        .join("");
      if (!content) {
        lastError = `Resposta vazia do Gemini (finishReason: ${candidate?.finishReason ?? "?"})`;
        continue;
      }

      const parsed = extractJson(content) as { readings?: unknown; studentName?: unknown };
      if (!Array.isArray(parsed.readings)) {
        lastError = "Formato de resposta inválido do Gemini";
        continue;
      }

      const readings = parsed.readings
        .filter(
          (r): r is { questionNumber: number; marked: unknown } =>
            typeof r === "object" && r !== null &&
            typeof (r as { questionNumber?: unknown }).questionNumber === "number",
        )
        .map((r) => ({
          questionNumber: r.questionNumber,
          marked: Array.isArray(r.marked)
            ? r.marked.filter((l): l is string => typeof l === "string" && LABELS.includes(l))
            : [],
        }));

      if (readings.length === 0) {
        lastError = "Gemini não devolveu nenhuma questão";
        continue;
      }

      const rawName = parsed.studentName as { name?: unknown; confidence?: unknown } | null;
      const studentName = rawName && typeof rawName === "object"
        ? {
            name: typeof rawName.name === "string"
              ? rawName.name.replace(/\s+/g, " ").trim().slice(0, 120)
              : "",
            confidence: typeof rawName.confidence === "number" && Number.isFinite(rawName.confidence)
              ? Math.min(1, Math.max(0, rawName.confidence))
              : 0,
          }
        : null;
      return { model, readings, studentName };
    } catch (err) {
      const isTimeout =
        err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      lastError = isTimeout
        ? `timeout no modelo ${model}`
        : err instanceof Error
        ? err.message
        : "Erro desconhecido do Gemini";
      // Timeout do flash ainda tenta o lite (mais rápido) se restar
      // orçamento; o laço para sozinho quando o teto acaba.
    }
  }

  throw new Error(lastError || "Nenhum modelo Gemini disponível");
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return errorResponse("Método não permitido", 405);
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceRoleKey) {
      return errorResponse("Configuração do servidor incompleta", 500);
    }

    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return errorResponse("Token de autenticação ausente", 401);
    }

    const supabase = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const { data: userData, error: userError } = await supabase.auth.getUser(
      authHeader.replace("Bearer ", ""),
    );

    if (userError || !userData.user) {
      return errorResponse("Usuário não autenticado", 401);
    }

    const _user: User = userData.user;

    const body: VerifyRequest = await req.json();

    if (!body.imageBase64 || typeof body.imageBase64 !== "string") {
      return errorResponse("Parâmetros inválidos: imageBase64 é obrigatório", 400);
    }
    if (body.imageBase64.length > MAX_IMAGE_BASE64_CHARS) {
      return errorResponse("Imagem grande demais para a conferência", 400);
    }
    if (!Array.isArray(body.questions) || body.questions.length === 0 || body.questions.length > 60) {
      return errorResponse("Parâmetros inválidos: questions (1 a 60) é obrigatório", 400);
    }

    const mimeType = /^image\/(jpeg|png|webp)$/.test(body.mimeType ?? "")
      ? body.mimeType
      : "image/jpeg";

    const questionNumbers = body.questions.map((q) => q.questionNumber);
    const { model, readings, studentName } = await callGeminiVision(
      buildPrompt(questionNumbers),
      body.imageBase64,
      mimeType,
    );

    const byQuestion = new Map(readings.map((r) => [r.questionNumber, r.marked]));
    const agreement = body.questions.map((q) => {
      const geminiMarked = byQuestion.get(q.questionNumber) ?? null;
      const omrMarked = (q.omrMarked ?? []).filter((l) => LABELS.includes(l));
      const agree =
        geminiMarked !== null &&
        omrMarked.length === geminiMarked.length &&
        omrMarked.every((l) => geminiMarked.includes(l));
      return { questionNumber: q.questionNumber, omrMarked, geminiMarked, agree };
    });

    return jsonResponse({ model, readings, agreement, studentName });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Erro desconhecido";
    console.error("[verify-reading]", message);
    // Status distingue a causa para o cliente mostrar o motivo certo.
    const status = /timeout/i.test(message)
      ? 504
      : /\b429\b/.test(message)
      ? 429
      : /não configurada/i.test(message)
      ? 500
      : 502;
    return errorResponse(message, status);
  }
});
