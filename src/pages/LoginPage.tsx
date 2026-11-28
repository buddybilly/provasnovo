import { useState, type FormEvent } from 'react';
import { useAuth } from '@/context/AuthContext';
import { Logo } from '@/components/Logo';
import { Mail, Lock, User, Eye, EyeOff, AlertCircle, Loader2 } from 'lucide-react';

export function LoginPage() {
  const { signIn, signUp } = useAuth();
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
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
            <h2 className="font-display text-2xl font-bold text-navy-900">
              {mode === 'login' ? 'Acessar plataforma' : 'Criar conta'}
            </h2>
            <p className="mt-1.5 text-sm text-navy-500">
              {mode === 'login'
                ? 'Entre com suas credenciais para continuar.'
                : 'Preencha os dados para criar sua conta de professor.'}
            </p>

            {error && (
              <div className="mt-5 flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                <AlertCircle size={18} className="mt-0.5 shrink-0" />
                <span>{error}</span>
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
              </div>

              <button type="submit" disabled={submitting} className="btn-primary w-full">
                {submitting && <Loader2 size={18} className="animate-spin" />}
                {mode === 'login' ? 'Entrar' : 'Criar conta'}
              </button>
            </form>

            <div className="mt-6 text-center text-sm text-navy-500">
              {mode === 'login' ? (
                <>
                  Não tem conta?{' '}
                  <button
                    onClick={() => {
                      setMode('signup');
                      setError(null);
                    }}
                    className="font-semibold text-teal-600 hover:text-teal-700"
                  >
                    Criar conta
                  </button>
                </>
              ) : (
                <>
                  Já tem conta?{' '}
                  <button
                    onClick={() => {
                      setMode('login');
                      setError(null);
                    }}
                    className="font-semibold text-teal-600 hover:text-teal-700"
                  >
                    Fazer login
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
