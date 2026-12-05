import { createContext, useContext, useEffect, useMemo, useState, useCallback, useRef, type ReactNode } from 'react';
import type { Session, User } from '@supabase/supabase-js';
import { supabase } from '@/lib/supabase';
import type { Profile } from '@/types/database';

type AuthContextValue = {
  session: Session | null;
  user: User | null;
  profile: Profile | null;
  loading: boolean;
  /** true quando a sessão atual veio de um link de recuperação de senha */
  isPasswordRecovery: boolean;
  signIn: (email: string, password: string) => Promise<{ error: string | null }>;
  signUp: (email: string, password: string, fullName: string) => Promise<{ error: string | null }>;
  signOut: () => Promise<void>;
  /** Envia o e-mail de redefinição de senha para o endereço informado */
  resetPassword: (email: string) => Promise<{ error: string | null }>;
  /** Define a nova senha da sessão de recuperação e encerra essa sessão */
  updatePassword: (newPassword: string) => Promise<{ error: string | null }>;
};

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const [isPasswordRecovery, setIsPasswordRecovery] = useState(false);
  const sessionRef = useRef<Session | null>(null);
  // Espelho em ref da flag de recuperação: os callbacks do Supabase
  // (getSession / onAuthStateChange) não enxergam o state mais recente.
  const recoveryRef = useRef(false);

  const setRecovery = useCallback((value: boolean) => {
    recoveryRef.current = value;
    setIsPasswordRecovery(value);
  }, []);
  const providerMountCount = useRef(0);

  providerMountCount.current++;
  console.log(`[AUTH] AuthProvider montado #${providerMountCount.current}`);

  async function loadProfile(userId: string) {
    const { data, error } = await supabase
      .from('profiles')
      .select('*')
      .eq('id', userId)
      .maybeSingle();

    if (error) {
      console.error('[AUTH] Erro ao carregar perfil:', error.message);
      return;
    }
    setProfile(data as Profile | null);
  }

  useEffect(() => {
    let mounted = true;
    let listenerCount = 0;
    const listenerId = `#${++listenerCount}`;

    console.log(`[AUTH] useEffect montado — chamando getSession()`);

    supabase.auth.getSession().then(({ data }) => {
      if (!mounted) return;
      console.log(`[AUTH] getSession resolveu — session: ${data.session ? 'presente' : 'null'}`);

      // Sessão vinda de um link de recuperação de senha: guarda a sessão
      // no ref (o cliente Supabase precisa dela para updateUser), mas NÃO
      // a expõe como sessão normal — senão o App levaria o usuário direto
      // ao dashboard sem definir a nova senha.
      if (data.session?.user && (recoveryRef.current || window.location.hash.includes('type=recovery'))) {
        console.log('[AUTH] Sessão de recuperação detectada no getSession — aguardando nova senha');
        recoveryRef.current = true;
        setIsPasswordRecovery(true);
        sessionRef.current = data.session;
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
        setLoading(false);
        return;
      }

      sessionRef.current = data.session;
      setSession(data.session);
      if (data.session?.user) {
        loadProfile(data.session.user.id).finally(() => {
          if (mounted) {
            console.log(`[AUTH] setLoading(false) após getSession+loadProfile`);
            setLoading(false);
          }
        });
      } else {
        console.log(`[AUTH] setLoading(false) — sem sessão`);
        setLoading(false);
      }
    }).catch((err) => {
      if (!mounted) return;
      console.error('[AUTH] getSession rejeitada:', err);
      sessionRef.current = null;
      setSession(null);
      setLoading(false);
    });

    const { data: authListener } = supabase.auth.onAuthStateChange((event, newSession) => {
      console.log(
        `[AUTH] onAuthStateChange listener=${listenerId} event="${event}" session=${newSession ? 'presente' : 'null'}`,
      );

      if (event === 'INITIAL_SESSION') {
        return;
      }

      // Link de recuperação de senha aberto: estabelece a sessão de
      // recuperação, mas mantém o usuário na tela de redefinição de senha
      // até que a nova senha seja definida (não vai para o dashboard).
      if (event === 'PASSWORD_RECOVERY') {
        console.log('[AUTH] PASSWORD_RECOVERY — sessão de recuperação, aguardando nova senha');
        recoveryRef.current = true;
        setIsPasswordRecovery(true);
        sessionRef.current = newSession;
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
        setLoading(false);
        return;
      }

      if (event === 'TOKEN_REFRESHED') {
        const sameUser = sessionRef.current?.user?.id === newSession?.user?.id;
        if (sameUser) {
          sessionRef.current = newSession;
          console.log(`[AUTH] TOKEN_REFRESHED — sessionRef atualizado, sem re-render (user=${newSession?.user?.id})`);
        }
        return;
      }

      if (event === 'SIGNED_IN') {
        const sameUser = sessionRef.current?.user?.id === newSession?.user?.id;
        if (sameUser) {
          sessionRef.current = newSession;
          console.log(`[AUTH] SIGNED_IN ignorado — mesmo usuário já ativo (user=${newSession?.user?.id})`);
          return;
        }
      }

      const prevSession = sessionRef.current;
      sessionRef.current = newSession;
      const sessionChanged =
        (prevSession?.user?.id ?? null) !== (newSession?.user?.id ?? null) ||
        (prevSession?.access_token ?? null) !== (newSession?.access_token ?? null);
      console.log(
        `[AUTH] setSession — event=${event} sessionChanged=${sessionChanged} prevUser=${prevSession?.user?.id ?? 'null'} newUser=${newSession?.user?.id ?? 'null'}`,
      );
      if (sessionChanged) {
        setSession(newSession);
      }

      if (event === 'SIGNED_OUT' || !newSession?.user) {
        setProfile(null);
        setLoading(false);
      } else if (event === 'SIGNED_IN' || event === 'USER_UPDATED') {
        (async () => {
          await loadProfile(newSession.user.id);
        })();
      }
    });

    return () => {
      mounted = false;
      console.log(`[AUTH] useEffect cleanup — removendo listener ${listenerId}`);
      authListener.subscription.unsubscribe();
    };
  }, []);

  const signIn = useCallback(async (email: string, password: string) => {
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    return { error: error?.message ?? null };
  }, []);

  const signUp = useCallback(async (email: string, password: string, fullName: string) => {
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: { data: { full_name: fullName } },
    });

    if (error) return { error: error.message };

    if (data.user) {
      const { error: profileError } = await supabase.from('profiles').insert({
        id: data.user.id,
        full_name: fullName,
        role: 'professor',
      });
      if (profileError) {
        console.error('[AUTH] Erro ao criar perfil:', profileError.message);
      }
    }

    return { error: null };
  }, []);

  const signOut = useCallback(async () => {
    await supabase.auth.signOut();
    setProfile(null);
    sessionRef.current = null;
    // Encerrar a sessão também encerra uma eventual recuperação de senha.
    setRecovery(false);
  }, [setRecovery]);

  const resetPassword = useCallback(async (email: string) => {
    // redirectTo = origem atual do app (ex.: http://localhost:5173 ou a
    // origem da prévia do StackBlitz). Essa origem precisa estar na lista
    // de Redirect URLs em Supabase > Authentication > URL Configuration,
    // senão o link do e-mail volta para a Site URL configurada lá.
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: window.location.origin,
    });
    return { error: error?.message ?? null };
  }, []);

  const updatePassword = useCallback(async (newPassword: string) => {
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) return { error: error.message };

    // Senha atualizada: encerra a sessão de recuperação e volta para a
    // tela de login, para o usuário entrar com a nova senha.
    setRecovery(false);
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    await supabase.auth.signOut();
    sessionRef.current = null;
    setSession(null);
    setProfile(null);
    return { error: null };
  }, [setRecovery]);

  const value: AuthContextValue = useMemo(
    () => ({
      session,
      user: session?.user ?? null,
      profile,
      loading,
      isPasswordRecovery,
      signIn,
      signUp,
      signOut,
      resetPassword,
      updatePassword,
    }),
    [session, profile, loading, isPasswordRecovery, signIn, signUp, signOut, resetPassword, updatePassword],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth deve ser usado dentro de AuthProvider');
  return ctx;
}
