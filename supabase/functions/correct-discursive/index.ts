import { createClient } from "npm:@supabase/supabase-js@2";
import type { User } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

interface CorrectRequest {
  examId: string;
  responseId: string;
  provider?: "gemini" | "groq" | "openrouter" | "nvidia";
  groqModel?: string;
  openrouterModel?: string;
  nvidiaModel?: string;
}

interface CriterionSuggestion {
  criterion: string;
  met: boolean;
  comment: string;
}

interface Suggestion {
  suggested_score: number;
  max_score: number;
  criteria: CriterionSuggestion[];
  justification: string;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function errorResponse(message: string, status: number): Response {
  return jsonResponse({ error: message }, status);
}

/** Extrai o objeto JSON da resposta do modelo, tolerando cercas de código markdown. */
function extractJson(text: string): unknown {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(trimmed.slice(start, end + 1));
    }
    throw new Error("A IA não retornou um JSON válido");
  }
}

function parseSuggestion(raw: unknown, maxScore: number): Suggestion {
  if (typeof raw !== "object" || raw === null) {
    throw new Error("Formato de resposta inválido da IA");
  }
  const obj = raw as Record<string, unknown>;

  let suggested = Number(obj.suggested_score);
  if (!Number.isFinite(suggested)) {
    throw new Error("A IA não retornou uma nota sugerida válida");
  }
  suggested = Math.min(Math.max(suggested, 0), maxScore);
  // Arredonda para duas casas decimais.
  suggested = Math.round(suggested * 100) / 100;

  const criteriaRaw = Array.isArray(obj.criteria) ? obj.criteria : [];
  const criteria: CriterionSuggestion[] = criteriaRaw.map((c) => {
    const item = (typeof c === "object" && c !== null ? c : {}) as Record<string, unknown>;
    return {
      criterion: typeof item.criterion === "string" ? item.criterion : "Critério",
      met: item.met === true,
      comment: typeof item.comment === "string" ? item.comment : "",
    };
  });

  return {
    suggested_score: suggested,
    max_score: maxScore,
    criteria,
    justification: typeof obj.justification === "string" ? obj.justification : "",
  };
}

function buildPrompt(
  questionContent: string,
  answerText: string,
  expectedAnswer: string | null,
  correctionCriteria: string | null,
  criteriaRows: { criterion: string; score: number }[],
  maxScore: number,
): string {
  const criteriaList = criteriaRows.length > 0
    ? criteriaRows.map((c) => `- ${c.criterion} (vale ${c.score} pontos)`).join("\n")
    : (correctionCriteria ?? "Não informado");

  return `Você é um professor de Odontologia corrigindo uma resposta discursiva de uma prova acadêmica. Corrija com rigor acadêmico, em português brasileiro.

Enunciado da questão:
${questionContent}

Resposta esperada (espelho de correção):
${expectedAnswer ?? "Não informada"}

Critérios de correção:
${criteriaList}

Resposta do aluno:
${answerText}

A questão vale no máximo ${maxScore} pontos. Distribua a nota apenas conforme os critérios atendidos: atribua nota proporcional ao que a resposta demonstra, sem generosidade indevida e sem descontar o que não está nos critérios.

Retorne um JSON válido no seguinte formato:
{
  "suggested_score": <número entre 0 e ${maxScore}>,
  "max_score": ${maxScore},
  "criteria": [
    {"criterion": "<critério>", "met": true, "comment": "<por que foi atendido ou não>"},
    {"criterion": "<critério>", "met": false, "comment": "<o que faltou>"}
  ],
  "justification": "<justificativa da pontuação sugerida>"
}

Retorne apenas o JSON, sem texto adicional.`;
}

async function callGemini(prompt: string, maxScore: number): Promise<Suggestion> {
  const apiKey = Deno.env.get("GEMINI_API_KEY");
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY não configurada");
  }

  const systemInstruction =
    "Você é um corretor de respostas discursivas de Odontologia que retorna apenas JSON válido.";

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
            temperature: 0.2,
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

      try {
        return parseSuggestion(extractJson(content), maxScore);
      } catch (err) {
        lastError = err instanceof Error ? err.message : "Resposta inválida do Gemini";
        continue;
      }
    }

    if (attempt < 1) {
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }

  throw new Error(lastError || "Nenhum modelo Gemini disponível");
}

async function callGroq(prompt: string, model: string, maxScore: number): Promise<Suggestion> {
  const apiKey = Deno.env.get("GROQ_API_KEY");
  if (!apiKey) {
    throw new Error("GROQ_API_KEY não configurada");
  }

  const systemInstruction =
    "Você é um corretor de respostas discursivas de Odontologia que retorna apenas JSON válido.";

  const url = "https://api.groq.com/openai/v1/chat/completions";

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
      temperature: 0.2,
      max_tokens: 8192,
      response_format: { type: "json_object" },
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Groq API error ${response.status}: ${errText}`);
  }

  const data = await response.json();
  const content = data.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error("Resposta vazia do Groq");
  }

  return parseSuggestion(extractJson(content), maxScore);
}

async function callOpenRouter(prompt: string, model: string, maxScore: number): Promise<Suggestion> {
  const apiKey = Deno.env.get("OPENROUTER_API_KEY");
  if (!apiKey) {
    throw new Error("OPENROUTER_API_KEY não configurada");
  }

  const systemInstruction =
    "Você é um corretor de respostas discursivas de Odontologia que retorna apenas JSON válido.";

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
      temperature: 0.2,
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

  return parseSuggestion(extractJson(content), maxScore);
}

async function callNvidia(prompt: string, model: string, maxScore: number): Promise<Suggestion> {
  const apiKey = Deno.env.get("NVIDIA_API_KEY");
  if (!apiKey) {
    throw new Error("NVIDIA_API_KEY não configurada");
  }

  const systemInstruction =
    "Você é um corretor de respostas discursivas de Odontologia que retorna apenas JSON válido.";

  // NVIDIA NIM (build.nvidia.com) — nível gratuito, sem cartão, API
  // compatível com OpenAI. Mesmo modelo padrão da geração de questões
  // (Nemotron 3.5 Lightning); o suporte a response_format JSON não foi
  // confirmado — se a API recusar, tenta de novo sem ele.
  const url = "https://integrate.api.nvidia.com/v1/chat/completions";

  const doCall = async (withJsonFormat: boolean) => {
    const body: Record<string, unknown> = {
      model,
      messages: [
        { role: "system", content: systemInstruction },
        { role: "user", content: prompt },
      ],
      temperature: 0.2,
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

  return parseSuggestion(extractJson(content), maxScore);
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

    const body: CorrectRequest = await req.json();

    if (!body.examId || !body.responseId) {
      return errorResponse("Parâmetros inválidos: examId e responseId são obrigatórios", 400);
    }

    const { data: exam, error: examError } = await supabase
      .from("exams")
      .select("id, name, user_id")
      .eq("id", body.examId)
      .maybeSingle();

    if (examError || !exam) {
      return errorResponse("Avaliação não encontrada", 404);
    }

    if (exam.user_id !== user.id) {
      return errorResponse("Acesso negado", 403);
    }

    const { data: responseRow, error: responseError } = await supabase
      .from("responses")
      .select("id, exam_id, student_id, question_id, discursive_answer, score, approved, user_id")
      .eq("id", body.responseId)
      .eq("exam_id", body.examId)
      .maybeSingle();

    if (responseError || !responseRow) {
      return errorResponse("Resposta não encontrada", 404);
    }

    if (responseRow.user_id !== user.id) {
      return errorResponse("Acesso negado", 403);
    }

    const answerText = (responseRow.discursive_answer ?? "").trim();
    if (!answerText) {
      return errorResponse("Esta resposta não possui texto discursivo para corrigir", 400);
    }

    const { data: question, error: questionError } = await supabase
      .from("questions")
      .select("id, content, score")
      .eq("id", responseRow.question_id)
      .maybeSingle();

    if (questionError || !question) {
      return errorResponse("Questão não encontrada", 404);
    }

    const { data: answerKey } = await supabase
      .from("answer_keys")
      .select("expected_answer, correction_criteria")
      .eq("exam_id", body.examId)
      .eq("question_id", responseRow.question_id)
      .maybeSingle();

    const { data: criteriaRows } = await supabase
      .from("discursive_criteria")
      .select("criterion, score")
      .eq("question_id", responseRow.question_id)
      .order("created_at", { ascending: true });

    const criteriaList = (criteriaRows ?? []) as { criterion: string; score: number }[];
    const expectedAnswer = (answerKey?.expected_answer ?? null) as string | null;
    const correctionCriteria = (answerKey?.correction_criteria ?? null) as string | null;

    if (!expectedAnswer && !correctionCriteria && criteriaList.length === 0) {
      return errorResponse(
        "Não há resposta esperada ou critérios de correção cadastrados para esta questão. Cadastre o gabarito discursivo antes de corrigir com IA.",
        400,
      );
    }

    // Nota máxima: valor da questão na avaliação, senão o valor do banco de questões.
    const { data: examQuestion } = await supabase
      .from("exam_questions")
      .select("score")
      .eq("exam_id", body.examId)
      .eq("question_id", responseRow.question_id)
      .maybeSingle();

    const maxScore = Number(examQuestion?.score ?? question.score ?? 0) || 0;
    if (maxScore <= 0) {
      return errorResponse("Não foi possível determinar a nota máxima desta questão", 400);
    }

    const provider = body.provider ?? "gemini";
    const prompt = buildPrompt(
      question.content,
      answerText,
      expectedAnswer,
      correctionCriteria,
      criteriaList,
      maxScore,
    );

    let suggestion: Suggestion;
    if (provider === "groq") {
      const groqModel = body.groqModel || Deno.env.get("GROQ_MODEL") || "openai/gpt-oss-120b";
      suggestion = await callGroq(prompt, groqModel, maxScore);
    } else if (provider === "openrouter") {
      const openrouterModel =
        body.openrouterModel || Deno.env.get("OPENROUTER_MODEL") ||
        "meta-llama/llama-3.3-70b-instruct:free";
      suggestion = await callOpenRouter(prompt, openrouterModel, maxScore);
    } else if (provider === "nvidia") {
      const nvidiaModel =
        body.nvidiaModel || Deno.env.get("NVIDIA_MODEL") ||
        "nvidia/nemotron-3.5-lightning";
      suggestion = await callNvidia(prompt, nvidiaModel, maxScore);
    } else {
      suggestion = await callGemini(prompt, maxScore);
    }

    // A função apenas sugere; nada é salvo aqui. A nota só é publicada
    // após aprovação do professor no frontend.
    return jsonResponse({ suggestion, provider });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Erro desconhecido";
    console.error("[correct-discursive]", message);
    return errorResponse(message, 500);
  }
});
