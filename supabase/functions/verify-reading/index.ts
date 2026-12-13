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

Retorne APENAS JSON válido, sem texto adicional, neste formato:
{"readings": [{"questionNumber": ${questionNumbers[0] ?? 1}, "marked": ["A"]}, {"questionNumber": ${questionNumbers[1] ?? 2}, "marked": []}]}
Uma entrada para CADA questão pedida. "marked" só pode conter letras de A a E.`;
}

async function callGeminiVision(
  prompt: string,
  imageBase64: string,
  mimeType: string,
): Promise<{ model: string; readings: { questionNumber: number; marked: string[] }[] }> {
  const apiKey = Deno.env.get("GEMINI_API_KEY");
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY não configurada");
  }

  // Mesmos modelos gratuitos já usados na generate-questions.
  const models = ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite"];
  let lastError = "";
  // Teto total da conferência: 3 modelos × 25s fazia a correção
  // "demorar muito" (2026-12-13). Modelo lento = indisponível rápido,
  // a correção segue só com o OMR e avisa.
  const deadline = Date.now() + 18000;

  for (const model of models) {
    const remaining = deadline - Date.now();
    if (remaining < 3000) break;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(Math.min(9000, remaining)),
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
            max_output_tokens: 1200,
            response_mime_type: "application/json",
          },
        }),
      });

      if (!response.ok) {
        lastError = `Gemini API error ${response.status}: ${await response.text()}`;
        continue;
      }

      const data = await response.json();
      const content = data.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!content) {
        lastError = "Resposta vazia do Gemini";
        continue;
      }

      const parsed = extractJson(content) as { readings?: unknown };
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

      return { model, readings };
    } catch (err) {
      lastError = err instanceof Error ? err.message : "Erro desconhecido do Gemini";
      // Timeout não tenta o próximo modelo: só somaria espera.
      if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) break;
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
    const { model, readings } = await callGeminiVision(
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

    return jsonResponse({ model, readings, agreement });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Erro desconhecido";
    console.error("[verify-reading]", message);
    return errorResponse(message, 500);
  }
});
