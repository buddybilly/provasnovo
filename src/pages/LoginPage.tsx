import { useEffect, useState, type FormEvent } from 'react';
import { useAuth } from '@/context/AuthContext';
import { Logo } from '@/components/Logo';
import { Mail, Lock, User, Eye, EyeOff, AlertCircle, CheckCircle2, Loader2 } from 'lucide-react';

type Mode = 'login' | 'signup' | 'forgot' | 'reset';

export function LoginPage() {
  const { signIn, signUp, signOut, resetPassword, updatePassword, isPasswordRecovery } = useAuth();
  const [mode, setMode] = useState<Mode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Link de recuperação de senha aberto: o Supabase dispara o evento
  // PASSWORD_RECOVERY e/ou deixa type=recovery no hash da URL.
  useEffect(() => {
    if (isPasswordRecovery || window.location.hash.includes('type=recovery')) {
      setMode('reset');
      setError(null);
      setSuccess(null);
    }
  }, [isPasswordRecovery]);

  function switchMode(next: Mode) {
    setMode(next);
    setError(null);
    setSuccess(null);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    if (mode === 'reset') {
      if (newPassword.length < 6) {
        setError('A senha deve ter no mínimo 6 caracteres.');
        return;
      }
      if (newPassword !== confirmPassword) {
        setError('As senhas não coincidem.');
        return;
      }
      setSubmitting(true);
      const { error } = await updatePassword(newPassword);
      setSubmitting(false);
      if (error) {
        setError(error);
        return;
      }
      setNewPassword('');
      setConfirmPassword('');
      setPassword('');
      setEmail('');
      setSuccess('Senha alterada com sucesso. Faça login com a nova senha.');
      setMode('login');
      return;
    }

    if (mode === 'forgot') {
      setSubmitting(true);
      const { error } = await resetPassword(email);
      setSubmitting(false);
      if (error) {
        setError(error);
        return;
      }
      setPassword('');
      setSuccess(
        `Enviamos um link de redefinição para ${email}. Verifique sua caixa de entrada e a pasta de spam. O link é válido por 60 minutos.`,
      );
      return;
    }

    setSubmitting(true);

    if (mode === 'login') {
      const { error } = await signIn(email, password);
      if (error) setError(error);
    } else {
      if (password.length < 6) {
        setError('A senha deve ter no mínimo 6 caracteres.');
        setSubmitting(false);
        return;
      }
      const { error } = await signUp(email, password, fullName);
      if (error) setError(error);
      else {
        setError(null);
        setMode('login');
        setEmail('');
        setPassword('');
        setFullName('');
      }
    }
    setSubmitting(false);
  }

  const titles: Record<Mode, { title: string; subtitle: string }> = {
    login: {
      title: 'Acessar plataforma',
      subtitle: 'Entre com suas credenciais para continuar.',
    },
    signup: {
      title: 'Criar conta',
      subtitle: 'Preencha os dados para criar sua conta de professor.',
    },
    forgot: {
      title: 'Esqueci a senha',
      subtitle: 'Informe seu e-mail para receber o link de redefinição de senha.',
    },
    reset: {
      title: 'Definir nova senha',
      subtitle: 'Digite sua nova senha para recuperar o acesso.',
    },
  };

  const submitLabel: Record<Mode, string> = {
    login: 'Entrar',
    signup: 'Criar conta',
    forgot: 'Enviar link de redefinição',
    reset: 'Definir nova senha',
  };

  return (
    <div className="min-h-screen flex flex-col lg:flex-row">
      {/* Left panel — branding */}
      <div className="relative hidden lg:flex lg:w-1/2 flex-col justify-between overflow-hidden bg-navy-900 p-12">
        <div className="absolute inset-0 bg-gradient-to-br from-navy-800 via-navy-900 to-navy-950" />
        <div className="absolute -right-24 -top-24 h-96 w-96 rounded-full bg-teal-600/20 blur-3xl" />
        <div className="absolute -bottom-32 -left-16 h-80 w-80 rounded-full bg-teal-500/10 blur-3xl" />

        <div className="relative z-10">
          <Logo size="lg" className="[&_span]:text-white [&_.text-teal-600]:text-teal-400" />
        </div>

        <div className="relative z-10 max-w-md">
          <h1 className="font-display text-3xl font-bold text-white leading-tight">
            Plataforma inteligente para avaliações de Odontologia
          </h1>
          <p className="mt-4 text-navy-200 leading-relaxed">
            Crie, aplique e corrija provas acadêmicas com inteligência artificial.
            Banco de questões, gabaritos, cartões-resposta e relatórios em um só lugar.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            {['Banco de Questões', 'Correção por IA', 'Geração de PDF', 'Cartão-Resposta'].map((tag) => (
              <span
                key={tag}
                className="rounded-full border border-teal-500/30 bg-teal-500/10 px-3 py-1 text-xs font-medium text-teal-300"
              >
                {tag}
              </span>
            ))}
          </div>
        </div>

        <p className="relative z-10 text-sm text-navy-400">
          © 2026 ODONTOPROVAS IA. Todos os direitos reservados.
        </p>
      </div>

      {/* Right panel — form */}
      <div className="flex flex-1 items-center justify-center bg-navy-50 px-6 py-12">
        <div className="w-full max-w-md animate-fade-in">
          <div className="mb-8 lg:hidden flex justify-center">
            <Logo size="lg" />
          </div>

          <div className="card p-8">
            <h2 className="font-display text-2xl font-bold text-navy-900">{titles[mode].title}</h2>
            <p className="mt-1.5 text-sm text-navy-500">{titles[mode].subtitle}</p>

            {error && (
              <div className="mt-5 flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                <AlertCircle size={18} className="mt-0.5 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {success && (
              <div className="mt-5 flex items-start gap-2.5 rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-700">
                <CheckCircle2 size={18} className="mt-0.5 shrink-0" />
                <span>{success}</span>
              </div>
            )}

            <form onSubmit={handleSubmit} className="mt-6 space-y-4">
              {mode === 'signup' && (
                <div>
                  <label className="label-field" htmlFor="fullName">
                    Nome completo
                  </label>
                  <div className="relative">
                    <User size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-navy-300" />
                    <input
                      id="fullName"
                      type="text"
                      required
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      className="input-field pl-10"
                      placeholder="Dr(a). Nome Sobrenome"
                    />
                  </div>
                </div>
              )}

              {(mode === 'login' || mode === 'signup' || mode === 'forgot') && (
                <div>
                  <label className="label-field" htmlFor="email">
                    E-mail
                  </label>
                  <div className="relative">
                    <Mail size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-navy-300" />
                    <input
                      id="email"
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className="input-field pl-10"
                      placeholder="seu@email.com"
                    />
                  </div>
                </div>
              )}

              {(mode === 'login' || mode === 'signup') && (
                <div>
                  <label className="label-field" htmlFor="password">
                    Senha
                  </label>
                  <div className="relative">
                    <Lock size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-navy-300" />
                    <input
                      id="password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="input-field pl-10 pr-10"
                      placeholder="••••••••"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-navy-400 hover:text-navy-700"
                    >
                      {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                    </button>
                  </div>
                  {mode === 'login' && (
                    <div className="mt-2 text-right">
                      <button
                        type="button"
                        onClick={() => switchMode('forgot')}
                        className="text-sm font-semibold text-teal-600 hover:text-teal-700"
                      >
                        Esqueci a senha
                      </button>
                    </div>
                  )}
                </div>
              )}

              {mode === 'reset' && (
                <>
                  <div>
                    <label className="label-field" htmlFor="newPassword">
                      Nova senha
                    </label>
                    <div className="relative">
                      <Lock size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-navy-300" />
                      <input
                        id="newPassword"
                        type={showPassword ? 'text' : 'password'}
                        required
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        className="input-field pl-10 pr-10"
                        placeholder="Mínimo de 6 caracteres"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword(!showPassword)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-navy-400 hover:text-navy-700"
                      >
                        {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                      </button>
                    </div>
                  </div>

                  <div>
                    <label className="label-field" htmlFor="confirmPassword">
                      Confirmar nova senha
                    </label>
                    <div className="relative">
                      <Lock size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-navy-300" />
                      <input
                        id="confirmPassword"
                        type={showPassword ? 'text' : 'password'}
                        required
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        className="input-field pl-10"
                        placeholder="Digite a nova senha novamente"
                      />
                    </div>
                  </div>
                </>
              )}

              <button type="submit" disabled={submitting} className="btn-primary w-full">
                {submitting && <Loader2 size={18} className="animate-spin" />}
                {submitLabel[mode]}
              </button>
            </form>

            <div className="mt-6 text-center text-sm text-navy-500">
              {mode === 'login' && (
                <>
                  Não tem conta?{' '}
                  <button
                    onClick={() => switchMode('signup')}
                    className="font-semibold text-teal-600 hover:text-teal-700"
                  >
                    Criar conta
                  </button>
                </>
              )}
              {mode === 'signup' && (
                <>
                  Já tem conta?{' '}
                  <button
                    onClick={() => switchMode('login')}
                    className="font-semibold text-teal-600 hover:text-teal-700"
                  >
                    Fazer login
                  </button>
                </>
              )}
              {mode === 'forgot' && (
                <>
                  Lembrou a senha?{' '}
                  <button
                    onClick={() => switchMode('login')}
                    className="font-semibold text-teal-600 hover:text-teal-700"
                  >
                    Fazer login
                  </button>
                </>
              )}
              {mode === 'reset' && (
                <button
                  onClick={async () => {
                    // Abandona a recuperação: encerra a sessão de recuperação.
                    await signOut();
                    switchMode('login');
                  }}
                  className="font-semibold text-teal-600 hover:text-teal-700"
                >
                  Voltar para o login
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
