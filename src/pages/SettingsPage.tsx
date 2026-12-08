import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/context/AuthContext';
import { loadSettings, saveSettings, type AiProvider, type Difficulty } from '@/lib/settings';
import type { Institution } from '@/types/database';
import {
  AlertCircle,
  Building2,
  CheckCircle2,
  Cpu,
  KeyRound,
  Loader2,
  LogOut,
  Save,
  Settings,
  ShieldCheck,
  Sparkles,
  User,
} from 'lucide-react';

const difficultyLabels: Record<Difficulty, string> = {
  facil: 'Fácil',
  intermediaria: 'Intermediária',
  avancada: 'Avançada',
};

export function SettingsPage() {
  const { user, profile, signOut } = useAuth();
  const [settings, setSettings] = useState(loadSettings);
  const [institutions, setInstitutions] = useState<Institution[]>([]);
  const [loadingInstitutions, setLoadingInstitutions] = useState(true);

  const [fullName, setFullName] = useState(profile?.full_name ?? '');
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileMessage, setProfileMessage] = useState<string | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [prefsSaved, setPrefsSaved] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  useEffect(() => {
    setFullName(profile?.full_name ?? '');
  }, [profile?.full_name]);

  useEffect(() => {
    async function loadInstitutions() {
      setLoadingInstitutions(true);
      const { data, error } = await supabase.from('institutions').select('*').order('name');
      if (!error) setInstitutions((data as Institution[]) ?? []);
      setLoadingInstitutions(false);
    }
    loadInstitutions();
  }, []);

  function updateSettings(patch: Parameters<typeof saveSettings>[0]) {
    setSettings(saveSettings(patch));
    setPrefsSaved(true);
    window.setTimeout(() => setPrefsSaved(false), 3000);
  }

  async function handleSaveProfile() {
    if (!user) return;
    if (!fullName.trim()) {
      setProfileError('Informe o nome completo.');
      setProfileMessage(null);
      return;
    }
    setSavingProfile(true);
    setProfileError(null);
    setProfileMessage(null);
    const { error } = await supabase
      .from('profiles')
      .update({ full_name: fullName.trim() })
      .eq('id', user.id);
    if (error) {
      setProfileError(`Não foi possível salvar o perfil: ${error.message}`);
    } else {
      setProfileMessage('Perfil salvo com sucesso.');
    }
    setSavingProfile(false);
  }

  async function handleSignOut() {
    setSigningOut(true);
    await signOut();
  }

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex items-center gap-3">
        <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br from-teal-500 to-teal-700 text-white shadow-sm">
          <Settings size={24} />
        </div>
        <div>
          <h1 className="font-display text-xl font-bold text-navy-900 sm:text-2xl">Configurações</h1>
          <p className="text-sm text-navy-500">Perfil, preferências de geração de provas e integração com IA.</p>
        </div>
      </div>

      {/* Perfil do professor */}
      <section className="card p-5 sm:p-6">
        <div className="mb-4 flex items-center gap-2">
          <User size={20} className="text-teal-600" />
          <h2 className="font-display text-lg font-bold text-navy-900">Perfil do professor</h2>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="label-field" htmlFor="profileName">Nome completo</label>
            <input
              id="profileName"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className="input-field"
              placeholder="Dr(a). Nome Sobrenome"
            />
          </div>
          <div>
            <label className="label-field" htmlFor="profileEmail">E-mail</label>
            <input id="profileEmail" value={user?.email ?? ''} readOnly className="input-field bg-navy-50" />
          </div>
          <div>
            <label className="label-field">Função</label>
            <input value={profile?.role ?? 'professor'} readOnly className="input-field bg-navy-50" />
          </div>
          <div>
            <label className="label-field">ID do usuário</label>
            <input value={user?.id ?? ''} readOnly className="input-field bg-navy-50 font-mono text-xs" />
          </div>
        </div>
        {profileError && (
          <p className="mt-4 flex items-center gap-2 text-sm text-red-600">
            <AlertCircle size={16} /> {profileError}
          </p>
        )}
        {profileMessage && (
          <p className="mt-4 flex items-center gap-2 text-sm text-teal-700">
            <CheckCircle2 size={16} /> {profileMessage}
          </p>
        )}
        <div className="mt-5 flex flex-col gap-3 sm:flex-row">
          <button onClick={handleSaveProfile} disabled={savingProfile} className="btn-primary">
            {savingProfile ? <Loader2 size={18} className="animate-spin" /> : <Save size={18} />}
            Salvar perfil
          </button>
          <button onClick={handleSignOut} disabled={signingOut} className="btn-secondary">
            {signingOut ? <Loader2 size={18} className="animate-spin" /> : <LogOut size={18} />}
            Sair
          </button>
        </div>
      </section>

      {/* Preferências de geração de provas */}
      <section className="card p-5 sm:p-6">
        <div className="mb-1 flex items-center gap-2">
          <Sparkles size={20} className="text-teal-600" />
          <h2 className="font-display text-lg font-bold text-navy-900">Preferências de geração de provas</h2>
        </div>
        <p className="mb-4 text-sm text-navy-500">
          Estas preferências são salvas neste navegador e usadas como padrão ao criar novas avaliações.
        </p>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div>
            <label className="label-field" htmlFor="aiProvider">Provedor de IA padrão</label>
            <select
              id="aiProvider"
              value={settings.aiProvider}
              onChange={(e) => updateSettings({ aiProvider: e.target.value as AiProvider })}
              className="input-field"
            >
              <option value="gemini">Gemini</option>
              <option value="groq">Groq</option>
              <option value="openrouter">OpenRouter</option>
              <option value="nvidia">NVIDIA NIM</option>
            </select>
          </div>
          <div>
            <label className="label-field" htmlFor="defaultDifficulty">Dificuldade padrão</label>
            <select
              id="defaultDifficulty"
              value={settings.defaultDifficulty}
              onChange={(e) => updateSettings({ defaultDifficulty: e.target.value as Difficulty })}
              className="input-field"
            >
              <option value="facil">{difficultyLabels.facil}</option>
              <option value="intermediaria">{difficultyLabels.intermediaria}</option>
              <option value="avancada">{difficultyLabels.avancada}</option>
            </select>
          </div>
          <div>
            <label className="label-field" htmlFor="defaultMaxScore">Nota máxima padrão</label>
            <input
              id="defaultMaxScore"
              type="number"
              min={0.5}
              step={0.5}
              value={settings.defaultMaxScore}
              onChange={(e) => {
                const value = parseFloat(e.target.value);
                if (!Number.isNaN(value) && value > 0) updateSettings({ defaultMaxScore: value });
              }}
              className="input-field"
            />
          </div>
        </div>
        {prefsSaved && (
          <p className="mt-4 flex items-center gap-2 text-sm text-teal-700">
            <CheckCircle2 size={16} /> Preferências salvas neste navegador.
          </p>
        )}
      </section>

      {/* Instituição padrão */}
      <section className="card p-5 sm:p-6">
        <div className="mb-1 flex items-center gap-2">
          <Building2 size={20} className="text-teal-600" />
          <h2 className="font-display text-lg font-bold text-navy-900">Instituição padrão</h2>
        </div>
        <p className="mb-4 text-sm text-navy-500">
          A instituição escolhida aqui será sugerida como padrão nas novas avaliações.
        </p>
        {loadingInstitutions ? (
          <div className="flex justify-center py-6">
            <Loader2 size={24} className="animate-spin text-teal-600" />
          </div>
        ) : (
          <div>
            <label className="label-field" htmlFor="defaultInstitution">Instituição</label>
            <select
              id="defaultInstitution"
              value={settings.defaultInstitutionId ?? ''}
              onChange={(e) =>
                updateSettings({ defaultInstitutionId: e.target.value ? e.target.value : null })
              }
              className="input-field"
            >
              <option value="">Nenhuma instituição padrão</option>
              {institutions.map((inst) => (
                <option key={inst.id} value={inst.id}>
                  {inst.name}
                  {inst.acronym ? ` (${inst.acronym})` : ''}
                </option>
              ))}
            </select>
            {institutions.length === 0 && (
              <p className="mt-2 text-sm text-navy-500">
                Nenhuma instituição cadastrada ainda. Cadastre uma ao criar uma avaliação.
              </p>
            )}
          </div>
        )}
      </section>

      {/* Integração com IA */}
      <section className="card p-5 sm:p-6">
        <div className="mb-1 flex items-center gap-2">
          <Cpu size={20} className="text-teal-600" />
          <h2 className="font-display text-lg font-bold text-navy-900">Integração com IA</h2>
        </div>
        <p className="mb-4 text-sm text-navy-500">
          A geração de questões é feita pela função <code className="font-mono text-xs">generate-questions</code> do
          Supabase, que chama o provedor escolhido.
        </p>
        <ul className="space-y-3 text-sm text-navy-700">
          <li className="flex items-start gap-2.5">
            <Sparkles size={18} className="mt-0.5 shrink-0 text-teal-600" />
            <span>
              <strong>Gemini</strong> é o provedor padrão. <strong>Groq</strong> e{' '}
              <strong>OpenRouter</strong> são alternativas, usadas quando selecionadas nas preferências acima ou no
              painel de geração.
            </span>
          </li>
          <li className="flex items-start gap-2.5">
            <KeyRound size={18} className="mt-0.5 shrink-0 text-teal-600" />
            <span>
              As chaves de API (<code className="font-mono text-xs">GEMINI_API_KEY</code>,{' '}
              <code className="font-mono text-xs">GROQ_API_KEY</code> e{' '}
              <code className="font-mono text-xs">OPENROUTER_API_KEY</code>) são segredos do servidor, configurados no
              Supabase. Elas nunca são digitadas, exibidas ou armazenadas neste aplicativo.
            </span>
          </li>
        </ul>
      </section>

      {/* Conta e dados */}
      <section className="card p-5 sm:p-6">
        <div className="mb-1 flex items-center gap-2">
          <ShieldCheck size={20} className="text-teal-600" />
          <h2 className="font-display text-lg font-bold text-navy-900">Conta e dados</h2>
        </div>
        <ul className="space-y-2 text-sm text-navy-700">
          <li>
            <strong>Conta:</strong> {user?.email ?? '—'}
          </li>
          <li>
            <strong>ID:</strong> <span className="font-mono text-xs">{user?.id ?? '—'}</span>
          </li>
          <li>
            Seus dados (avaliações, questões, alunos e turmas) ficam no Supabase e são protegidos por políticas de
            acesso (RLS) por professor: cada professor só acessa os próprios registros.
          </li>
        </ul>
      </section>
    </div>
  );
}
