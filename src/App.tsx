import { useCallback, useState, useRef, useEffect } from 'react';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import { LoginPage } from '@/pages/LoginPage';
import { Sidebar, MobileMenuButton, type NavKey } from '@/components/Sidebar';
import { DashboardPage } from '@/pages/DashboardPage';
import { CreateExamPage } from '@/pages/CreateExamPage';
import { ExamConfigPage } from '@/pages/ExamConfigPage';
import { QuestionBankPage } from '@/pages/QuestionBankPage';
import { DisciplinesPage } from '@/pages/DisciplinesPage';
import { ClassesPage } from '@/pages/ClassesPage';
import { StudentsPage } from '@/pages/StudentsPage';
import { ExamsPage } from '@/pages/ExamsPage';
import { CameraCorrectionPage } from '@/pages/CameraCorrectionPage';
import { AiCorrectionPage } from '@/pages/AiCorrectionPage';
import { AnswerKeysPage } from '@/pages/AnswerKeysPage';
import { ReportsPage } from '@/pages/ReportsPage';
import { PdfCenterPage } from '@/pages/PdfCenterPage';
import { InstitutionHeaderPage } from '@/pages/InstitutionHeaderPage';
import { SettingsPage } from '@/pages/SettingsPage';
import { UsersPage } from '@/pages/UsersPage';
import { Loader2 } from 'lucide-react';
import { ErrorBoundary } from '@/components/ErrorBoundary';

function AppContent() {
  const { user, loading } = useAuth();

  const savedNav = typeof window !== 'undefined'
    ? (sessionStorage.getItem('odonto_nav') as NavKey | null)
    : null;
  const savedEditing = typeof window !== 'undefined'
    ? sessionStorage.getItem('odonto_editing')
    : null;
  const savedConfig = typeof window !== 'undefined'
    ? sessionStorage.getItem('odonto_config')
    : null;

  console.log('[NAV-RESTORE] sessionStorage na inicialização:', {
    savedNav, savedEditing, savedConfig,
    loading, user: user?.id ?? 'null',
  });

  const [activeNav, setActiveNav] = useState<NavKey>(savedNav ?? 'dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [editingExamId, setEditingExamId] = useState<string | null>(
    savedEditing && savedEditing !== 'null' ? savedEditing : null,
  );
  const [configExamId, setConfigExamId] = useState<string | null>(
    savedConfig && savedConfig !== 'null' ? savedConfig : null,
  );
  const [cardExamId, setCardExamId] = useState<string | null>(null);
  const [isFinalExam, setIsFinalExam] = useState(false);

  useEffect(() => {
    sessionStorage.setItem('odonto_nav', activeNav);
  }, [activeNav]);

  useEffect(() => {
    sessionStorage.setItem('odonto_editing', String(editingExamId));
  }, [editingExamId]);

  useEffect(() => {
    sessionStorage.setItem('odonto_config', String(configExamId));
  }, [configExamId]);

  useEffect(() => {
    if (!user && !loading) {
      sessionStorage.removeItem('odonto_nav');
      sessionStorage.removeItem('odonto_editing');
      sessionStorage.removeItem('odonto_config');
      setCardExamId(null);
    }
  }, [user, loading]);

  const prevNavRef = useRef<NavKey | null>(null);
  const prevUserRef = useRef<string | null>(null);
  const renderCountRef = useRef(0);

  renderCountRef.current++;
  if (prevNavRef.current !== activeNav) {
    console.log(
      `[NAV] ${prevNavRef.current ?? 'null'} -> ${activeNav} (render #${renderCountRef.current}, user=${user ? 'sim' : 'não'}, loading=${loading})`,
    );
    prevNavRef.current = activeNav;
  }
  const currentUserId = user?.id ?? null;
  if (prevUserRef.current !== currentUserId) {
    console.log(
      `[NAV] user mudou: ${prevUserRef.current ?? 'null'} -> ${currentUserId ?? 'null'} (render #${renderCountRef.current}, nav=${activeNav})`,
    );
    prevUserRef.current = currentUserId;
  }

  const logNavStack = useCallback((label: string) => {
    const stack = new Error().stack?.split('\n').slice(1, 6).join('\n') ?? '(no stack)';
    console.log(`[NAV] ${label}\n${stack}`);
  }, []);

  const navigate = useCallback((key: NavKey) => {
    logNavStack(`navigate("${key}") chamado`);
    if (key === 'criar-avaliacao') {
      setIsFinalExam(false);
      setEditingExamId(null);
      setConfigExamId(null);
    }
    if (key === 'criar-exame-final') {
      setIsFinalExam(true);
      setEditingExamId(null);
      setConfigExamId(null);
      setActiveNav('criar-avaliacao');
      return;
    }
    setActiveNav(key);
  }, [logNavStack]);

  const handleExamSaved = useCallback((id: string) => {
    logNavStack(`handleExamSaved("${id}")`);
    setConfigExamId(id);
    setEditingExamId(null);
    setActiveNav('criar-avaliacao');
  }, [logNavStack]);

  const handleEditExam = useCallback((id: string) => {
    logNavStack(`handleEditExam("${id}")`);
    setEditingExamId(id);
    setConfigExamId(null);
    setActiveNav('criar-avaliacao');
  }, [logNavStack]);

  const handleConfigureExam = useCallback((id: string) => {
    logNavStack(`handleConfigureExam("${id}")`);
    setConfigExamId(id);
    setEditingExamId(null);
    setActiveNav('criar-avaliacao');
  }, [logNavStack]);

  const handleGenerateOmrCard = useCallback((id: string) => {
    logNavStack(`handleGenerateOmrCard("${id}")`);
    setCardExamId(id);
    setActiveNav('correcao-camera');
  }, [logNavStack]);

  const handleCardExamConsumed = useCallback(() => {
    setCardExamId(null);
  }, []);

  const handleBackToIdentification = useCallback((id: string) => {
    logNavStack(`handleBackToIdentification("${id}")`);
    setEditingExamId(id);
    setConfigExamId(null);
    setActiveNav('criar-avaliacao');
  }, [logNavStack]);

  const handleEditIdentification = useCallback((id: string) => {
    logNavStack(`handleEditIdentification("${id}")`);
    setConfigExamId(id);
    setEditingExamId(null);
    setActiveNav('criar-avaliacao');
  }, [logNavStack]);

  const handleCloseMobileMenu = useCallback(() => setMobileMenuOpen(false), []);

  const authInitialized = useRef(false);
  if (loading && !authInitialized.current) {
    console.log('[NAV] Render: loading=true');
    return (
      <div className="flex min-h-screen items-center justify-center bg-navy-50">
        <Loader2 size={32} className="animate-spin text-teal-600" />
      </div>
    );
  }
  if (!loading) authInitialized.current = true;

  if (!user) {
    console.log('[NAV] Render: user=null -> LoginPage');
    return <LoginPage />;
  }

  const renderActivePage = () => {
    switch (activeNav) {
      case 'dashboard':
        return <DashboardPage onNavigate={navigate} />;
      case 'criar-avaliacao':
        if (configExamId) {
          return (
            <ExamConfigPage
              key={configExamId}
              examId={configExamId}
              onNavigate={navigate}
              onBackToIdentification={handleBackToIdentification}
            />
          );
        }
        return (
          <CreateExamPage
            key={editingExamId ?? (isFinalExam ? 'new-final' : 'new')}
            examId={editingExamId}
            isFinalExam={isFinalExam}
            onNavigate={navigate}
            onExamSaved={handleExamSaved}
            onEditIdentification={handleEditIdentification}
          />
        );
      case 'banco-questoes':
        return <QuestionBankPage />;
      case 'disciplinas':
        return <DisciplinesPage />;
      case 'turmas':
        return <ClassesPage />;
      case 'alunos':
        return <StudentsPage />;
      case 'avaliacoes':
        return (
          <ExamsPage
            onEditExam={handleEditExam}
            onConfigureExam={handleConfigureExam}
            onGenerateOmrCard={handleGenerateOmrCard}
            onNavigate={navigate}
          />
        );
      case 'correcao-camera':
        return <CameraCorrectionPage initialCardExamId={cardExamId} onCardExamConsumed={handleCardExamConsumed} />;
      case 'correcao-ia':
        return <AiCorrectionPage />;
      case 'gabaritos':
        return <AnswerKeysPage />;
      case 'relatorios':
        return <ReportsPage />;
      case 'pdfs':
        return <PdfCenterPage />;
      case 'cabecalho':
        return <InstitutionHeaderPage />;
      case 'configuracoes':
        return <SettingsPage />;
      case 'usuarios':
        return <UsersPage />;
      default:
        return <DashboardPage onNavigate={navigate} />;
    }
  };

  const navLabels: Record<NavKey, string> = {
    dashboard: 'Dashboard',
    'criar-avaliacao': configExamId
      ? 'Configuração da prova'
      : editingExamId
        ? 'Editar avaliação'
        : 'Criar nova avaliação',
    'criar-exame-final': configExamId
      ? 'Configuração da prova'
      : editingExamId
        ? 'Editar avaliação'
        : 'Criar exame final',
    'banco-questoes': 'Banco de questões',
    disciplinas: 'Disciplinas',
    turmas: 'Turmas',
    alunos: 'Alunos',
    avaliacoes: 'Avaliações cadastradas',
    'correcao-camera': 'Correção de Provas',
    'correcao-ia': 'Correção discursiva por IA',
    gabaritos: 'Gabaritos',
    relatorios: 'Relatórios',
    pdfs: 'Central de PDFs',
    cabecalho: 'Cabeçalho institucional',
    configuracoes: 'Configurações',
    usuarios: 'Usuários',
  };

  return (
    <div className="min-h-screen bg-navy-50">
      <Sidebar
        active={activeNav}
        onNavigate={navigate}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={handleCloseMobileMenu}
      />

      <div className="lg:pl-72">
        <header className="sticky top-0 z-20 flex h-16 items-center gap-3 border-b border-navy-100 bg-white/80 px-4 backdrop-blur-md sm:px-6">
          <MobileMenuButton onClick={() => setMobileMenuOpen(true)} />
          <h2 className="font-display text-lg font-semibold text-navy-900">
            {navLabels[activeNav]}
          </h2>
        </header>

        <main className="px-4 py-6 sm:px-6 lg:px-8">
          <ErrorBoundary resetKey={`${activeNav}-${configExamId ?? ''}-${editingExamId ?? ''}`}>
            {renderActivePage()}
          </ErrorBoundary>
        </main>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <ErrorBoundary resetKey="app-root">
        <AppContent />
      </ErrorBoundary>
    </AuthProvider>
  );
}
