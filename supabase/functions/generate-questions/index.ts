import { createClient } from "npm:@supabase/supabase-js@2";
import type { User } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

interface QuestionItemConfig {
  index: number;
  type: "objetiva" | "discursiva";
  score: string;
  difficulty: "facil" | "intermediaria" | "avancada";
}

interface GenerateRequest {
  examId: string;
  examName: string;
  disciplineName: string;
  contents: string[];
  questionItems: QuestionItemConfig[];
  existingQuestions: string[];
  provider?: "gemini" | "groq" | "openrouter" | "nvidia";
  /** Texto extraído de materiais de base enviados pelo professor (opcional). */
  sourceMaterial?: string;
  /**
   * Quando true E há material de base, TODAS as questões devem ser retiradas
   * exclusivamente do material — nada de conhecimento geral. O professor
   * escolhe essa opção no painel (botão "Somente questões do material").
   */
  strictMaterial?: boolean;
}

interface GeneratedObjective {
  index: number;
  type: "objetiva";
  content: string;
  alternatives: { label: string; text: string; is_correct: boolean }[];
  justification: string;
  difficulty: string;
  score: string;
}

interface GeneratedDiscursive {
  index: number;
  type: "discursiva";
  content: string;
  expected_answer: string;
  correction_criteria: string;
  difficulty: string;
  score: string;
}

type GeneratedQuestion = GeneratedObjective | GeneratedDiscursive;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function errorResponse(message: string, status: number): Response {
  return jsonResponse({ error: message }, status);
}

export function buildPrompt(req: GenerateRequest): string {
  const difficultyMap: Record<string, string> = {
    facil: "Fácil",
    intermediaria: "Média",
    avancada: "Difícil",
  };

  const questionList = req.questionItems
    .map((q) => {
      const diff = difficultyMap[q.difficulty] ?? q.difficulty;
      if (q.type === "objetiva") {
        return `- Questão ${q.index}: Objetiva (5 alternativas A–E), dificuldade ${diff}, valendo ${q.score} pontos`;
      }
      return `- Questão ${q.index}: Discursiva, dificuldade ${diff}, valendo ${q.score} pontos`;
    })
    .join("\n");

  const sourceMaterial = (req.sourceMaterial ?? "").trim();
  const strict = req.strictMaterial === true && sourceMaterial.length > 0;

  const contentsText = strict
    ? "As questões devem tratar SOMENTE dos assuntos presentes no material de base abaixo."
    : req.contents.length > 0
      ? `Conteúdos a serem abordados: ${req.contents.join(", ")}`
      : "Conteúdos: geral da disciplina";

  const avoidText =
    req.existingQuestions.length > 0
      ? `\nEvite duplicar ou parafrasear estas questões já existentes:\n${req.existingQuestions.map((q) => `- ${q}`).join("\n")}`
      : "";

  const materialText = sourceMaterial
    ? strict
      ? `\nMaterial de base — FONTE ÚNICA E OBRIGATÓRIA das questões:\n${sourceMaterial.slice(0, 12000)}`
      : `\nMaterial de base (use apenas este conteúdo como fonte das questões, quando fornecido):\n${sourceMaterial.slice(0, 12000)}`
    : "";

  return `Você é um professor de Odontologia criando questões para uma prova acadêmica.

Disciplina: ${req.disciplineName}
Avaliação: ${req.examName}
${contentsText}
${materialText}

Gere exatamente as seguintes questões:
${questionList}
${avoidText}

Regras:
- Cada questão objetiva deve ter exatamente 5 alternativas (A, B, C, D, E), com apenas uma correta.
- O enunciado deve ser claro, clinicamente relevante e no nível de dificuldade especificado.
${strict
  ? "- REGRA OBRIGATÓRIA: todas as questões devem ser retiradas EXCLUSIVAMENTE do material de base abaixo. É proibido usar conhecimento geral ou qualquer informação que não esteja escrita no material. Cada enunciado, alternativa correta e justificativa deve corresponder a algo presente no material."
  : "- Quando houver material de base, baseie as questões somente no conteúdo dele, sem inventar informações fora dele."}
- NUNCA faça referência ao material de origem no enunciado, nas alternativas ou na justificativa. É proibido usar expressões como "de acordo com o material", "de acordo com o material recebido", "segundo o material", "conforme o texto", "no material apresentado", "com base no material" ou qualquer outra menção à fonte. Cada questão deve ser autossuficiente e tratar diretamente do assunto, como uma questão de prova comum.
- Para objetivas, inclua uma justificativa explicando por que a alternativa correta está certa.
- Para discursivas, inclua uma resposta esperada e critérios de correção.
- Não altere a quantidade, dificuldade ou pontuação das questões.
- Todo o conteúdo deve ser em português brasileiro.

Retorne um JSON válido no seguinte formato:
{
  "questions": [
    {
      "index": <número>,
      "type": "objetiva",
      "content": "<enunciado>",
      "alternatives": [
        {"label": "A", "text": "...", "is_correct": false},
        {"label": "B", "text": "...", "is_correct": true},
        {"label": "C", "text": "...", "is_correct": false},
        {"label": "D", "text": "...", "is_correct": false},
        {"label": "E", "text": "...", "is_correct": false}
      ],
      "justification": "<justificativa da resposta correta>",
      "difficulty": "<facil|intermediaria|avancada>",
      "score": "<pontuação>"
    },
    {
      "index": <número>,
      "type": "discursiva",
      "content": "<enunciado>",
      "expected_answer": "<resposta esperada>",
      "correction_criteria": "<critérios de correção>",
      "difficulty": "<facil|intermediaria|avancada>",
      "score": "<pontuação>"
    }
  ]
}

Retorne apenas o JSON, sem texto adicional.`;
}

/** Extrai o JSON de uma resposta que pode vir pura, com cercas ```json ou com texto ao redor. */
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

async function callGemini(prompt: string): Promise<{ questions: GeneratedQuestion[] }> {
  const apiKey = Deno.env.get("GEMINI_API_KEY");
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY não configurada");
  }

  const systemInstruction =
    "Você é um gerador de questões acadêmicas de Odontologia que retorna apenas JSON válido.";

  const models = ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite"];
  let lastError = "";

  for (let attempt = 0; attempt < 2; attempt++) {
    for (const model of models) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          system_instruction: {
            parts: [{ text: systemInstruction }],
          },
          contents: [
            {
              role: "user",
              parts: [{ text: prompt }],
            },
          ],
          generation_config: {
            temperature: 0.7,
            response_mime_type: "application/json",
          },
        }),
      });

      if (response.status === 503) {
        lastError = `Modelo ${model} sobrecarregado (503), tentativa ${attempt + 1}`;
        continue;
      }

      if (!response.ok) {
        const errText = await response.text();
        lastError = `Gemini API error ${response.status}: ${errText}`;
        continue;
      }

      const data = await response.json();
      const content = data.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!content) {
        lastError = "Resposta vazia do Gemini";
        continue;
      }

      const parsed = JSON.parse(content);
      if (!parsed.questions || !Array.isArray(parsed.questions)) {
        lastError = "Formato de resposta inválido do Gemini";
        continue;
      }

      return { questions: parsed.questions as GeneratedQuestion[] };
    }

    if (attempt < 1) {
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }

  throw new Error(lastError || "Nenhum modelo Gemini disponível");
}

async function callGroq(prompt: string, model: string): Promise<{ questions: GeneratedQuestion[] }> {
  const apiKey = Deno.env.get("GROQ_API_KEY");
  if (!apiKey) {
    throw new Error("GROQ_API_KEY não configurada");
  }

  const systemInstruction =
    "Você é um gerador de questões acadêmicas de Odontologia que retorna apenas JSON válido.";

  const url = "https://api.groq.com/openai/v1/chat/completions";

  let lastError = "";
  // Até 4 tentativas: o plano gratuito do Groq limita a 8000 tokens/min e
  // cada lote pede ~5000 tokens, então 429 em rajada é esperado. O erro 429
  // do Groq informa em quantos segundos tentar de novo ("try again in 9.435s"):
  // respeitar esse tempo é o que faz o lote passar na nova tentativa.
  // Antes o retry esperava só 2s/4s e falhava sempre dentro da mesma janela.
  let waitMs = 0;
  for (let attempt = 0; attempt < 4; attempt++) {
    waitMs = 0;
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: model,
          messages: [
            { role: "system", content: systemInstruction },
            { role: "user", content: prompt },
          ],
          temperature: 0.7,
          max_tokens: 16384,
          response_format: { type: "json_object" },
        }),
      });

      if (!response.ok) {
        const errText = await response.text();
        lastError = `Groq API error ${response.status}: ${errText}`;
        // 429 e 5xx são transitórios: tenta de novo. Outros erros, desiste.
        if (response.status !== 429 && response.status < 500) {
          throw new Error(lastError);
        }
        if (response.status === 429) {
          const m = errText.match(/try again in ([\d.]+)s/i);
          const secs = m ? parseFloat(m[1]) : 10;
          waitMs = Math.min(30000, Math.ceil(secs + 2) * 1000);
        } else {
          waitMs = 5000 * (attempt + 1);
        }
      } else {
        const data = await response.json();
        const content = data.choices?.[0]?.message?.content;
        if (!content) {
          lastError = "Resposta vazia do Groq";
          waitMs = 5000 * (attempt + 1);
        } else {
          const parsed = JSON.parse(content);
          if (!parsed.questions || !Array.isArray(parsed.questions)) {
            lastError = "Formato de resposta inválido do Groq";
            waitMs = 5000 * (attempt + 1);
          } else {
            return { questions: parsed.questions as GeneratedQuestion[] };
          }
        }
      }
    } catch (err) {
      // Erro de rede ou JSON inválido (resposta cortada): tenta de novo.
      if (err instanceof Error && err.message.startsWith("Groq API error")) throw err;
      lastError = err instanceof Error ? err.message : "Erro desconhecido do Groq";
      if (!waitMs) waitMs = 5000 * (attempt + 1);
    }

    if (attempt < 3 && waitMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }

  throw new Error(lastError || "Nenhuma resposta válida do Groq");
}

async function callOpenRouter(prompt: string, model: string): Promise<{ questions: GeneratedQuestion[] }> {
  const apiKey = Deno.env.get("OPENROUTER_API_KEY");
  if (!apiKey) {
    throw new Error("OPENROUTER_API_KEY não configurada");
  }

  const systemInstruction =
    "Você é um gerador de questões acadêmicas de Odontologia que retorna apenas JSON válido.";

  const url = "https://openrouter.ai/api/v1/chat/completions";

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: model,
      messages: [
        { role: "system", content: systemInstruction },
        { role: "user", content: prompt },
      ],
      temperature: 0.7,
      max_tokens: 8192,
      response_format: { type: "json_object" },
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`OpenRouter API error ${response.status}: ${errText}`);
  }

  const data = await response.json();
  const content = data.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error("Resposta vazia do OpenRouter");
  }

  const parsed = JSON.parse(content);
  if (!parsed.questions || !Array.isArray(parsed.questions)) {
    throw new Error("Formato de resposta inválido do OpenRouter");
  }

  return { questions: parsed.questions as GeneratedQuestion[] };
}

async function callNvidia(prompt: string, model: string): Promise<{ questions: GeneratedQuestion[] }> {
  const apiKey = Deno.env.get("NVIDIA_API_KEY");
  if (!apiKey) {
    throw new Error("NVIDIA_API_KEY não configurada");
  }

  const systemInstruction =
    "Você é um gerador de questões acadêmicas de Odontologia que retorna apenas JSON válido.";

  // NVIDIA NIM (build.nvidia.com) — nível gratuito, sem cartão, API
  // compatível com OpenAI: https://integrate.api.nvidia.com/v1.
  // Limites não publicados pela NVIDIA (relatos: ~40 req/min, ~1000/dia,
  // sem teto de tokens por minuto). Modelo padrão: Nemotron 3.5 Lightning
  // (rápido); troque por nvidia/nemotron-3-ultra-550b-a55b via NVIDIA_MODEL
  // para mais qualidade. O suporte a response_format JSON não foi
  // confirmado na documentação — se a API recusar, tenta de novo sem ele
  // e extrai o JSON da resposta.
  const url = "https://integrate.api.nvidia.com/v1/chat/completions";

  const doCall = async (withJsonFormat: boolean) => {
    const body: Record<string, unknown> = {
      model,
      messages: [
        { role: "system", content: systemInstruction },
        { role: "user", content: prompt },
      ],
      temperature: 0.7,
      max_tokens: 8192,
    };
    if (withJsonFormat) body.response_format = { type: "json_object" };
    return await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
    });
  };

  let response = await doCall(true);
  if (!response.ok) {
    const errText = await response.text();
    if (response.status === 400 && /response_format|json/i.test(errText)) {
      response = await doCall(false);
      if (!response.ok) {
        throw new Error(`NVIDIA API error ${response.status}: ${await response.text()}`);
      }
    } else {
      throw new Error(`NVIDIA API error ${response.status}: ${errText}`);
    }
  }

  const data = await response.json();
  const content = data.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error("Resposta vazia da NVIDIA");
  }

  const parsed = extractJson(content) as { questions?: unknown };
  if (!parsed.questions || !Array.isArray(parsed.questions)) {
    throw new Error("Formato de resposta inválido da NVIDIA");
  }

  return { questions: parsed.questions as GeneratedQuestion[] };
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

    const user: User = userData.user;

    const body: GenerateRequest = await req.json();

    if (!body.examId || !body.questionItems || body.questionItems.length === 0) {
      return errorResponse("Parâmetros inválidos: examId e questionItems são obrigatórios", 400);
    }

    const { data: exam, error: examError } = await supabase
      .from("exams")
      .select("id, name, user_id")
      .eq("id", body.examId)
      .maybeSingle();

    if (examError || !exam) {
      console.error("[generate-questions] exam lookup failed", {
        examId: body.examId,
        userId: user.id,
        examError: examError ? { code: examError.code, message: examError.message, details: examError.details, hint: examError.hint } : null,
      });
      return errorResponse(
        `Avaliação não encontrada${examError?.message ? `: ${examError.message}` : ""}`,
        404,
      );
    }

    if (exam.user_id !== user.id) {
      return errorResponse("Acesso negado", 403);
    }

    const provider = body.provider ?? "gemini";
    const prompt = buildPrompt(body);

    let result: { questions: GeneratedQuestion[] };

    if (provider === "groq") {
      const groqModel = Deno.env.get("GROQ_MODEL") || "openai/gpt-oss-120b";
      result = await callGroq(prompt, groqModel);
    } else if (provider === "openrouter") {
      const openrouterModel =
        Deno.env.get("OPENROUTER_MODEL") || "meta-llama/llama-3.3-70b-instruct:free";
      result = await callOpenRouter(prompt, openrouterModel);
    } else if (provider === "nvidia") {
      const nvidiaModel =
        Deno.env.get("NVIDIA_MODEL") || "nvidia/nemotron-3.5-lightning";
      result = await callNvidia(prompt, nvidiaModel);
    } else {
      result = await callGemini(prompt);
    }

    return jsonResponse({ questions: result.questions, provider });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Erro desconhecido";
    console.error("[generate-questions]", message);
    return errorResponse(message, 500);
  }
});
