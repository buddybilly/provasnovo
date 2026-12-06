import { useCallback, useEffect, useState } from 'react';
import { UserPlus, Trash2, Eye, EyeOff, RefreshCw, CheckCircle2, AlertTriangle, KeyRound } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/context/AuthContext';
import type { Profile } from '@/types/database';

type CreatedUser = {
  fullName: string;
  email: string;
  password: string;
};

function generatePassword(): string {
  const chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
}

async function invokeErrorDetail(invokeError: unknown): Promise<string> {
  let detail = (invokeError as { message?: string })?.message ?? 'Erro ao falar com o servidor.';
  const ctx = (invokeError as { context?: { json(): Promise<unknown> } }).context;
  if (ctx) {
    try {
      const errBody = (await ctx.json()) as { error?: string };
      detail = errBody?.error ?? detail;
    } catch {
      // Mantém a mensagem original.
    }
  }
  return detail;
}

export function UsersPage() {
  const { user } = useAuth();
  const [users, setUsers] = useState<Profile[]>([]);
  const [loading, setLoading] = useState(true);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [creating, setCreating] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedUser | null>(null);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    const { data, error: loadError } = await supabase
      .from('profiles')
      .select('id, full_name, role, created_at, updated_at')
      .eq('role', 'professor')
      .order('full_name', { ascending: true });
    if (loadError) {
      setError(`Não foi possível listar os usuários: ${loadError.message}`);
    } else {
      setUsers((data ?? []) as Profile[]);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  const handleCreate = async () => {
    setError(null);
    setCreated(null);
    const name = fullName.trim();
    const mail = email.trim().toLowerCase();
    if (name.length < 2) {
      setError('Informe o nome completo do professor.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) {
      setError('Informe um e-mail válido.');
      return;
    }
    if (password.length < 6) {
      setError('A senha temporária precisa de ao menos 6 caracteres.');
      return;
    }
    setCreating(true);
    const { data, error: invokeError } = await supabase.functions.invoke('create-user', {
      body: { action: 'create', email: mail, full_name: name, password },
    });
    setCreating(false);
    if (invokeError) {
      setError(await invokeErrorDetail(invokeError));
      return;
    }
    if (!data?.ok) {
      setError('Não foi possível criar o usuário.');
      return;
    }
    setCreated({ fullName: name, email: mail, password });
    setFullName('');
    setEmail('');
    setPassword('');
    await loadUsers();
  };

  const handleDelete = async (target: Profile) => {
    if (target.id === user?.id) return;
    if (!window.confirm(`Remover o usuário ${target.full_name}? Ele não vai mais conseguir entrar no app.`)) return;
    setError(null);
    setDeletingId(target.id);
    const { data, error: invokeError } = await supabase.functions.invoke('create-user', {
      body: { action: 'delete', user_id: target.id },
    });
    setDeletingId(null);
    if (invokeError) {
      setError(await invokeErrorDetail(invokeError));
      return;
    }
    if (!data?.ok) {
      setError('Não foi possível remover o usuário.');
      return;
    }
    await loadUsers();
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-navy-900">Usuários</h1>
        <p className="text-sm text-navy-500">
          Professores com acesso ao app. Os novos usuários entram com o e-mail e a senha temporária abaixo.
        </p>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          <AlertTriangle size={18} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {created && (
        <div className="rounded-lg border border-green-200 bg-green-50 p-4 text-sm text-green-800">
          <p className="flex items-center gap-2 font-semibold">
            <CheckCircle2 size={18} /> Usuário criado: {created.fullName}
          </p>
          <p className="mt-2">Passe estes dados para ele entrar no app:</p>
          <p className="mt-1 font-mono text-[13px]">E-mail: {created.email}</p>
          <p className="font-mono text-[13px]">Senha temporária: {created.password}</p>
          <p className="mt-2 text-green-700">
            Depois ele pode trocar a senha em “Esqueci a senha”, na tela de login.
          </p>
        </div>
      )}

      <div className="card p-5">
        <h2 className="flex items-center gap-2 text-base font-semibold text-navy-900">
          <UserPlus size={18} /> Inserir novo usuário
        </h2>
        <div className="mt-4 grid gap-4 md:grid-cols-3">
          <div>
            <label className="label-field" htmlFor="new-user-name">Nome completo</label>
            <input
              id="new-user-name"
              className="input-field"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Ex.: Profa. Maria Silva"
            />
          </div>
          <div>
            <label className="label-field" htmlFor="new-user-email">E-mail</label>
            <input
              id="new-user-email"
              type="email"
              className="input-field"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="professor@exemplo.com"
            />
          </div>
          <div>
            <label className="label-field" htmlFor="new-user-password">Senha temporária</label>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <input
                  id="new-user-password"
                  type={showPassword ? 'text' : 'password'}
                  className="input-field pr-10"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Mínimo 6 caracteres"
                />
                <button
                  type="button"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-navy-400 hover:text-navy-700"
                  onClick={() => setShowPassword((v) => !v)}
                  title={showPassword ? 'Esconder senha' : 'Mostrar senha'}
                >
                  {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </div>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setPassword(generatePassword())}
                title="Gerar uma senha aleatória"
              >
                <KeyRound size={16} /> Gerar
              </button>
            </div>
          </div>
        </div>
        <div className="mt-4">
          <button className="btn-primary" onClick={handleCreate} disabled={creating}>
            {creating ? <RefreshCw size={16} className="animate-spin" /> : <UserPlus size={16} />}
            {creating ? 'Criando…' : 'Criar usuário'}
          </button>
        </div>
      </div>

      <div className="card p-5">
        <h2 className="text-base font-semibold text-navy-900">Professores cadastrados</h2>
        {loading ? (
          <p className="mt-3 text-sm text-navy-500">Carregando…</p>
        ) : users.length === 0 ? (
          <p className="mt-3 text-sm text-navy-500">Nenhum professor cadastrado.</p>
        ) : (
          <ul className="mt-3 divide-y divide-navy-100">
            {users.map((u) => (
              <li key={u.id} className="flex items-center justify-between gap-3 py-3">
                <div>
                  <p className="font-medium text-navy-900">
                    {u.full_name}
                    {u.id === user?.id && (
                      <span className="badge ml-2 bg-navy-100 text-navy-700">você</span>
                    )}
                  </p>
                  <p className="text-sm text-navy-500">
                    Professor · desde {new Date(u.created_at).toLocaleDateString('pt-BR')}
                  </p>
                </div>
                {u.id !== user?.id && (
                  <button
                    className="btn-ghost text-red-600 hover:bg-red-50"
                    onClick={() => void handleDelete(u)}
                    disabled={deletingId === u.id}
                    title="Remover usuário"
                  >
                    <Trash2 size={16} />
                    {deletingId === u.id ? 'Removendo…' : 'Remover'}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
