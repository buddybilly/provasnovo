import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function errorResponse(message: string, status: number): Response {
  return jsonResponse({ error: message }, status);
}

interface CreateUserRequest {
  action?: "create" | "delete";
  email?: string;
  full_name?: string;
  password?: string;
  user_id?: string;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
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

    // Só um professor pode gerenciar usuários.
    const { data: callerProfile } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", userData.user.id)
      .maybeSingle();
    if (callerProfile?.role !== "professor") {
      return errorResponse("Somente professores podem gerenciar usuários", 403);
    }

    const body = (await req.json()) as CreateUserRequest;
    const action = body.action ?? "create";

    if (action === "delete") {
      const userId = (body.user_id ?? "").trim();
      if (!userId) return errorResponse("Informe o usuário a remover", 400);
      if (userId === userData.user.id) {
        return errorResponse("Você não pode remover o seu próprio usuário", 400);
      }
      const { error: delError } = await supabase.auth.admin.deleteUser(userId);
      if (delError) return errorResponse(delError.message, 400);
      await supabase.from("profiles").delete().eq("id", userId);
      return jsonResponse({ ok: true });
    }

    const email = (body.email ?? "").trim().toLowerCase();
    const fullName = (body.full_name ?? "").trim();
    const password = body.password ?? "";
    if (!EMAIL_RE.test(email)) return errorResponse("Informe um e-mail válido", 400);
    if (fullName.length < 2) return errorResponse("Informe o nome completo", 400);
    if (password.length < 6) {
      return errorResponse("A senha temporária precisa de ao menos 6 caracteres", 400);
    }

    const { data: created, error: createError } = await supabase.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name: fullName },
    });
    if (createError || !created.user) {
      const msg = createError?.message ?? "Não foi possível criar o usuário";
      if (/already registered|already exists/i.test(msg)) {
        return errorResponse("Já existe um usuário com este e-mail", 400);
      }
      return errorResponse(msg, 400);
    }

    const { error: profileError } = await supabase.from("profiles").upsert({
      id: created.user.id,
      full_name: fullName,
      role: "professor",
    });
    if (profileError) {
      return errorResponse(`Usuário criado, mas o perfil não foi salvo: ${profileError.message}`, 500);
    }

    return jsonResponse({ ok: true, user_id: created.user.id });
  } catch (err) {
    console.error("[create-user]", err);
    return errorResponse("Erro interno ao gerenciar o usuário", 500);
  }
});
