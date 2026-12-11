import { createClient } from "npm:@supabase/supabase-js@2";
import type { User } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

interface ParseRequest {
  examId: string;
  /** Texto das questões recebidas (colado ou extraído de arquivo). */
  text: string;
  provider?: "gemini" | "groq" | "openrouter" | "nvidia";
}

interface ParsedAlternative {
  label: string;
  text: string;
  is_correct: boolean;
}

interface ParsedQuestion {
  type: "objetiva" | "discursiva";
  content: string;
  alternatives: ParsedAlternative[];
  justification: string;
  expected_answer: string;
  correction_criteria: string;
  difficulty: string;
  score: string;
  has_answer_key: boolean;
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

export function buildPrompt(text: string): string {
  return `Você é um professor de Odontologia organizando questões que colegas enviaram para uma prova acadêmica. O texto abaixo contém questões já elaboradas (múltipla escolha e/ou abertas), possivelmente com o gabarito marcado de alguma forma.

Texto recebido:
${text.slice(0, 20000)}

Separe cada questão e retorne um JSON válido no seguinte formato:
{
  "questions": [
    {
      "type": "objetiva",
      "content": "<enunciado completo, sem o número da questão>",
      "alternatives": [
        {"label": "A", "text": "...", "is_correct": false},
        {"label": "B", "text": "...", "is_correct": true},
        {"label": "C", "text": "...", "is_correct": false},
        {"label": "D", "text": "...", "is_correct": false},
        {"label": "E", "text": "...", "is_correct": false}
      ],
      "justification": "<justificativa da resposta correta, quando houver no texto; senão deixe vazio>",
      "difficulty": "<facil|intermediaria|avancada — estime pelo enunciado>",
      "score": "<pontuação, quando informada no texto; senão deixe vazio>",
      "has_answer_key": true
    },
    {
      "type": "discursiva",
      "content": "<enunciado completo, sem o número da questão>",
      "alternatives": [],
      "justification": "",
      "expected_answer": "<resposta esperada, quando houver no texto; senão deixe vazio>",
      "correction_criteria": "<critérios de correção, quando houver no texto; senão deixe vazio>",
      "difficulty": "<facil|intermediaria|avancada — estime pelo enunciado>",
      "score": "<pontuação, quando informada no texto; senão deixe vazio>",
      "has_answer_key": false
    }
  ]
}

Regras:
- Não invente questões, alternativas nem respostas: use SOMENTE o que está escrito no texto.
- Cada questão objetiva deve ter as alternativas A–E exatamente como no texto (complete com texto vazio as que não existirem).
- A alternativa correta só deve ser marcada quando o texto indicar claramente: "Gabarito: X", "Resposta: X", "(correta)", "*", "✓" ou uma lista de gabarito no fim do texto. Se não houver indicação, deixe todas como is_correct false e has_answer_key false.
- Questão discursiva é a que não tem alternativas: enunciado + resposta esperada quando presente no texto.
- Se o texto trouxer uma lista de gabarito separada ("1 - B, 2 - A..."), aplique-a às questões correspondentes.
- Não altere o conteúdo dos enunciados e das alternativas, apenas limpe a formatação.
- Todo o conteúdo deve ser em português brasileiro.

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

function normalizeParsed(raw: unknown): ParsedQuestion[] {
  const obj = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const list = Array.isArray(obj.questions) ? obj.questions : [];
  const labels = ["A", "B", "C", "D", "E"];
  const out: ParsedQuestion[] = [];
  for (const item of list) {
    if (typeof item !== "object" || item === null) continue;
    const q = item as Record<string, unknown>;
    const content = typeof q.content === "string" ? q.content.trim() : "";
    if (!content) continue;
    const type = q.type === "discursiva" ? "discursiva" : "objetiva";
    const rawAlts = Array.isArray(q.alternatives) ? q.alternatives : [];
    const alternatives: ParsedAlternative[] = labels.map((label) => {
      const found = rawAlts.find(
        (a) => typeof a === "object" && a !== null && (a as { label?: string }).label === label,
      ) as { label?: string; text?: string; is_correct?: boolean } | undefined;
      return {
        label,
        text: typeof found?.text === "string" ? found.text : "",
        is_correct: found?.is_correct === true,
      };
    });
    const expected = typeof q.expected_answer === "string" ? q.expected_answer : "";
    out.push({
      type,
      content,
      alternatives: type === "objetiva" ? alternatives : [],
      justification: typeof q.justification === "string" ? q.justification : "",
      expected_answer: expected,
      correction_criteria: typeof q.correction_criteria === "string" ? q.correction_criteria : "",
      difficulty:
        typeof q.difficulty === "string" && ["facil", "intermediaria", "avancada"].includes(q.difficulty)
          ? q.difficulty
          : "intermediaria",
      score: typeof q.score === "string" || typeof q.score === "number" ? String(q.score) : "",
      has_answer_key:
        type === "objetiva"
          ? alternatives.some((a) => a.is_correct)
          : expected.trim().length > 0,
    });
  }
  return out;
}

async function callGemini(prompt: string): Promise<ParsedQuestion[]> {
  const apiKey = Deno.env.get("GEMINI_API_KEY");
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY não configurada");
  }

  const systemInstruction =
    "Você é um organizador de questões acadêmicas de Odontologia que retorna apenas JSON válido.";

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
        return normalizeParsed(extractJson(content));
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

async function callGroq(prompt: string, model: string): Promise<ParsedQuestion[]> {
  const apiKey = Deno.env.get("GROQ_API_KEY");
  if (!apiKey) {
    throw new Error("GROQ_API_KEY não configurada");
  }

  const systemInstruction =
    "Você é um organizador de questões acadêmicas de Odontologia que retorna apenas JSON válido.";

  const url = "https://api.groq.com/openai/v1/chat/completions";

  let lastError = "";
  // Até 3 tentativas: o plano gratuito do Groq limita a 8000 tokens/min.
  // O erro 429 informa em quantos segundos tentar de novo ("try again in
  // 9.435s"): respeitar esse tempo é o que faz a chamada passar.
  for (let attempt = 0; attempt < 3; attempt++) {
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
          temperature: 0.2,
          max_tokens: 8192,
          response_format: { type: "json_object" },
        }),
      });

      if (!response.ok) {
        const errText = await response.text();
        lastError = `Groq API error ${response.status}: ${errText}`;
        if (response.status === 429 && attempt < 2) {
          const m = errText.match(/try again in ([\d.]+)s/i);
          const secs = m ? parseFloat(m[1]) : 10;
          await new Promise((resolve) =>
            setTimeout(resolve, Math.min(30000, Math.ceil(secs + 2) * 1000)),
          );
          continue;
        }
        throw new Error(lastError);
      }

      const data = await response.json();
      const content = data.choices?.[0]?.message?.content;
      if (!content) {
        lastError = "Resposta vazia do Groq";
        continue;
      }

      return normalizeParsed(extractJson(content));
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("Groq API error")) throw err;
      lastError = err instanceof Error ? err.message : "Erro desconhecido do Groq";
    }
  }

  throw new Error(lastError || "Nenhuma resposta válida do Groq");
}

async function callOpenRouter(prompt: string, model: string): Promise<ParsedQuestion[]> {
  const apiKey = Deno.env.get("OPENROUTER_API_KEY");
  if (!apiKey) {
    throw new Error("OPENROUTER_API_KEY não configurada");
  }

  const systemInstruction =
    "Você é um organizador de questões acadêmicas de Odontologia que retorna apenas JSON válido.";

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

  return normalizeParsed(extractJson(content));
}

async function callNvidia(prompt: string, model: string): Promise<ParsedQuestion[]> {
  const apiKey = Deno.env.get("NVIDIA_API_KEY");
  if (!apiKey) {
    throw new Error("NVIDIA_API_KEY não configurada");
  }

  const systemInstruction =
    "Você é um organizador de questões acadêmicas de Odontologia que retorna apenas JSON válido.";

  // NVIDIA NIM (build.nvidia.com) — nível gratuito, sem cartão, API
  // compatível com OpenAI. O suporte a response_format JSON não foi
  // confirmado — se a API recusar, tenta de novo sem ele e extrai o JSON.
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

  return normalizeParsed(extractJson(content));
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

    const body: ParseRequest = await req.json();

    const text = (body.text ?? "").trim();
    if (!body.examId || !text) {
      return errorResponse("Parâmetros inválidos: examId e text são obrigatórios", 400);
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

    // Padrão Groq (mesmo padrão do painel); o painel sempre envia o
    // provedor escolhido pelo professor.
    const provider = body.provider ?? "groq";
    const prompt = buildPrompt(text);

    let questions: ParsedQuestion[];

    if (provider === "groq") {
      const groqModel = Deno.env.get("GROQ_MODEL") || "openai/gpt-oss-120b";
      questions = await callGroq(prompt, groqModel);
    } else if (provider === "openrouter") {
      const openrouterModel =
        Deno.env.get("OPENROUTER_MODEL") || "meta-llama/llama-3.3-70b-instruct:free";
      questions = await callOpenRouter(prompt, openrouterModel);
    } else if (provider === "nvidia") {
      const nvidiaModel =
        Deno.env.get("NVIDIA_MODEL") || "nvidia/nemotron-3.5-lightning";
      questions = await callNvidia(prompt, nvidiaModel);
    } else {
      questions = await callGemini(prompt);
    }

    return jsonResponse({ questions, provider });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Erro desconhecido";
    console.error("[parse-questions]", message);
    return errorResponse(message, 500);
  }
});
