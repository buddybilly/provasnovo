import { useState, useCallback, useEffect, useMemo, useRef, type MouseEvent as ReactMouseEvent } from 'react';
import { supabase } from '@/lib/supabase';
import {
  Sparkles,
  Loader2,
  AlertCircle,
  CheckCircle2,
  Save,
  Trash2,
  RefreshCw,
  Pencil,
  X,
  ArrowLeft,
  ListChecks,
  Layers,
  Cpu,
  PenLine,
  Upload,
  FileText,
  FileUp,
  Plus,
  BookOpen,
  FileSearch,
  KeyRound,
  Users,
} from 'lucide-react';
import type { QuestionItem, GeneratedQuestion, Question, Alternative, ReceivedQuestion } from '@/types/database';
import { loadSettings, saveSettings, PROVIDER_LABELS, type AiProvider } from '@/lib/settings';
import {
  renumberExamQuestionsByMethodology,
  sortQuestionsByMethodology,
} from '@/lib/question-order';
import {
  countQuestionTypes,
  formatTypeCounts,
  matchGeneratedQuestions,
} from '@/lib/question-composition';
import {
  extractTextFromFile,
  combineSourceMaterial,
  splitSourceMaterialForBatches,
  kindFromFileName,
  kindLabel,
  MAX_SOURCE_MATERIAL_CHARS,
  ACCEPTED_EXTENSIONS,
  type SourceMaterialFile,
} from '@/lib/source-material';
import {
  extractPdfLines,
  parseExamLines,
  parseGabaritoLines,
  buildImportedQuestions,
} from '@/lib/exam-pdf-import';
import {
  parseAnswerKeyText,
  extractEmbeddedKeySection,
  mergeAnswerKeys,
  applyAnswerKey,
} from '@/lib/received-answer-key';

/**
 * Origem das questões da prova. As origens se combinam: cada uma acrescenta
 * questões ao mesmo conjunto (pendentes + salvas) da avaliação.
 * - ia: a IA gera as questões conforme a configuração.
 * - received: questões prontas enviadas por colegas (texto colado ou arquivo).
 * - material: material de base enviado; a IA gera as questões só dele.
 * - manual: o professor escreve as questões, objetivas ou discursivas.
 */
type QuestionOrigin = 'ia' | 'received' | 'material' | 'manual';

const ORIGIN_OPTIONS: { key: QuestionOrigin; icon: typeof Sparkles; title: string; desc: string }[] = [
  { key: 'received', icon: Users, title: 'Questões de colegas', desc: 'Você já tem questões prontas: cole o texto ou envie o arquivo.' },
  { key: 'manual', icon: PenLine, title: 'Escrever eu mesmo', desc: 'Você escreve as questões, objetivas ou discursivas.' },
  { key: 'material', icon: BookOpen, title: 'Material para a IA ler', desc: 'Envie apostilas e slides: a IA cria questões só desse material.' },
  { key: 'ia', icon: Sparkles, title: 'IA pura', desc: 'A IA cria as questões pelos conteúdos da disciplina.' },
];

type ManualQuestion = {
  key: string;
  index: number;
  type: 'objetiva' | 'discursiva';
  content: string;
  alternatives: { label: string; text: string }[];
  correctLabel: string;
  justification: string;
  expected_answer: string;
  correction_criteria: string;
  difficulty: 'facil' | 'intermediaria' | 'avancada';
  score: string;
};

/** Proposta da IA para completar o gabarito de uma questão sem resposta. */
type KeyProposal = {
  /** 'pending:<index>' para pendentes, 'saved:<questionId>' para salvas. */
  ref: string;
  questionContent: string;
  type: 'objetiva' | 'discursiva';
  correct_label: string;
  justification: string;
  expected_answer: string;
  correction_criteria: string;
  applied: boolean;
};

type Props = {
  examId: string;
  examName: string;
  disciplineName: string;
  disciplineId: string | null;
  contents: string[];
  questionItems: QuestionItem[];
  onBack: () => void;
};

type SavedQuestion = Question & { alternatives?: Alternative[]; order_index?: number };

const difficultyLabels: Record<string, string> = {
  facil: 'Fácil',
  intermediaria: 'Média',
  avancada: 'Difícil',
};

const BATCH_SIZE = 3;

function normalizeQuestion(raw: Record<string, unknown>, expectedItem?: QuestionItem): GeneratedQuestion {
  const type = (raw.type as string) === 'discursiva' ? 'discursiva' : 'objetiva';
  // O índice NUNCA vem da IA: o modelo costuma renumerar as questões
  // (1, 2, 3...), e esses índices colidiam com as questões recebidas e
  // manuais já na prova — a questão da IA "roubava" o lugar da recebida
  // (mesma chave na lista, editar/excluir/regenerar atingiam a errada).
  // O índice é sempre o do item do lote que a questão deve cobrir.
  const index = expectedItem?.index ?? (typeof raw.index === 'number' ? raw.index : 0);
  const difficulty = ['facil', 'intermediaria', 'avancada'].includes(raw.difficulty as string)
    ? (raw.difficulty as 'facil' | 'intermediaria' | 'avancada')
    : expectedItem?.difficulty ?? 'intermediaria';
  const score = String(expectedItem?.score ?? '1');
  const content = typeof raw.content === 'string' && raw.content.trim()
    ? raw.content
    : 'Erro: enunciado não gerado pela IA. Use "Regenerar" para tentar novamente.';

  if (type === 'discursiva') {
    return {
      index,
      type: 'discursiva',
      content,
      expected_answer: typeof raw.expected_answer === 'string' ? raw.expected_answer : '',
      correction_criteria: typeof raw.correction_criteria === 'string' ? raw.correction_criteria : '',
      difficulty,
      score,
      source: 'ia',
    } as GeneratedQuestion;
  }

  const rawAlts = Array.isArray(raw.alternatives) ? raw.alternatives : [];
  const labels = ['A', 'B', 'C', 'D', 'E'];
  const alternatives = labels.map((label) => {
    const found = rawAlts.find(
      (a) => typeof a === 'object' && a !== null && (a as { label?: string }).label === label,
    ) as { label?: string; text?: string; is_correct?: boolean } | undefined;
    return {
      label,
      text: typeof found?.text === 'string' ? found.text : '',
      is_correct: Boolean(found?.is_correct),
    };
  });

  if (!alternatives.some((a) => a.is_correct)) {
    alternatives[0].is_correct = true;
  }

  return {
    index,
    type: 'objetiva',
    content,
    alternatives,
    justification: typeof raw.justification === 'string' ? raw.justification : '',
    difficulty,
    score,
    source: 'ia',
  } as GeneratedQuestion;
}

interface BatchProgress {
  current: number;
  total: number;
  phase: 'generating' | 'waiting' | 'idle';
}

export function QuestionGenerationPanel({
  examId,
  examName,
  disciplineName,
  disciplineId,
  contents,
  questionItems,
  onBack,
}: Props) {
  const [generating, setGenerating] = useState(false);
  const [generated, setGenerated] = useState<GeneratedQuestion[]>([]);
  const [savedQuestions, setSavedQuestions] = useState<SavedQuestion[]>([]);
  const [loadingSaved, setLoadingSaved] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [delivered, setDelivered] = useState(false);
  const [delivering, setDelivering] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editingIdx, setEditingIdx] = useState<number | null>(null);
  const [editContent, setEditContent] = useState('');
  const [editAlternatives, setEditAlternatives] = useState<{ label: string; text: string; is_correct: boolean }[]>([]);
  const [editJustification, setEditJustification] = useState('');
  const [editExpectedAnswer, setEditExpectedAnswer] = useState('');
  const [editCriteria, setEditCriteria] = useState('');
  const [batchProgress, setBatchProgress] = useState<BatchProgress>({ current: 0, total: 0, phase: 'idle' });
  const [generatingTotal, setGeneratingTotal] = useState(0);
  const [partialError, setPartialError] = useState<string | null>(null);
  const [provider, setProvider] = useState<AiProvider>(() => loadSettings().aiProvider);

  // Trocar o provedor aqui também salva a escolha, para não voltar ao padrão ao reabrir.
  const chooseProvider = (next: AiProvider) => {
    setProvider(next);
    saveSettings({ aiProvider: next });
  };
  const [saveProgress, setSaveProgress] = useState<{ current: number; total: number } | null>(null);

  // Origem das questões: as origens se combinam — cada uma acrescenta
  // questões ao mesmo conjunto da prova. Padrão: "Questões de colegas"
  // ligada, porque o fluxo é inserir primeiro o que já existe e depois
  // complementar o que faltar (material enviado ou IA pura).
  const [origins, setOrigins] = useState<Record<QuestionOrigin, boolean>>({
    ia: false,
    received: true,
    material: false,
    manual: false,
  });
  const toggleOrigin = (origin: QuestionOrigin) =>
    setOrigins((prev) => ({ ...prev, [origin]: !prev[origin] }));

  /** Liga a origem manual e rola até o formulário, para completar as faltantes. */
  const handleCompleteManually = () => {
    setOrigins((prev) => ({ ...prev, manual: true }));
    setManualScrollPending(true);
  };
  const [manualQuestions, setManualQuestions] = useState<ManualQuestion[]>([]);
  const [addingManual, setAddingManual] = useState(false);
  // Avisos da seção manual aparecem AO LADO do formulário (o banner geral
  // fica no topo da tela, longe de quem está escrevendo — o professor
  // clicava, nada parecia acontecer e a questão não contava).
  const [manualError, setManualError] = useState<string | null>(null);
  const [manualNotice, setManualNotice] = useState<string | null>(null);

  // Material recebido (questões prontas de colegas): texto colado ou arquivo.
  const [receivedText, setReceivedText] = useState('');
  const [receivedFileName, setReceivedFileName] = useState<string | null>(null);
  const [extractingReceived, setExtractingReceived] = useState(false);
  const [parsingReceived, setParsingReceived] = useState(false);
  const [receivedError, setReceivedError] = useState<string | null>(null);
  const [received, setReceived] = useState<ReceivedQuestion[] | null>(null);
  const [receivedWarnings, setReceivedWarnings] = useState<string[]>([]);

  // Gabarito enviado junto com as questões: colado, em arquivo separado ou
  // embutido no mesmo arquivo das questões.
  const [receivedAnswerKeyText, setReceivedAnswerKeyText] = useState('');
  const [receivedAnswerKeyFileName, setReceivedAnswerKeyFileName] = useState<string | null>(null);
  const [extractingAnswerKey, setExtractingAnswerKey] = useState(false);
  // Discursiva recebida: formulário para inserir uma a uma, direto nas pendentes.
  const [recvDiscContent, setRecvDiscContent] = useState('');
  const [recvDiscExpected, setRecvDiscExpected] = useState('');
  const [recvDiscScore, setRecvDiscScore] = useState('1');
  const [recvDiscDifficulty, setRecvDiscDifficulty] = useState<'facil' | 'intermediaria' | 'avancada'>('intermediaria');
  const [recvDiscError, setRecvDiscError] = useState<string | null>(null);
  // "Completar manualmente": abre a seção manual e rola até ela.
  const manualSectionRef = useRef<HTMLDivElement | null>(null);
  const [manualScrollPending, setManualScrollPending] = useState(false);
  useEffect(() => {
    if (manualScrollPending && origins.manual && manualSectionRef.current) {
      manualSectionRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
      setManualScrollPending(false);
    }
  }, [manualScrollPending, origins.manual]);

  // Gabarito do professor: quais questões salvas já têm resposta registrada.
  const [answerKeyMap, setAnswerKeyMap] = useState<Map<string, { correct_label: string | null; expected_answer: string | null }>>(new Map());
  const [completingKeys, setCompletingKeys] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [keyProposals, setKeyProposals] = useState<KeyProposal[] | null>(null);
  const [applyingKeys, setApplyingKeys] = useState(false);

  // Material de base enviado pelo professor (PDF, PPTX, DOCX, TXT, MD).
  const [materials, setMaterials] = useState<SourceMaterialFile[]>([]);
  const [extracting, setExtracting] = useState(false);
  const [materialError, setMaterialError] = useState<string | null>(null);

  // Quando há material de base, as questões saem SOMENTE dele (regra do professor).
  // O botão abaixo permite desativar e deixar a IA completar com conhecimento geral.
  const [strictMaterial, setStrictMaterial] = useState(true);
  const [previewFileId, setPreviewFileId] = useState<string | null>(null);
  const materialsRef = useRef<SourceMaterialFile[]>([]);
  materialsRef.current = materials;

  const generatedRef = useRef<GeneratedQuestion[]>([]);
  generatedRef.current = generated;

  // Importação de questões de PDF (prova + gabarito).
  const [importExamFile, setImportExamFile] = useState<File | null>(null);
  const [importGabaritoFile, setImportGabaritoFile] = useState<File | null>(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [imported, setImported] = useState<GeneratedQuestion[] | null>(null);
  const [importWarnings, setImportWarnings] = useState<string[]>([]);

  // ---------- Rascunho automático das questões pendentes ----------
  // As questões pendentes vivem no estado do painel; sem isto, sair da tela,
  // voltar para a configuração/identificação ou recarregar a página apagava
  // tudo o que ainda não tinha sido salvo no banco (o professor perdeu uma
  // prova inteira assim). O rascunho fica no localStorage, por avaliação, e
  // é restaurado ao abrir o painel. Ele some sozinho quando as questões são
  // salvas (o rascunho passa a ficar vazio) e é limpo ao entregar a
  // avaliação.
  type PanelDraft = {
    version: 1;
    generated: GeneratedQuestion[];
    received: ReceivedQuestion[] | null;
    receivedText: string;
    receivedAnswerKeyText: string;
    imported: GeneratedQuestion[] | null;
    manualQuestions: ManualQuestion[];
    origins: Record<QuestionOrigin, boolean>;
  };
  const draftKey = `odonto_rascunho_questoes_${examId}`;
  const [restoredDraftCount, setRestoredDraftCount] = useState<number | null>(null);
  // Só grava depois da tentativa de restauração: gravar o estado inicial
  // vazio por cima apagaria o rascunho guardado antes de ele ser lido.
  const draftReadyRef = useRef(false);
  // Ao entregar, o rascunho é limpo e fica limpo enquanto nada mudar; se o
  // professor voltar e fizer trabalho novo, a gravação recomeça sozinha.
  const draftSuppressedSignatureRef = useRef<string | null>(null);

  const currentDraft = useCallback(
    (): PanelDraft => ({
      version: 1,
      generated,
      received,
      receivedText,
      receivedAnswerKeyText,
      imported,
      manualQuestions,
      origins,
    }),
    [generated, received, receivedText, receivedAnswerKeyText, imported, manualQuestions, origins],
  );

  const draftIsEmpty = (d: PanelDraft) =>
    d.generated.length === 0 &&
    !d.received?.length &&
    !d.imported?.length &&
    !d.receivedText.trim() &&
    !d.receivedAnswerKeyText.trim() &&
    !d.manualQuestions.some((m) => m.content.trim() || m.expected_answer.trim());

  // Assinatura do trabalho não salvo (sem as origens: ligar/desligar um
  // botão de origem não é trabalho novo e não deve ressuscitar um rascunho
  // que acabou de ser limpo na entrega).
  const draftSignature = (d: PanelDraft) =>
    JSON.stringify([
      d.generated,
      d.received,
      d.receivedText,
      d.receivedAnswerKeyText,
      d.imported,
      d.manualQuestions,
    ]);

  const persistDraft = useCallback(() => {
    if (!draftReadyRef.current) return;
    const draft = currentDraft();
    try {
      if (draftSuppressedSignatureRef.current !== null) {
        if (draftSignature(draft) === draftSuppressedSignatureRef.current) return;
        draftSuppressedSignatureRef.current = null;
      }
      if (draftIsEmpty(draft)) {
        localStorage.removeItem(draftKey);
      } else {
        localStorage.setItem(draftKey, JSON.stringify(draft));
      }
    } catch { /* armazenamento cheio ou indisponível: ignora */ }
  }, [currentDraft, draftKey]);

  const persistDraftRef = useRef(persistDraft);
  persistDraftRef.current = persistDraft;

  // Grava o rascunho a cada mudança (com um respiro para não gravar a cada
  // tecla digitada nos campos de texto).
  useEffect(() => {
    if (!draftReadyRef.current) return;
    const timer = setTimeout(() => persistDraftRef.current(), 400);
    return () => clearTimeout(timer);
  }, [persistDraft]);

  // Ao sair da tela ou fechar/recarregar a página, grava na hora (sem
  // esperar o respiro) para nenhuma questão pendente se perder.
  useEffect(() => {
    const flush = () => persistDraftRef.current();
    window.addEventListener('beforeunload', flush);
    return () => {
      window.removeEventListener('beforeunload', flush);
      flush();
    };
  }, []);

  // Restaura o rascunho ao abrir o painel, depois que as questões salvas
  // carregam — para não duplicar questão que já está no banco (comparação
  // pelo enunciado, o mesmo critério do "Salvar todas as questões").
  useEffect(() => {
    if (loadingSaved || draftReadyRef.current) return;
    draftReadyRef.current = true;
    let draft: PanelDraft | null = null;
    try {
      const raw = localStorage.getItem(draftKey);
      if (raw) draft = JSON.parse(raw) as PanelDraft;
    } catch { draft = null; }
    if (!draft || draft.version !== 1) return;
    const savedContents = new Set(savedQuestions.map((q) => q.content));
    const restoredGenerated = (draft.generated ?? []).filter((g) => !savedContents.has(g.content));
    if (restoredGenerated.length > 0) setGenerated(restoredGenerated);
    if (draft.received?.length) setReceived(draft.received);
    if (draft.receivedText) setReceivedText(draft.receivedText);
    if (draft.receivedAnswerKeyText) setReceivedAnswerKeyText(draft.receivedAnswerKeyText);
    if (draft.imported?.length) setImported(draft.imported);
    if (draft.manualQuestions?.length) setManualQuestions(draft.manualQuestions);
    if (draft.origins) setOrigins(draft.origins);
    if (restoredGenerated.length > 0) {
      setRestoredDraftCount(restoredGenerated.length);
    } else if (
      draft.received?.length ||
      draft.imported?.length ||
      draft.manualQuestions?.some((m) => m.content.trim())
    ) {
      setRestoredDraftCount(0);
    }
  }, [loadingSaved, draftKey, savedQuestions]);

  // METODOLOGIA: objetivas primeiro, discursivas depois; dentro do tipo,
  // vale o índice configurado (não embaralhar por dificuldade).
  const sortedQuestionItems = useMemo(
    () => sortQuestionsByMethodology(questionItems, (i) => i.type, (i) => i.index),
    [questionItems],
  );

  const objectiveItems = useMemo(
    () => sortedQuestionItems.filter((i) => i.type === 'objetiva'),
    [sortedQuestionItems],
  );
  const discursiveItems = useMemo(
    () => sortedQuestionItems.filter((i) => i.type === 'discursiva'),
    [sortedQuestionItems],
  );
  /** Quantas questões de cada tipo já estão na prova (salvas + pendentes). */
  const coveredCount = useCallback(
    (type: 'objetiva' | 'discursiva') =>
      savedQuestions.filter((q) => q.question_type === type).length +
      generated.filter((g) => g.type === type).length,
    [savedQuestions, generated],
  );

  /**
   * Itens que ainda faltam na prova, por tipo: os itens configurados ainda
   * não cobertos por questões salvas ou pendentes (de qualquer origem).
   * Base do "Complementar com IA": completa a prova sem refazer o que já
   * foi fornecido.
   */
  const remainingItems = useMemo(() => {
    const coveredObj = coveredCount('objetiva');
    const coveredDisc = coveredCount('discursiva');
    return sortedQuestionItems.filter((item) => {
      const itemsOfType = item.type === 'objetiva' ? objectiveItems : discursiveItems;
      const pos = itemsOfType.findIndex((i) => i.index === item.index);
      return pos >= (item.type === 'objetiva' ? coveredObj : coveredDisc);
    });
  }, [sortedQuestionItems, objectiveItems, discursiveItems, coveredCount]);

  /**
   * Itens que a IA ainda precisa gerar: os itens configurados ainda não
   * cobertos por questões salvas ou pendentes (de qualquer origem). Quando a
   * origem manual está ligada, o professor escreve as discursivas — a IA
   * gera só as objetivas restantes. (O "Complementar com IA" usa
   * remainingItems e gera também as discursivas, mesmo com manual ligado.)
   */
  const remainingAiItems = useMemo(
    () => (origins.manual ? remainingItems.filter((i) => i.type === 'objetiva') : remainingItems),
    [remainingItems, origins.manual],
  );

  /** Itens das questões pendentes que vieram da IA (para "Gerar novamente"). */
  const aiPendingItems = useMemo(() => {
    const aiIndices = new Set(generated.filter((g) => g.source === 'ia').map((g) => g.index));
    return sortedQuestionItems.filter((i) => aiIndices.has(i.index));
  }, [generated, sortedQuestionItems]);

  /** Contador da prova: salvas + pendentes vs. configuradas, por tipo. */
  const totalInExam = savedQuestions.length + generated.length;
  /** Manuais já digitadas no formulário, mas ainda NÃO adicionadas à prova
   *  (não entram no contador até tocar em "Adicionar à prova"). */
  const manualTypedCount = manualQuestions.filter((m) => m.content.trim()).length;
  const objInExam = coveredCount('objetiva');
  const discInExam = coveredCount('discursiva');
  const configuredCounts = useMemo(
    () => countQuestionTypes(sortedQuestionItems, (i) => i.type),
    [sortedQuestionItems],
  );
  const actualCounts = useMemo(
    () => ({ objetiva: objInExam, discursiva: discInExam }),
    [objInExam, discInExam],
  );
  const compositionMismatch =
    actualCounts.objetiva !== configuredCounts.objetiva ||
    actualCounts.discursiva !== configuredCounts.discursiva;
  const excessObjective = Math.max(0, actualCounts.objetiva - configuredCounts.objetiva);
  const excessDiscursive = Math.max(0, actualCounts.discursiva - configuredCounts.discursiva);
  const hasExcessByType = excessObjective > 0 || excessDiscursive > 0;

  /**
   * Dá a cada questão nova o índice do primeiro item configurado do tipo
   * dela ainda não coberto; se não houver item livre, usa o próximo número
   * após o maior índice usado. Preenche nota e dificuldade com as do item
   * quando a questão não traz as suas (material recebido sem pontuação).
   * Evita colisão de índices dentro do lote e com as pendentes existentes.
   */
  const assignIndices = useCallback(
    (qs: GeneratedQuestion[]): GeneratedQuestion[] => {
      const covered: Record<'objetiva' | 'discursiva', number> = {
        objetiva: coveredCount('objetiva'),
        discursiva: coveredCount('discursiva'),
      };
      let maxIndex = Math.max(0, ...questionItems.map((i) => i.index), ...generated.map((g) => g.index));
      return qs.map((q) => {
        const itemsOfType = sortedQuestionItems.filter((i) => i.type === q.type);
        const pos = covered[q.type]++;
        const item = itemsOfType[pos];
        const index = item ? item.index : ++maxIndex;
        return {
          ...q,
          index,
          score: q.score && q.score.trim() ? q.score : item?.score ?? q.score,
          difficulty: q.difficulty && q.difficulty.trim() ? q.difficulty : item?.difficulty ?? q.difficulty,
        } as GeneratedQuestion;
      });
    },
    [coveredCount, questionItems, generated, sortedQuestionItems],
  );

  // Pré-preenche uma questão discursiva manual para cada item discursivo configurado.
  useEffect(() => {
    setManualQuestions((prev) => {
      if (prev.length > 0) return prev;
      return discursiveItems.map((item) => ({
        key: `manual-${item.index}`,
        index: item.index,
        type: 'discursiva' as const,
        content: '',
        alternatives: [],
        correctLabel: '',
        justification: '',
        expected_answer: '',
        correction_criteria: '',
        difficulty: item.difficulty,
        score: item.score,
      }));
    });
  }, [discursiveItems]);

  const materialStorageKey = `odonto_material_${examId}`;

  const persistMaterials = useCallback(async (files: SourceMaterialFile[]) => {
    // Fallback local (sempre): sobrevive a recarregamentos do navegador.
    try {
      localStorage.setItem(materialStorageKey, JSON.stringify(files));
    } catch { /* armazenamento cheio ou indisponível: ignora */ }
    // Preferencial: exam_configs.distribution (JSONB, sem migração). O campo não
    // é lido nem escrito por nenhuma outra tela, então é seguro usá-lo aqui.
    try {
      const { data: cfg } = await supabase
        .from('exam_configs')
        .select('id, distribution')
        .eq('exam_id', examId)
        .maybeSingle();
      if (cfg) {
        const prev = ((cfg as { distribution?: Record<string, unknown> | null }).distribution ?? {}) as Record<string, unknown>;
        await supabase
          .from('exam_configs')
          .update({ distribution: { ...prev, source_material_files: files } })
          .eq('id', (cfg as { id: string }).id);
      }
    } catch { /* sem linha de config ou sem acesso: o localStorage já guardou */ }
  }, [examId, materialStorageKey]);

  // Carrega o material de base salvo (banco primeiro, localStorage como fallback).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { data: cfg } = await supabase
          .from('exam_configs')
          .select('distribution')
          .eq('exam_id', examId)
          .maybeSingle();
        const fromDb = (cfg as { distribution?: { source_material_files?: SourceMaterialFile[] } | null } | null)
          ?.distribution?.source_material_files;
        if (!cancelled && Array.isArray(fromDb) && fromDb.length > 0) {
          setMaterials(fromDb);
          // Material já salvo nesta avaliação: a origem "Material a enviar"
          // começa ligada, como antes (o material sempre valia na geração).
          setOrigins((prev) => ({ ...prev, material: true }));
          return;
        }
      } catch { /* ignora e tenta o localStorage */ }
      if (cancelled) return;
      try {
        const raw = localStorage.getItem(materialStorageKey);
        if (raw) {
          const parsed = JSON.parse(raw) as SourceMaterialFile[];
          if (Array.isArray(parsed) && parsed.length > 0) {
            setMaterials(parsed);
            setOrigins((prev) => ({ ...prev, material: true }));
          }
        }
      } catch { /* ignora */ }
    })();
    return () => { cancelled = true; };
  }, [examId, materialStorageKey]);

  async function loadAlternativesForQuestions(questions: Question[]): Promise<SavedQuestion[]> {
    const objQuestions = questions.filter((q) => q.question_type === 'objetiva');
    if (objQuestions.length === 0) {
      return questions.map((q) => ({ ...q }));
    }
    const objIds = objQuestions.map((q) => q.id);
    const { data: allAlts } = await supabase
      .from('alternatives')
      .select('*')
      .in('question_id', objIds)
      .order('label', { ascending: true });
    const altMap = new Map<string, Alternative[]>();
    for (const alt of (allAlts ?? []) as Alternative[]) {
      const arr = altMap.get(alt.question_id) ?? [];
      arr.push(alt);
      altMap.set(alt.question_id, arr);
    }
    return questions.map((q) => ({
      ...q,
      alternatives: altMap.get(q.id) ?? [],
    }));
  }

  const loadSavedQuestions = useCallback(async () => {
    setLoadingSaved(true);

    const { data: links, error: linkError } = await supabase
      .from('exam_questions')
      .select('question_id, score, order_index')
      .eq('exam_id', examId)
      .order('order_index', { ascending: true });

    if (linkError) {
      setError(linkError.message);
      setLoadingSaved(false);
      return;
    }

    const linkRows = (links ?? []) as { question_id: string; score: number; order_index: number }[];
    if (linkRows.length === 0) {
      const { data: legacyData, error: legacyError } = await supabase
        .from('questions')
        .select('*')
        .eq('exam_id', examId)
        .order('created_at', { ascending: true });

      if (legacyError) {
        setError(legacyError.message);
        setLoadingSaved(false);
        return;
      }

      const legacyQuestions = ((legacyData ?? []) as Question[]).map((q, position) => ({
        ...q,
        order_index: position,
      }));
      const withAlts = await loadAlternativesForQuestions(legacyQuestions);
      setSavedQuestions(withAlts);
      setLoadingSaved(false);
      return;
    }

    const questionIds = linkRows.map((l) => l.question_id);
    const { data: qData, error: qError } = await supabase
      .from('questions')
      .select('*')
      .in('id', questionIds)
      .order('created_at', { ascending: true });

    if (qError) {
      setError(qError.message);
      setLoadingSaved(false);
      return;
    }

    const questions = (qData ?? []) as Question[];
    const scoreMap = new Map<string, number>();
    const orderMap = new Map<string, number>();
    for (const l of linkRows) {
      scoreMap.set(l.question_id, Number(l.score));
      orderMap.set(l.question_id, l.order_index);
    }
    const adjusted = questions.map((q) => ({
      ...q,
      score: scoreMap.has(q.id) ? scoreMap.get(q.id)! : q.score,
      order_index: orderMap.get(q.id) ?? 0,
    }));
    adjusted.sort((a, b) => a.order_index - b.order_index);

    const withAlts = await loadAlternativesForQuestions(adjusted);
    setSavedQuestions(withAlts);
    setLoadingSaved(false);
  }, [examId]);

  /** Gabaritos já registrados nesta avaliação, por questão. */
  const loadAnswerKeys = useCallback(async () => {
    const { data } = await supabase
      .from('answer_keys')
      .select('question_id, correct_label, expected_answer')
      .eq('exam_id', examId);
    const map = new Map<string, { correct_label: string | null; expected_answer: string | null }>();
    for (const row of (data ?? []) as { question_id: string; correct_label: string | null; expected_answer: string | null }[]) {
      map.set(row.question_id, { correct_label: row.correct_label, expected_answer: row.expected_answer });
    }
    setAnswerKeyMap(map);
  }, [examId]);

  useEffect(() => {
    loadSavedQuestions();
    loadAnswerKeys();
  }, [loadSavedQuestions, loadAnswerKeys]);

  // Avaliação já entregue continua corrigível nesta tela (excluir questão
  // salva, adicionar outra e salvar). Salvar não muda o status: ela segue
  // entregue, sem precisar "entregar de novo".
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data } = await supabase
        .from('exams')
        .select('status')
        .eq('id', examId)
        .maybeSingle();
      const status = (data as { status?: string } | null)?.status;
      if (!cancelled && (status === 'entregue' || status === 'corrigida')) {
        setDelivered(true);
      }
    })();
    return () => { cancelled = true; };
  }, [examId]);

  // METODOLOGIA na exibição: objetivas primeiro, discursivas depois,
  // preservando a ordem dentro de cada tipo (pendente: índice configurado;
  // salva: order_index gravado). Questão nova entra na posição do seu tipo,
  // sem embaralhar as que já estavam.
  const sortedGenerated = useMemo(
    () => sortQuestionsByMethodology(generated, (g) => g.type, (g) => g.index),
    [generated],
  );

  const sortedSaved = useMemo(
    () =>
      sortQuestionsByMethodology(
        savedQuestions,
        (q) => q.question_type,
        (q) => q.order_index ?? 0,
      ),
    [savedQuestions],
  );

  /**
   * Número final de cada questão na prova (salvas + pendentes juntas):
   * objetivas 1..N e discursivas depois. Dentro do tipo, as já salvas vêm
   * antes das pendentes — é a mesma ordem que o salvamento grava.
   */
  const { savedDisplayNumbers, pendingDisplayNumbers } = useMemo(() => {
    const combined = sortQuestionsByMethodology(
      [
        ...sortedSaved.map((q) => ({ kind: 'saved' as const, key: q.id, type: q.question_type })),
        ...sortedGenerated.map((g) => ({ kind: 'pending' as const, key: String(g.index), type: g.type })),
      ],
      (entry) => entry.type,
    );
    const savedNumbers = new Map<string, number>();
    const pendingNumbers = new Map<number, number>();
    combined.forEach((entry, position) => {
      if (entry.kind === 'saved') savedNumbers.set(entry.key, position + 1);
      else pendingNumbers.set(Number(entry.key), position + 1);
    });
    return { savedDisplayNumbers: savedNumbers, pendingDisplayNumbers: pendingNumbers };
  }, [sortedSaved, sortedGenerated]);

  function createBatches(items: QuestionItem[]): QuestionItem[][] {
    const batches: QuestionItem[][] = [];
    for (let i = 0; i < items.length; i += BATCH_SIZE) {
      batches.push(items.slice(i, i + BATCH_SIZE));
    }
    return batches;
  }

  async function saveQuestionsToDB(questions: GeneratedQuestion[]): Promise<void> {
    // Grava já na ordem da metodologia e, ao final, renumera TODOS os
    // vínculos (só UPDATE de order_index): objetiva nova entra antes das
    // discursivas já salvas, sem apagar nem embaralhar nada dentro do tipo.
    const orderedToSave = sortQuestionsByMethodology(questions, (g) => g.type, (g) => g.index);
    const existingOrder = savedQuestions.length;
    const { data: { user } } = await supabase.auth.getUser();
    const userId = user?.id ?? '';

    for (let qi = 0; qi < orderedToSave.length; qi++) {
      const gq = orderedToSave[qi];
      setSaveProgress({ current: qi, total: orderedToSave.length });
      const scoreNum = parseFloat(gq.score) || 0;

      const { data: existing } = await supabase
        .from('questions')
        .select('id, usage_count')
        .eq('content', gq.content)
        .eq('user_id', userId)
        .maybeSingle();

      let questionId: string;

      if (existing) {
        questionId = (existing as { id: string; usage_count: number }).id;
        const { error: linkErr } = await supabase.from('exam_questions').insert({
          exam_id: examId,
          question_id: questionId,
          score: scoreNum,
          order_index: existingOrder + qi,
        });
        if (linkErr && !linkErr.message.includes('duplicate')) {
          throw new Error(`Questão ${gq.index}, vínculo: ${linkErr.message}`);
        }
        await supabase
          .from('questions')
          .update({ usage_count: (existing as { usage_count: number }).usage_count + 1 })
          .eq('id', questionId);
        continue;
      }

      const { data: questionData, error: questionError } = await supabase
        .from('questions')
        .insert({
          exam_id: null,
          discipline_id: disciplineId,
          content: gq.content,
          question_type: gq.type,
          difficulty: gq.difficulty,
          contents: contents.length > 0 ? contents : null,
          score: scoreNum,
          usage_count: 1,
        })
        .select()
        .maybeSingle();

      if (questionError || !questionData) {
        throw new Error(`Questão ${gq.index}: ${questionError?.message ?? 'Erro ao salvar questão'}`);
      }

      questionId = questionData.id;

      const { error: linkError } = await supabase.from('exam_questions').insert({
        exam_id: examId,
        question_id: questionId,
        score: scoreNum,
        order_index: existingOrder + qi,
      });
      if (linkError) {
        throw new Error(`Questão ${gq.index}, vínculo com avaliação: ${linkError.message}`);
      }

      if (gq.type === 'objetiva') {
        const alts = (gq as { alternatives?: { label: string; text: string; is_correct: boolean }[] }).alternatives ?? [];
        for (const alt of alts) {
          const { error: altError } = await supabase.from('alternatives').insert({
            question_id: questionId,
            label: alt.label,
            text: alt.text,
            is_correct: alt.is_correct,
            justification: alt.is_correct ? (gq as { justification?: string }).justification ?? null : null,
          });
          if (altError) throw new Error(`Questão ${gq.index}, alternativa ${alt.label}: ${altError.message}`);
        }

        const correctAlt = alts.find((a) => a.is_correct);
        if (correctAlt) {
          const { error: keyError } = await supabase.from('answer_keys').insert({
            exam_id: examId,
            question_id: questionId,
            correct_label: correctAlt.label,
          });
          if (keyError) throw new Error(`Questão ${gq.index}, gabarito: ${keyError.message}`);
        }
      } else {
        const { error: keyError } = await supabase.from('answer_keys').insert({
          exam_id: examId,
          question_id: questionId,
          expected_answer: (gq as { expected_answer?: string }).expected_answer ?? '',
          correction_criteria: (gq as { correction_criteria?: string }).correction_criteria ?? '',
        });
        if (keyError) throw new Error(`Questão ${gq.index}, gabarito: ${keyError.message}`);
      }
    }
    await renumberExamQuestionsByMethodology(examId);
    setSaveProgress({ current: orderedToSave.length, total: orderedToSave.length });
  }

  const sourceMaterial = useMemo(
    () => combineSourceMaterial(materials).slice(0, MAX_SOURCE_MATERIAL_CHARS),
    [materials],
  );

  const totalMaterialChars = useMemo(
    () => materials.reduce((sum, f) => sum + f.charCount, 0),
    [materials],
  );

  const handleMaterialFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setExtracting(true);
    setMaterialError(null);
    const next = [...materialsRef.current];
    for (const file of Array.from(files)) {
      if (!kindFromFileName(file.name)) {
        setMaterialError(`Formato não suportado: ${file.name}. Use PDF, PPTX, DOCX, TXT ou MD.`);
        continue;
      }
      try {
        const text = await extractTextFromFile(file);
        if (!text) {
          setMaterialError(`Não foi possível extrair texto de ${file.name}. Verifique se o arquivo tem texto selecionável.`);
          continue;
        }
        next.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          name: file.name,
          kind: kindFromFileName(file.name)!,
          charCount: text.length,
          text,
        });
      } catch (err) {
        setMaterialError(err instanceof Error ? err.message : `Erro ao ler ${file.name}.`);
      }
    }
    setMaterials(next);
    await persistMaterials(next);
    setExtracting(false);
  };

  const handleRemoveMaterial = async (id: string) => {
    const file = materialsRef.current.find((f) => f.id === id);
    const ok = window.confirm(
      `Remover o material${file ? ` "${file.name}"` : ''}? ` +
        'As questões já geradas não mudam, mas ele deixa de ser usado nas próximas gerações.',
    );
    if (!ok) return;
    const next = materialsRef.current.filter((f) => f.id !== id);
    setMaterials(next);
    setPreviewFileId((prev) => (prev === id ? null : prev));
    await persistMaterials(next);
  };

  /** Lê os dois PDFs (prova + gabarito) e monta a lista de revisão. */
  const handleReadImportPdfs = async () => {
    if (!importExamFile || !importGabaritoFile) {
      setImportError('Envie os dois PDFs: o da prova e o do gabarito.');
      return;
    }
    setImporting(true);
    setImportError(null);
    setImported(null);
    setImportWarnings([]);
    try {
      const [examLines, gabaritoLines] = await Promise.all([
        extractPdfLines(await importExamFile.arrayBuffer()),
        extractPdfLines(await importGabaritoFile.arrayBuffer()),
      ]);
      const exam = parseExamLines(examLines);
      const gabarito = parseGabaritoLines(gabaritoLines);
      const startIndex =
        Math.max(0, ...questionItems.map((i) => i.index), ...generatedRef.current.map((g) => g.index)) + 1;
      const result = buildImportedQuestions(exam, gabarito, startIndex);
      if (result.questions.length === 0) {
        setImportError(
          'Não consegui ler nenhuma questão desses PDFs. Verifique se a prova segue o modelo (QUESTÃO NN — NNN pontos) e o gabarito (NN · X ...).',
        );
        setImportWarnings(result.warnings);
        return;
      }
      setImported(result.questions);
      setImportWarnings(result.warnings);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Erro ao ler os PDFs.');
    } finally {
      setImporting(false);
    }
  };

  const updateImported = (index: number, patch: Partial<GeneratedQuestion>) => {
    setImported((prev) => prev?.map((q) => (q.index === index ? { ...q, ...patch } as GeneratedQuestion : q)) ?? null);
  };

  const setImportedCorrect = (index: number, label: string) => {
    setImported((prev) =>
      prev?.map((q) => {
        if (q.index !== index || q.type !== 'objetiva') return q;
        return {
          ...q,
          alternatives: q.alternatives.map((a) => ({ ...a, is_correct: a.label === label })),
        };
      }) ?? null,
    );
  };

  const removeImported = (index: number) => {
    const ok = window.confirm(
      'Remover esta questão da importação? Ela ainda não foi adicionada à prova e será perdida.',
    );
    if (!ok) return;
    setImported((prev) => prev?.filter((q) => q.index !== index) ?? null);
  };

  /**
   * Acrescenta questões (de qualquer origem) ao conjunto pendente, dando a
   * cada uma o índice do primeiro item configurado do tipo dela ainda não
   * coberto. Centralizado aqui para que adicionar recebidas + importadas no
   * mesmo clique não calcule os índices duas vezes do mesmo estado (o que
   * duplicaria os índices).
   */
  const addToExam = (qs: GeneratedQuestion[]): GeneratedQuestion[] => {
    const withIndices = assignIndices(qs);
    setGenerated((prev) => [...prev, ...withIndices]);
    return withIndices;
  };

  /** Acrescenta as questões importadas (já revisadas) às pendentes. */
  const handleAddImported = () => {
    if (!imported || imported.length === 0) return;
    const missingGabarito = imported.filter(
      (q) => q.type === 'objetiva' && !q.alternatives.some((a) => a.is_correct),
    );
    if (missingGabarito.length > 0) {
      setImportError(
        `Falta marcar a resposta correta em ${missingGabarito.length} questão(ões) objetiva(s). Marque a alternativa certa antes de adicionar.`,
      );
      return;
    }
    const withIndices = addToExam(imported);
    setImported(null);
    setImportWarnings([]);
    setImportExamFile(null);
    setImportGabaritoFile(null);
    setSuccess(`${withIndices.length} questão(ões) importada(s) do PDF. Revise abaixo e clique em "Salvar todas as questões".`);
  };

  // ---------- Material recebido (questões prontas de colegas) ----------

  /** Extrai o texto do arquivo enviado e cola no campo de texto, para revisar antes de enviar à IA. */
  const handleReceivedFile = async (file: File | null) => {
    if (!file) return;
    if (!/\.(pdf|docx|txt|md)$/i.test(file.name)) {
      setReceivedError('Formato não suportado. Use PDF, DOCX ou TXT.');
      return;
    }
    setExtractingReceived(true);
    setReceivedError(null);
    try {
      const text = await extractTextFromFile(file);
      if (!text) {
        setReceivedError(`Não foi possível extrair texto de ${file.name}. Verifique se o arquivo tem texto selecionável.`);
        return;
      }
      setReceivedText((prev) => (prev.trim() ? `${prev.trim()}\n\n${text}` : text));
      setReceivedFileName(file.name);
    } catch (err) {
      setReceivedError(err instanceof Error ? err.message : `Erro ao ler ${file.name}.`);
    } finally {
      setExtractingReceived(false);
    }
  };

  /**
   * Extrai o texto do arquivo só com o gabarito e cola no campo "Gabarito
   * enviado". O cruzamento com as questões é feito em "Ler questões com IA",
   * por número/ordem, nos dois formatos (múltipla escolha e discursiva).
   */
  const handleReceivedAnswerKeyFile = async (file: File | null) => {
    if (!file) return;
    if (!/\.(pdf|docx|txt|md)$/i.test(file.name)) {
      setReceivedError('Formato não suportado. Use PDF, DOCX ou TXT.');
      return;
    }
    setExtractingAnswerKey(true);
    setReceivedError(null);
    try {
      const text = await extractTextFromFile(file);
      if (!text) {
        setReceivedError(`Não foi possível extrair texto de ${file.name}. Verifique se o arquivo tem texto selecionável.`);
        return;
      }
      setReceivedAnswerKeyText((prev) => (prev.trim() ? `${prev.trim()}\n\n${text}` : text));
      setReceivedAnswerKeyFileName(file.name);
    } catch (err) {
      setReceivedError(err instanceof Error ? err.message : `Erro ao ler ${file.name}.`);
    } finally {
      setExtractingAnswerKey(false);
    }
  };

  /**
   * Insere uma discursiva recebida (uma a uma) direto no conjunto pendente,
   * com selo de origem "Material recebido". A resposta esperada é opcional:
   * informada, a questão já entra com gabarito (salvo em answer_keys ao
   * salvar a prova); sem ela, entra como "sem gabarito" e pode ser
   * completada com IA depois.
   */
  const handleAddReceivedDiscursive = () => {
    const content = recvDiscContent.trim();
    if (!content) {
      setRecvDiscError('Digite o enunciado da questão discursiva.');
      return;
    }
    setRecvDiscError(null);
    const expected = recvDiscExpected.trim();
    const question: ReceivedQuestion = {
      index: 0,
      type: 'discursiva',
      content,
      expected_answer: expected,
      correction_criteria: '',
      difficulty: recvDiscDifficulty,
      score: recvDiscScore.trim() || '1',
      source: 'material-recebido',
      has_answer_key: expected.length > 0,
      ...(expected.length > 0 ? { answerKeySource: 'enviado' as const } : {}),
    };
    const [withIndex] = addToExam([question]);
    setRecvDiscContent('');
    setRecvDiscExpected('');
    setSuccess(
      'Discursiva recebida adicionada à prova. Revise abaixo e clique em "Salvar todas as questões".' +
        (expected ? '' : ' Ela está sem gabarito — use "Completar gabarito com IA" depois.'),
    );
  };

  /**
   * Normaliza uma questão lida do material recebido: sempre 5 alternativas
   * (A–E) e NUNCA força uma correta — sem resposta detectável, a questão
   * entra como "sem gabarito" e pode ser completada com IA depois.
   */
  const normalizeReceivedQuestion = (raw: Record<string, unknown>): ReceivedQuestion => {
    const type = raw.type === 'discursiva' ? 'discursiva' : 'objetiva';
    const content = typeof raw.content === 'string' ? raw.content : '';
    const difficulty = typeof raw.difficulty === 'string' ? raw.difficulty : '';
    const score = typeof raw.score === 'string' || typeof raw.score === 'number' ? String(raw.score) : '';
    if (type === 'discursiva') {
      const expected = typeof raw.expected_answer === 'string' ? raw.expected_answer : '';
      return {
        index: 0,
        type: 'discursiva',
        content,
        expected_answer: expected,
        correction_criteria: typeof raw.correction_criteria === 'string' ? raw.correction_criteria : '',
        difficulty,
        score,
        source: 'material-recebido',
        has_answer_key: expected.trim().length > 0,
      } as ReceivedQuestion;
    }
    const rawAlts = Array.isArray(raw.alternatives) ? raw.alternatives : [];
    const labels = ['A', 'B', 'C', 'D', 'E'];
    const alternatives = labels.map((label) => {
      const found = rawAlts.find(
        (a) => typeof a === 'object' && a !== null && (a as { label?: string }).label === label,
      ) as { label?: string; text?: string; is_correct?: boolean } | undefined;
      return {
        label,
        text: typeof found?.text === 'string' ? found.text : '',
        is_correct: Boolean(found?.is_correct),
      };
    });
    return {
      index: 0,
      type: 'objetiva',
      content,
      alternatives,
      justification: typeof raw.justification === 'string' ? raw.justification : '',
      difficulty,
      score,
      source: 'material-recebido',
      has_answer_key: alternatives.some((a) => a.is_correct),
    } as ReceivedQuestion;
  };

  /** Envia o texto colado/enviado para a edge function parse-questions. */
  const handleParseReceived = async () => {
    const text = receivedText.trim();
    if (!text) {
      setReceivedError('Cole o texto das questões ou envie um arquivo (PDF, DOCX ou TXT).');
      return;
    }
    setParsingReceived(true);
    setReceivedError(null);
    setReceived(null);
    setReceivedWarnings([]);
    try {
      const { data, error: invokeError } = await supabase.functions.invoke('parse-questions', {
        body: { examId, text: text.slice(0, 20000), provider },
      });
      if (invokeError) {
        let detail = invokeError.message;
        const ctx = (invokeError as { context?: Response }).context;
        if (ctx) {
          try {
            const errBody = await ctx.json();
            detail = errBody?.error ?? detail;
          } catch { /* not json */ }
        }
        throw new Error(detail);
      }
      const rawQuestions = (data?.questions ?? []) as Record<string, unknown>[];
      if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) {
        throw new Error('A IA não encontrou nenhuma questão no texto enviado. Verifique se o texto contém enunciados com alternativas ou questões abertas.');
      }
      // Índices temporários (1, 2, 3...) só para a revisão; os definitivos
      // são dados em "Adicionar à prova".
      const parsed = rawQuestions
        .map(normalizeReceivedQuestion)
        .filter((q) => q.content.trim())
        .map((q, i) => ({ ...q, index: i + 1 }));
      if (parsed.length === 0) {
        throw new Error('A IA não encontrou nenhuma questão no texto enviado.');
      }
      // Gabarito enviado: o campo colado (ou o arquivo do gabarito) tem
      // prioridade; a seção de gabarito embutida no mesmo arquivo das
      // questões completa o que faltar. O cruzamento é determinístico, por
      // número/ordem, e vale para objetiva (letra) e discursiva (resposta
      // escrita). Entradas sem questão correspondente viram aviso.
      const sentKeyText = receivedAnswerKeyText.trim();
      let sentKey = sentKeyText ? parseAnswerKeyText(sentKeyText) : null;
      const embeddedSection = extractEmbeddedKeySection(text);
      if (embeddedSection) {
        const embeddedKey = parseAnswerKeyText(embeddedSection);
        sentKey = sentKey ? mergeAnswerKeys(sentKey, embeddedKey) : embeddedKey;
      }
      let withKey = parsed;
      let keyWarnings: string[] = [];
      if (sentKey && (sentKey.objectives.size > 0 || sentKey.discursives.size > 0)) {
        const applied = applyAnswerKey(parsed, sentKey);
        withKey = applied.questions;
        keyWarnings = applied.warnings;
      } else if (sentKey) {
        keyWarnings = sentKey.warnings;
      }
      setReceived(withKey);
      const warnings = [
        ...(Array.isArray(data?.warnings) ? [...(data.warnings as string[])] : []),
        ...keyWarnings,
      ];
      const withoutKey = withKey.filter((q) => !q.has_answer_key).length;
      if (withoutKey > 0) {
        warnings.push(
          `${withoutKey} ${withoutKey === 1 ? 'questão está' : 'questões estão'} sem gabarito — você poderá completar com IA depois de adicionar.`,
        );
      }
      setReceivedWarnings(warnings);
    } catch (err) {
      setReceivedError(err instanceof Error ? err.message : 'Erro ao ler as questões.');
    } finally {
      setParsingReceived(false);
    }
  };

  const updateReceived = (index: number, patch: Partial<ReceivedQuestion>) => {
    setReceived((prev) => prev?.map((q) => (q.index === index ? { ...q, ...patch } as ReceivedQuestion : q)) ?? null);
  };

  const setReceivedCorrect = (index: number, label: string) => {
    setReceived((prev) =>
      prev?.map((q) => {
        if (q.index !== index || q.type !== 'objetiva') return q;
        const alternatives = q.alternatives.map((a) => ({ ...a, is_correct: a.label === label }));
        return { ...q, alternatives, has_answer_key: true };
      }) ?? null,
    );
  };

  const removeReceived = (index: number) => {
    const ok = window.confirm(
      'Remover esta questão da leitura? Ela ainda não foi adicionada à prova e será perdida.',
    );
    if (!ok) return;
    setReceived((prev) => prev?.filter((q) => q.index !== index) ?? null);
  };

  /** Acrescenta as questões recebidas (já revisadas) ao conjunto pendente. */
  const handleAddReceived = () => {
    if (!received || received.length === 0) return;
    const withIndices = addToExam(received);
    const count = withIndices.length;
    setReceived(null);
    setReceivedWarnings([]);
    setReceivedText('');
    setReceivedFileName(null);
    setReceivedAnswerKeyText('');
    setReceivedAnswerKeyFileName(null);
    setSuccess(`${count} questão(ões) do material recebido adicionada(s) à prova. Revise abaixo e clique em "Salvar todas as questões".`);
  };

  // ---------- Completar gabarito com IA ----------

  /** Questões da prova (pendentes + salvas) sem gabarito. */
  const missingKeyQuestions = useMemo(() => {
    const pending = generated
      .filter(
        (g) =>
          (g.type === 'objetiva' && !g.alternatives.some((a) => a.is_correct)) ||
          (g.type === 'discursiva' && !(g.expected_answer ?? '').trim()),
      )
      .map((g) => ({
        ref: `pending:${g.index}`,
        questionContent: g.content,
        type: g.type,
        alternatives: g.type === 'objetiva'
          ? g.alternatives.map((a) => ({ label: a.label, text: a.text }))
          : undefined,
        score: g.score,
      }));
    const saved = savedQuestions
      .filter((q) => {
        if (q.question_type === 'objetiva') return !(q.alternatives ?? []).some((a) => a.is_correct);
        const key = answerKeyMap.get(q.id);
        return !(key?.expected_answer ?? '').trim();
      })
      .map((q) => ({
        ref: `saved:${q.id}`,
        questionContent: q.content,
        type: q.question_type,
        alternatives: q.question_type === 'objetiva'
          ? (q.alternatives ?? []).map((a) => ({ label: a.label, text: a.text }))
          : undefined,
        score: String(q.score),
      }));
    return [...pending, ...saved];
  }, [generated, savedQuestions, answerKeyMap]);

  /** Pede à edge function complete-answer-key as respostas das questões sem gabarito. */
  const handleCompleteKeys = async () => {
    if (missingKeyQuestions.length === 0) return;
    setCompletingKeys(true);
    setKeyError(null);
    setKeyProposals(null);
    try {
      const { data, error: invokeError } = await supabase.functions.invoke('complete-answer-key', {
        body: { examId, provider, questions: missingKeyQuestions },
      });
      if (invokeError) {
        let detail = invokeError.message;
        const ctx = (invokeError as { context?: Response }).context;
        if (ctx) {
          try {
            const errBody = await ctx.json();
            detail = errBody?.error ?? detail;
          } catch { /* not json */ }
        }
        throw new Error(detail);
      }
      const answers = (data?.answers ?? []) as Record<string, unknown>[];
      if (!Array.isArray(answers) || answers.length === 0) {
        throw new Error('A IA não retornou nenhuma resposta.');
      }
      const proposals: KeyProposal[] = answers.map((a) => {
        const ref = typeof a.ref === 'string' ? a.ref : '';
        const base = missingKeyQuestions.find((m) => m.ref === ref);
        return {
          ref,
          questionContent: base?.questionContent ?? '',
          type: base?.type ?? 'objetiva',
          correct_label: typeof a.correct_label === 'string' ? a.correct_label : '',
          justification: typeof a.justification === 'string' ? a.justification : '',
          expected_answer: typeof a.expected_answer === 'string' ? a.expected_answer : '',
          correction_criteria: typeof a.correction_criteria === 'string' ? a.correction_criteria : '',
          applied: false,
        };
      });
      setKeyProposals(proposals);
    } catch (err) {
      setKeyError(err instanceof Error ? err.message : 'Erro ao completar o gabarito.');
    } finally {
      setCompletingKeys(false);
    }
  };

  const updateProposal = (ref: string, patch: Partial<KeyProposal>) => {
    setKeyProposals((prev) => prev?.map((p) => (p.ref === ref ? { ...p, ...patch } : p)) ?? null);
  };

  /**
   * Aplica uma proposta aceita: na pendente (só o estado — o banco só
   * recebe em "Salvar todas as questões") ou na salva (escreve em
   * alternatives/answer_keys). Antes de escrever, confere de novo se a
   * questão continua sem gabarito — nunca sobrescreve um gabarito existente.
   */
  const applyProposal = async (proposal: KeyProposal): Promise<boolean> => {
    if (proposal.type === 'objetiva' && !proposal.correct_label) return false;
    if (proposal.type === 'discursiva' && !proposal.expected_answer.trim()) return false;
    const [kind, id] = proposal.ref.split(':');
    try {
      if (kind === 'pending') {
        const index = Number(id);
        setGenerated((prev) =>
          prev.map((g) => {
            if (g.index !== index) return g;
            if (g.type === 'objetiva') {
              return {
                ...g,
                alternatives: g.alternatives.map((a) => ({ ...a, is_correct: a.label === proposal.correct_label })),
                justification: proposal.justification,
              };
            }
            return {
              ...g,
              expected_answer: proposal.expected_answer,
              correction_criteria: proposal.correction_criteria,
            };
          }),
        );
        return true;
      }
      const questionId = id;
      const { data: existingKey } = await supabase
        .from('answer_keys')
        .select('id, correct_label, expected_answer')
        .eq('exam_id', examId)
        .eq('question_id', questionId)
        .maybeSingle();
      const existing = existingKey as { id: string; correct_label: string | null; expected_answer: string | null } | null;
      if (proposal.type === 'objetiva') {
        if (existing?.correct_label) return false;
        const { error: clearError } = await supabase
          .from('alternatives')
          .update({ is_correct: false })
          .eq('question_id', questionId);
        if (clearError) throw new Error(clearError.message);
        const { error: markError } = await supabase
          .from('alternatives')
          .update({ is_correct: true, justification: proposal.justification || null })
          .eq('question_id', questionId)
          .eq('label', proposal.correct_label);
        if (markError) throw new Error(markError.message);
        if (existing) {
          const { error: updError } = await supabase
            .from('answer_keys')
            .update({ correct_label: proposal.correct_label })
            .eq('id', existing.id);
          if (updError) throw new Error(updError.message);
        } else {
          const { error: insError } = await supabase.from('answer_keys').insert({
            exam_id: examId,
            question_id: questionId,
            correct_label: proposal.correct_label,
          });
          if (insError) throw new Error(insError.message);
        }
      } else {
        if (existing?.expected_answer?.trim()) return false;
        if (existing) {
          const { error: updError } = await supabase
            .from('answer_keys')
            .update({ expected_answer: proposal.expected_answer, correction_criteria: proposal.correction_criteria })
            .eq('id', existing.id);
          if (updError) throw new Error(updError.message);
        } else {
          const { error: insError } = await supabase.from('answer_keys').insert({
            exam_id: examId,
            question_id: questionId,
            expected_answer: proposal.expected_answer,
            correction_criteria: proposal.correction_criteria,
          });
          if (insError) throw new Error(insError.message);
        }
      }
      await loadSavedQuestions();
      await loadAnswerKeys();
      return true;
    } catch (err) {
      setKeyError(err instanceof Error ? err.message : 'Erro ao aplicar a resposta.');
      return false;
    }
  };

  const applyOneProposal = async (ref: string) => {
    const proposal = keyProposals?.find((p) => p.ref === ref);
    if (!proposal || proposal.applied) return;
    setApplyingKeys(true);
    const ok = await applyProposal(proposal);
    setApplyingKeys(false);
    if (ok) {
      setKeyProposals((prev) => prev?.map((p) => (p.ref === ref ? { ...p, applied: true } : p)) ?? null);
    } else {
      setKeyError('Essa questão já tinha gabarito — nada foi sobrescrito.');
    }
  };

  const applyAllProposals = async () => {
    if (!keyProposals) return;
    setApplyingKeys(true);
    const appliedRefs = new Set<string>();
    let skipped = 0;
    for (const proposal of keyProposals) {
      if (proposal.applied) {
        appliedRefs.add(proposal.ref);
        continue;
      }
      const ok = await applyProposal(proposal);
      if (ok) appliedRefs.add(proposal.ref);
      else skipped++;
    }
    setApplyingKeys(false);
    setKeyProposals((prev) => prev?.map((p) => (appliedRefs.has(p.ref) ? { ...p, applied: true } : p)) ?? null);
    if (skipped > 0) {
      setKeyError(`${skipped} ${skipped === 1 ? 'questão já tinha' : 'questões já tinham'} gabarito — nada foi sobrescrito.`);
    } else {
      setSuccess('Gabarito aplicado a todas as questões revisadas.');
    }
  };

  const updateManual = (key: string, patch: Partial<ManualQuestion>) => {
    setManualQuestions((prev) => prev.map((m) => (m.key === key ? { ...m, ...patch } : m)));
  };

  const updateManualAlternative = (key: string, label: string, text: string) => {
    setManualQuestions((prev) =>
      prev.map((m) =>
        m.key === key
          ? { ...m, alternatives: m.alternatives.map((a) => (a.label === label ? { ...a, text } : a)) }
          : m,
      ),
    );
  };

  const emptyManualAlternatives = () =>
    ['A', 'B', 'C', 'D', 'E'].map((label) => ({ label, text: '' }));

  const addManualQuestion = (type: 'objetiva' | 'discursiva') => {
    const nextIndex = Math.max(0, ...manualQuestions.map((m) => m.index), ...sortedQuestionItems.map((i) => i.index)) + 1;
    const fallback = type === 'discursiva' ? discursiveItems[0] : objectiveItems[0];
    setManualQuestions((prev) => [
      ...prev,
      {
        key: `manual-extra-${Date.now()}`,
        index: nextIndex,
        type,
        content: '',
        alternatives: type === 'objetiva' ? emptyManualAlternatives() : [],
        correctLabel: '',
        justification: '',
        expected_answer: '',
        correction_criteria: '',
        difficulty: 'intermediaria',
        score: fallback?.score ?? '1',
      },
    ]);
  };

  const deleteManualQuestion = (key: string) => {
    const target = manualQuestions.find((m) => m.key === key);
    if (target?.content.trim()) {
      const ok = window.confirm(
        'Excluir esta questão manual? O que você escreveu nela será perdido.',
      );
      if (!ok) return;
    }
    setManualQuestions((prev) => prev.filter((m) => m.key !== key));
  };

  /**
   * Acrescenta as questões manuais preenchidas ao conjunto pendente — elas
   * são salvas junto com as demais em "Salvar todas as questões". Objetiva
   * sem alternativa correta marcada entra como "sem gabarito" e pode ser
   * completada com IA depois.
   */
  /**
   * Valida as manuais digitadas e monta as questões prontas para entrar na
   * prova. Erro diz exatamente qual questão e qual campo falta.
   */
  const buildManualToAdd = (): { toAdd: GeneratedQuestion[]; filled: ManualQuestion[] } | { error: string } => {
    const filled = manualQuestions.filter((m) => m.content.trim());
    if (filled.length === 0) {
      return { error: 'Você ainda não digitou nenhuma questão manual. Escreva o enunciado e toque neste botão para ela entrar na prova.' };
    }
    const badDisc = filled.find((m) => m.type === 'discursiva' && !m.expected_answer.trim());
    if (badDisc) {
      return { error: `Falta a "Resposta esperada" da questão manual ${badDisc.index} (discursiva). Preencha esse campo e toque de novo em "Adicionar à prova" — sem isso ela não entra nem conta.` };
    }
    const badObj = filled.find(
      (m) => m.type === 'objetiva' && m.alternatives.filter((a) => a.text.trim()).length < 2,
    );
    if (badObj) {
      return { error: `A questão manual ${badObj.index} (objetiva) precisa de ao menos 2 alternativas preenchidas. Complete e toque de novo em "Adicionar à prova".` };
    }
    const toAdd: GeneratedQuestion[] = filled.map((m) => {
      if (m.type === 'discursiva') {
        return {
          index: m.index,
          type: 'discursiva',
          content: m.content.trim(),
          expected_answer: m.expected_answer.trim(),
          correction_criteria: m.correction_criteria.trim(),
          difficulty: m.difficulty,
          score: m.score,
          source: 'manual',
        } as GeneratedQuestion;
      }
      const alternatives = ['A', 'B', 'C', 'D', 'E'].map((label) => {
        const found = m.alternatives.find((a) => a.label === label);
        return {
          label,
          text: found?.text.trim() ?? '',
          is_correct: m.correctLabel === label && Boolean(found?.text.trim()),
        };
      });
      return {
        index: m.index,
        type: 'objetiva',
        content: m.content.trim(),
        alternatives,
        justification: m.justification.trim(),
        difficulty: m.difficulty,
        score: m.score,
        source: 'manual',
      } as GeneratedQuestion;
    });
    return { toAdd, filled };
  };

  const clearManualForms = (filled: ManualQuestion[]) => {
    setManualQuestions((prev) =>
      prev.map((m) =>
        filled.some((f) => f.key === m.key)
          ? {
              ...m,
              content: '',
              alternatives: m.type === 'objetiva' ? emptyManualAlternatives() : [],
              correctLabel: '',
              justification: '',
              expected_answer: '',
              correction_criteria: '',
            }
          : m,
      ),
    );
  };

  const handleAddManual = () => {
    const built = buildManualToAdd();
    if ('error' in built) {
      setManualError(built.error);
      setManualNotice(null);
      setError(built.error);
      return;
    }
    setAddingManual(true);
    setError(null);
    setSuccess(null);
    setManualError(null);
    try {
      const withIndices = addToExam(built.toAdd);
      const withoutKey = withIndices.filter(
        (q) => q.type === 'objetiva' && !q.alternatives.some((a) => a.is_correct),
      ).length;
      clearManualForms(built.filled);
      const msg =
        `${withIndices.length} questão(ões) manual(is) adicionada(s) à prova — agora elas contam no contador lá em cima. ` +
        'Para gravar de vez, toque em "Salvar todas as questões".' +
        (withoutKey > 0
          ? ` ${withoutKey} ${withoutKey === 1 ? 'está' : 'estão'} sem gabarito — use "Completar gabarito com IA" depois.`
          : '');
      setManualNotice(msg);
      setSuccess(msg);
    } finally {
      setAddingManual(false);
    }
  };

  /**
   * Gera com IA as questões dos itens informados. Preserva as pendentes de
   * outras origens; só substitui as pendentes da IA que estão sendo
   * regeneradas (mesmo índice). `opts.mode` (do "Complementar com IA")
   * escolhe a fonte: 'pura' = só os conteúdos da disciplina; 'material' =
   * SOMENTE o material de base enviado. Sem modo, vale o comportamento da
   * origem: material só quando "Material a enviar" está ligada.
   */
  const handleGenerate = async (
    items: QuestionItem[],
    e?: ReactMouseEvent,
    opts?: { mode?: 'pura' | 'material' },
  ) => {
    e?.preventDefault();
    e?.stopPropagation();
    if (items.length === 0) {
      setError('Não há questões restantes para gerar com IA. Confira o contador acima.');
      return;
    }
    if (opts?.mode === 'material' && materialsRef.current.length === 0) {
      setError('Para criar questões do material enviado, anexe primeiro um material no bloco "2. Complementar a avaliação" ou ligue "Material para a IA ler".');
      return;
    }
    setGenerating(true);
    setGeneratingTotal(items.length);
    setError(null);
    setPartialError(null);
    setSuccess(null);

    // Pendentes que ficam: tudo, menos as da IA que serão regeneradas.
    const regenIndices = new Set(items.map((i) => i.index));
    const preserved = generatedRef.current.filter(
      (g) => !(g.source === 'ia' && regenIndices.has(g.index)),
    );

    const batches = createBatches(items);
    const totalBatches = batches.length;
    const allGenerated: GeneratedQuestion[] = [];
    const missingGeneratedItems: QuestionItem[] = [];
    let rejectedGeneratedCount = 0;
    const activeMaterials =
      opts?.mode === 'material'
        ? materialsRef.current
        : opts?.mode === 'pura'
          ? []
          : origins.material
            ? materialsRef.current
            : [];
    const useStrict =
      opts?.mode === 'material' ? true : opts?.mode === 'pura' ? false : strictMaterial;
    const materialChunks = splitSourceMaterialForBatches(activeMaterials, totalBatches);

    try {
      for (let batchIdx = 0; batchIdx < totalBatches; batchIdx++) {
        const batch = batches[batchIdx];
        // Pausa entre lotes: o plano gratuito do Groq limita a 8000 tokens/min
        // e cada lote usa ~5000 tokens. Sem a pausa, os lotes seguintes caem
        // no rate limit (429) e a geração fica parcial (3 de 24 em 06/12).
        if (batchIdx > 0) {
          setBatchProgress({ current: batchIdx + 1, total: totalBatches, phase: 'waiting' });
          await new Promise((resolve) => setTimeout(resolve, 20000));
        }
        setBatchProgress({ current: batchIdx + 1, total: totalBatches, phase: 'generating' });

        const existingContents = [
          ...savedQuestions.map((q) => q.content),
          ...preserved.map((q) => q.content),
          ...allGenerated.map((q) => q.content),
        ];

        const batchMaterial =
          materialChunks.length > 0 ? materialChunks[batchIdx % materialChunks.length] : '';

        const { data, error: invokeError } = await supabase.functions.invoke('generate-questions', {
          body: {
            examId,
            examName,
            disciplineName,
            contents,
            questionItems: batch,
            existingQuestions: existingContents,
            provider,
            strictMaterial: useStrict,
            ...(batchMaterial ? { sourceMaterial: batchMaterial } : {}),
          },
        });

        if (invokeError) {
          let detail = invokeError.message;
          const ctx = (invokeError as { context?: Response }).context;
          if (ctx) {
            try {
              const errBody = await ctx.json();
              detail = errBody?.error ?? detail;
            } catch { /* not json */ }
          }
          missingGeneratedItems.push(...batch);
          setPartialError(`Lote ${batchIdx + 1} falhou: ${detail}. Questões anteriores foram mantidas.`);
          continue;
        }

        if (!data?.questions || !Array.isArray(data.questions)) {
          missingGeneratedItems.push(...batch);
          setPartialError(`Lote ${batchIdx + 1}: resposta inválida da IA.`);
          continue;
        }

        // Casa por tipo (e índice quando a IA o devolve certo), nunca só
        // pela posição: questão excedente ou de tipo não pedido é rejeitada
        // e NÃO completa o lugar de uma discursiva/objetiva faltante.
        const matched = matchGeneratedQuestions(
          data.questions as Record<string, unknown>[],
          batch,
        );
        rejectedGeneratedCount += matched.rejectedCount;
        missingGeneratedItems.push(...matched.missingItems);
        const batchQuestions = matched.matches.map(({ raw, item }) =>
          normalizeQuestion(raw, item),
        );
        allGenerated.push(...batchQuestions);
        setGenerated([...preserved, ...allGenerated]);
      }

      setBatchProgress({ current: 0, total: 0, phase: 'idle' });

      if (allGenerated.length === items.length && missingGeneratedItems.length === 0) {
        const generatedCounts = countQuestionTypes(allGenerated, (q) => q.type);
        setSuccess(
          `${allGenerated.length} questões geradas (${formatTypeCounts(generatedCounts)}) em ${totalBatches} lote(s). Revise antes de salvar.`,
        );
      } else if (allGenerated.length > 0) {
        const missingCounts = countQuestionTypes(missingGeneratedItems, (i) => i.type);
        setPartialError(
          `Geração parcial: ${allGenerated.length} de ${items.length} questões aceitas. ` +
            `Ainda faltam ${formatTypeCounts(missingCounts)}. ` +
            (rejectedGeneratedCount > 0
              ? `${rejectedGeneratedCount} questão(ões) excedente(s) ou de tipo errado foi(ram) rejeitada(s), sem completar com o tipo errado. `
              : '') +
            'Toque em "Complementar a avaliação" de novo para gerar só as que faltam.',
        );
      } else {
        const missingCounts = countQuestionTypes(missingGeneratedItems, (i) => i.type);
        setError(
          `A IA não conseguiu gerar as questões pedidas. Ainda faltam ${formatTypeCounts(missingCounts)}. Tente novamente.`,
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao gerar questões';
      setError(msg);
      if (allGenerated.length > 0) {
        setPartialError(`${allGenerated.length} questões foram geradas antes do erro.`);
      }
    } finally {
      setGenerating(false);
      setBatchProgress({ current: 0, total: 0, phase: 'idle' });
    }
  };

  // ---------- Complementar com IA + guarda da revisão pendente ----------

  /** Geração pedida enquanto há questões na revisão ainda não adicionadas. */
  const [pendingGenerate, setPendingGenerate] = useState<{
    items: QuestionItem[];
    mode?: 'pura' | 'material';
  } | null>(null);
  // O aviso da revisão pendente fica no topo da tela; quem clicou em gerar
  // no bloco "Complementar a avaliação" (no fim) precisa ser levado até ele.
  const pendingReviewWarningRef = useRef<HTMLDivElement | null>(null);
  /** Bloco "2. Complementar a avaliação": a barra de próximo passo rola até ele. */
  const complementBlockRef = useRef<HTMLDivElement | null>(null);
  const scrollToComplement = () => {
    complementBlockRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  useEffect(() => {
    if (pendingGenerate && pendingReviewWarningRef.current) {
      pendingReviewWarningRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [pendingGenerate]);
  /** Escolha do modo no "Complementar com IA": IA pura ou só do material. */
  const [showComplementChooser, setShowComplementChooser] = useState(false);
  const [complementMode, setComplementMode] = useState<'pura' | 'material'>('pura');
  const missingObjCount = remainingItems.filter((i) => i.type === 'objetiva').length;
  const missingDiscCount = remainingItems.filter((i) => i.type === 'discursiva').length;

  /** Questões na revisão (material recebido / PDF importado) ainda não adicionadas. */
  const pendingReviewReceived = received?.length ?? 0;
  const pendingReviewImported = imported?.length ?? 0;
  const pendingReviewCount = pendingReviewReceived + pendingReviewImported;

  /**
   * Adiciona de uma só vez tudo o que está na revisão (recebido + PDF),
   * com um único cálculo de índices — adicionar em duas chamadas separadas
   * calcularia os índices duas vezes do mesmo estado e os duplicaria.
   */
  const addAllPendingReview = () => {
    const all = [...(received ?? []), ...(imported ?? [])];
    if (all.length === 0) return;
    const missingGabarito = (imported ?? []).filter(
      (q) => q.type === 'objetiva' && !q.alternatives.some((a) => a.is_correct),
    );
    if (missingGabarito.length > 0) {
      setImportError(
        `Falta marcar a resposta correta em ${missingGabarito.length} questão(ões) objetiva(s) do PDF. Marque a alternativa certa antes de adicionar.`,
      );
      return;
    }
    const withIndices = addToExam(all);
    setReceived(null);
    setReceivedWarnings([]);
    setReceivedText('');
    setReceivedFileName(null);
    setReceivedAnswerKeyText('');
    setReceivedAnswerKeyFileName(null);
    setImported(null);
    setImportWarnings([]);
    setImportExamFile(null);
    setImportGabaritoFile(null);
    // A geração pedida foi descartada: os itens faltantes mudaram com a
    // adição — o professor gera de novo e a IA calcula só o que ainda falta.
    setPendingGenerate(null);
    setSuccess(
      `${withIndices.length} questão(ões) da revisão adicionada(s) à prova. Gere novamente para completar só o que ainda falta.`,
    );
  };

  /**
   * Porta de entrada de TODA geração por IA do painel. Se há questões na
   * revisão ainda não adicionadas, elas são invisíveis para o contador —
   * gerar agora faria a IA criar também esses itens e as recebidas
   * sobrariam. Em vez de gerar, mostra o aviso e deixa o professor
   * adicionar primeiro ou gerar mesmo assim, com ciência.
   */
  const requestGenerate = (
    items: QuestionItem[],
    e?: ReactMouseEvent,
    opts?: { mode?: 'pura' | 'material' },
  ) => {
    if (pendingReviewCount > 0) {
      setPendingGenerate({ items, mode: opts?.mode });
      setShowComplementChooser(false);
      return;
    }
    if (manualTypedCount > 0) {
      // Manual digitada ainda não conta: gerar agora faria a IA criar
      // também esses itens e a manual sobraria/duplicaria.
      const msg =
        `Você digitou ${manualTypedCount} questão(ões) manual(is) que ainda não entraram na prova. ` +
        'Toque em "Adicionar à prova" na seção "Escrever eu mesmo" primeiro — aí a IA completa só o que faltar.';
      setError(msg);
      setManualError(msg);
      setShowComplementChooser(false);
      manualSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    void handleGenerate(items, e, opts);
  };

  /** Descarta o rascunho restaurado (com confirmação: apaga o não salvo). */
  const discardDraft = () => {
    const pending = generated.length;
    const ok = window.confirm(
      `Descartar o rascunho?${pending > 0 ? ` As ${pending} questão(ões) não salvas serão apagadas.` : ''} ` +
        'As questões já salvas nesta avaliação não são afetadas.',
    );
    if (!ok) return;
    setGenerated([]);
    setReceived(null);
    setReceivedWarnings([]);
    setReceivedText('');
    setReceivedAnswerKeyText('');
    setImported(null);
    setImportWarnings([]);
    setManualQuestions((prev) =>
      prev.map((m) => ({
        ...m,
        content: '',
        alternatives: m.type === 'objetiva' ? emptyManualAlternatives() : [],
        correctLabel: '',
        justification: '',
        expected_answer: '',
        correction_criteria: '',
      })),
    );
    setRestoredDraftCount(null);
    try { localStorage.removeItem(draftKey); } catch { /* ignora */ }
  };

  /**
   * Voltar para a configuração. Com o rascunho automático nada se perde,
   * mas o professor precisa saber disso antes de sair sem salvar.
   */
  const handleBack = () => {
    const manualFilled = manualQuestions.filter((m) => m.content.trim()).length;
    const unsaved = generated.length + pendingReviewCount + manualFilled;
    if (unsaved > 0) {
      const ok = window.confirm(
        `Você tem trabalho não salvo nesta avaliação (${generated.length} questão(ões) pendente(s)` +
          `${pendingReviewCount > 0 ? ` e ${pendingReviewCount} na revisão` : ''}). ` +
          'Ele fica guardado como rascunho neste navegador e volta quando você abrir esta avaliação de novo. ' +
          'Para gravar de vez no banco, use "Salvar todas as questões". Sair mesmo assim?',
      );
      if (!ok) return;
    }
    onBack();
  };

  /** "Gerar novamente" substitui as pendentes da IA: confirma antes. */
  const handleRegenerateAll = (e: ReactMouseEvent) => {
    if (aiPendingItems.length > 0) {
      const ok = window.confirm(
        `Gerar novamente substitui as ${aiPendingItems.length} questão(ões) pendente(s) criadas pela IA ` +
          'por questões novas. As questões recebidas, manuais e salvas ficam como estão. Continuar?',
      );
      if (!ok) return;
    }
    requestGenerate(aiPendingItems, e);
  };

  async function handleDeliver() {
    // Proteções: nunca entregar sem o professor saber exatamente o que
    // está faltando. Pendentes não salvas seriam perdidas na entrega
    // (o rascunho é limpo), então isso também é dito com todas as letras.
    const missing = questionItems.length - totalInExam;
    const problems: string[] = [];
    if (compositionMismatch) {
      problems.push(
        `a composição está diferente da configuração. Configurado: ${formatTypeCounts(configuredCounts)}. ` +
          `Na prova: ${formatTypeCounts(actualCounts)}`,
      );
    }
    if (missing > 0) {
      problems.push(
        `a prova está incompleta: ${totalInExam} de ${questionItems.length} questões — faltam ${missing}`,
      );
    }
    if (generated.length > 0) {
      problems.push(
        `${generated.length} questão(ões) ainda NÃO foram salvas e serão PERDIDAS se entregar agora ` +
          '(para guardá-las, toque em Cancelar e depois em "Salvar todas as questões")',
      );
    }
    if (pendingReviewCount > 0) {
      problems.push(
        `${pendingReviewCount} questão(ões) estão na revisão, ainda não entraram na prova e serão perdidas`,
      );
    }
    if (manualTypedCount > 0) {
      problems.push(
        `${manualTypedCount} questão(ões) manual(is) digitada(s) ainda NÃO entraram na prova e serão perdidas ` +
          '(toque em Cancelar e depois em "Adicionar à prova" na seção "Escrever eu mesmo")',
      );
    }
    if (problems.length > 0) {
      const ok = window.confirm(
        `Atenção: ${problems.join('; ')}.\n\nEntregar assim mesmo?`,
      );
      if (!ok) return;
    }
    setDelivering(true);
    const { error: deliverError } = await supabase
      .from('exams')
      .update({ status: 'entregue' })
      .eq('id', examId);
    setDelivering(false);
    if (deliverError) {
      setError(deliverError.message);
      return;
    }
    // Avaliação entregue: o rascunho local some. Se o professor voltar e
    // fizer trabalho novo, o rascunho volta a ser gravado normalmente.
    try { localStorage.removeItem(draftKey); } catch { /* ignora */ }
    draftSuppressedSignatureRef.current = draftSignature(currentDraft());
    setDelivered(true);
    setSuccess('Avaliação entregue. Já pode ser aplicada à turma.');
  }

  const handleSaveAll = async (e?: ReactMouseEvent) => {
    e?.preventDefault();
    // Manuais digitadas e ainda não adicionadas entram junto no salvamento:
    // "Salvar todas as questões" tem que salvar TODAS, inclusive as que o
    // professor acabou de escrever no formulário.
    let manualBuilt: { toAdd: GeneratedQuestion[]; filled: ManualQuestion[] } | null = null;
    if (manualTypedCount > 0) {
      const built = buildManualToAdd();
      if ('error' in built) {
        setError(built.error);
        setManualError(built.error);
        manualSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
      manualBuilt = built;
    }
    setSaving(true);
    setError(null);
    setSuccess(null);

    try {
      const manualWithIndices = manualBuilt ? assignIndices(manualBuilt.toAdd) : [];
      const allPending = [...generated, ...manualWithIndices];
      const existingContents = savedQuestions.map((q) => q.content);
      const toSave = allPending.filter((gq) => !existingContents.includes(gq.content));

      if (toSave.length === 0) {
        setSuccess('Todas as questões já estão salvas.');
        setGenerated([]);
        if (manualBuilt) clearManualForms(manualBuilt.filled);
        setSaving(false);
        return;
      }

      await saveQuestionsToDB(toSave);

      // Salvar de novo não "desentrega" a avaliação.
      const { data: examRow } = await supabase
        .from('exams')
        .select('status')
        .eq('id', examId)
        .maybeSingle();
      const currentStatus = (examRow as { status?: string } | null)?.status;
      if (currentStatus !== 'entregue' && currentStatus !== 'corrigida') {
        await supabase.from('exams').update({ status: 'aplicada' }).eq('id', examId);
      }
      const skipped = allPending.length - toSave.length;
      setSuccess(
        `${toSave.length} questão(ões) salva(s) com sucesso!` +
          (skipped > 0
            ? ` ${skipped} já existia(m) nesta avaliação e não ${skipped === 1 ? 'foi duplicada' : 'foram duplicadas'}.`
            : ''),
      );
      setGenerated([]);
      if (manualBuilt) {
        clearManualForms(manualBuilt.filled);
        setManualNotice(null);
        setManualError(null);
      }
      await loadSavedQuestions();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao salvar questões';
      setError(msg);
      await loadSavedQuestions();
    } finally {
      setSaving(false);
      setSaveProgress(null);
    }
  };

  const handleDeleteSaved = async (questionId: string) => {
    const ok = window.confirm(
      'Excluir esta questão da avaliação? Ela já está salva no banco e será removida da prova.',
    );
    if (!ok) return;
    const { error: unlinkError } = await supabase
      .from('exam_questions')
      .delete()
      .eq('exam_id', examId)
      .eq('question_id', questionId);
    if (unlinkError) {
      setError(unlinkError.message);
      return;
    }
    await supabase.from('answer_keys').delete().eq('exam_id', examId).eq('question_id', questionId);
    // Fecha o buraco na numeração mantendo objetivas → discursivas.
    try {
      await renumberExamQuestionsByMethodology(examId);
    } catch { /* a leitura já ordena pela metodologia mesmo sem regravar */ }
    await loadSavedQuestions();
  };

  const handleRegenerateOne = async (index: number, e?: ReactMouseEvent) => {
    e?.preventDefault();
    const item = questionItems.find((q) => q.index === index);
    if (!item) return;

    setGenerating(true);
    setError(null);

    try {
      const existingContents = [
        ...savedQuestions.map((q) => q.content),
        ...generatedRef.current.filter((g) => g.index !== index).map((g) => g.content),
      ];

      const { data, error: invokeError } = await supabase.functions.invoke('generate-questions', {
        body: {
          examId,
          examName,
          disciplineName,
          contents,
          questionItems: [item],
          existingQuestions: existingContents,
          provider,
          strictMaterial,
          ...(origins.material && sourceMaterial ? { sourceMaterial } : {}),
        },
      });

      if (invokeError) {
        let detail = invokeError.message;
        const ctx = (invokeError as { context?: Response }).context;
        if (ctx) {
          try {
            const errBody = await ctx.json();
            detail = errBody?.error ?? detail;
          } catch { /* not json */ }
        }
        throw new Error(detail);
      }
      if (!data?.questions || data.questions.length === 0) {
        throw new Error('IA não retornou questão');
      }

      const matched = matchGeneratedQuestions(
        data.questions as Record<string, unknown>[],
        [item],
      );
      if (matched.matches.length === 0) {
        throw new Error(
          `A IA devolveu uma questão de tipo diferente do pedido (${item.type}). ` +
            'Ela foi rejeitada e a questão atual foi mantida. Tente regenerar de novo.',
        );
      }
      const newQ = normalizeQuestion(matched.matches[0].raw, matched.matches[0].item);
      setGenerated((prev) => prev.map((g) => (g.index === index ? newQ : g)));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao regenerar questão';
      setError(msg);
    } finally {
      setGenerating(false);
    }
  };

  const startEdit = (gq: GeneratedQuestion) => {
    setEditingIdx(gq.index);
    setEditContent(gq.content);
    if (gq.type === 'objetiva') {
      const alts = (gq as { alternatives?: { label: string; text: string; is_correct: boolean }[] }).alternatives;
      setEditAlternatives(Array.isArray(alts) ? alts.map((a) => ({ label: a.label, text: a.text, is_correct: a.is_correct })) : []);
      setEditJustification((gq as { justification?: string }).justification ?? '');
    } else {
      setEditExpectedAnswer((gq as { expected_answer?: string }).expected_answer ?? '');
      setEditCriteria((gq as { correction_criteria?: string }).correction_criteria ?? '');
    }
  };

  const cancelEdit = () => {
    setEditingIdx(null);
    setEditContent('');
    setEditAlternatives([]);
    setEditJustification('');
    setEditExpectedAnswer('');
    setEditCriteria('');
  };

  const saveEdit = (gq: GeneratedQuestion) => {
    const updated: GeneratedQuestion = {
      ...gq,
      content: editContent,
    } as GeneratedQuestion;

    if (gq.type === 'objetiva') {
      (updated as Record<string, unknown>).alternatives = editAlternatives;
      (updated as Record<string, unknown>).justification = editJustification;
    } else {
      (updated as Record<string, unknown>).expected_answer = editExpectedAnswer;
      (updated as Record<string, unknown>).correction_criteria = editCriteria;
    }

    setGenerated((prev) => prev.map((g) => (g.index === gq.index ? updated : g)));
    cancelEdit();
  };

  const deleteGenerated = (index: number) => {
    const ok = window.confirm(
      'Excluir esta questão pendente? Ela ainda não foi salva no banco e será perdida.',
    );
    if (!ok) return;
    setGenerated((prev) => prev.filter((g) => g.index !== index));
  };

  const hasGenerated = generated.length > 0;
  const hasSaved = savedQuestions.length > 0;
  const totalBatches = Math.ceil(remainingAiItems.length / BATCH_SIZE);
  const progressPercent = batchProgress.total > 0
    ? Math.round(((batchProgress.current - (batchProgress.phase === 'generating' ? 0.5 : 0)) / batchProgress.total) * 100)
    : 0;

  /**
   * Bloco "Complementar a avaliação": fica logo depois da lista de
   * questões que já existem, para o professor encontrar sem rolar até o
   * topo da tela. Duas ações grandes, nomeadas pelo que fazem, gerando só
   * as questões faltantes e respeitando tudo o que já foi fornecido
   * (recebido, manual, salvo). Reaproveita requestGenerate/handleGenerate
   * com mode 'material' (somente do material anexado) e 'pura'.
   */
  const renderComplementBlock = () => {
    if (generating || remainingItems.length === 0) return null;
    const missing = remainingItems.length;
    return (
      <div ref={complementBlockRef} className="card scroll-mt-24 border-2 border-teal-500 bg-teal-50/50 p-5">
        <h3 className="font-display text-xl font-bold text-navy-900">2. Complementar a avaliação</h3>
        <p className="mt-1 text-base text-navy-700">
          Faltam <strong>{missing} questão(ões)</strong> para completar a prova ({missingObjCount} objetiva(s) ·{' '}
          {missingDiscCount} discursiva(s)). Escolha uma das duas opções abaixo — as questões que já
          estão na prova não são refeitas nem substituídas; a IA cria só as que faltam.
        </p>
        {hasExcessByType && (
          <p className="mt-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-base font-semibold text-amber-800">
            Atenção à composição: configurado {formatTypeCounts(configuredCounts)}; na prova{' '}
            {formatTypeCounts(actualCounts)}. Exclua primeiro{' '}
            {excessObjective > 0 ? `${excessObjective} objetiva(s) excedente(s)` : ''}
            {excessObjective > 0 && excessDiscursive > 0 ? ' e ' : ''}
            {excessDiscursive > 0 ? `${excessDiscursive} discursiva(s) excedente(s)` : ''} na lista
            de questões. Depois complemente só o tipo que falta.
          </p>
        )}

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Cpu size={16} className="text-navy-500" />
          <label className="text-sm font-medium text-navy-700">Provedor de IA:</label>
          <div className="inline-flex rounded-lg border border-navy-200 bg-white p-0.5">
            {(['gemini', 'groq', 'openrouter', 'nvidia'] as AiProvider[]).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => chooseProvider(p)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  provider === p
                    ? 'bg-teal-600 text-white shadow-sm'
                    : 'text-navy-600 hover:bg-navy-50'
                }`}
              >
                {PROVIDER_LABELS[p]}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          {/* Complementar a partir do material anexado */}
          <div className="rounded-xl border-2 border-teal-600 bg-white p-4">
            <p className="font-display text-lg font-bold text-navy-900">Complementar com material enviado</p>
            <p className="mt-0.5 text-sm text-navy-600">
              A IA lê o material que você anexar aqui e cria as questões faltantes somente a partir dele.
            </p>
            {materials.length > 0 && (
              <div className="mt-3 space-y-1">
                <p className="text-xs font-medium text-navy-700">
                  Material já anexado (pode usar este, sem anexar de novo):
                </p>
                {materials.map((f) => (
                  <p key={f.id} className="flex items-center gap-1.5 text-xs text-navy-600">
                    <FileText size={13} className="shrink-0 text-teal-600" />
                    <span className="truncate">{f.name}</span>
                  </p>
                ))}
              </div>
            )}
            <label className="btn-secondary mt-3 inline-flex cursor-pointer">
              <Upload size={16} />
              {extracting
                ? 'Extraindo texto...'
                : materials.length > 0
                  ? 'Anexar outro material'
                  : 'Anexar material (PDF, DOCX, PPTX, TXT ou MD)'}
              <input
                type="file"
                accept={ACCEPTED_EXTENSIONS.join(',')}
                multiple
                className="hidden"
                disabled={extracting}
                onChange={(e) => {
                  void handleMaterialFiles(e.target.files);
                  e.target.value = '';
                }}
              />
            </label>
            {extracting && <Loader2 size={18} className="ml-3 inline animate-spin text-teal-600" />}
            {materialError && <p className="mt-2 text-sm text-red-600">{materialError}</p>}
            <button
              type="button"
              onClick={() => requestGenerate(remainingItems, undefined, { mode: 'material' })}
              disabled={saving || extracting || materials.length === 0 || hasExcessByType}
              className="btn-primary mt-3 w-full justify-center px-5 py-3.5 text-base"
            >
              <BookOpen size={20} />
              Criar as {missing} questões faltantes do material enviado
            </button>
            {materials.length === 0 && (
              <p className="mt-2 text-xs text-amber-700">
                Anexe um material acima para gerar a partir dele.
              </p>
            )}
          </div>

          {/* Complementar com IA pura */}
          <div className="rounded-xl border-2 border-navy-200 bg-white p-4">
            <p className="font-display text-lg font-bold text-navy-900">Complementar com IA pura</p>
            <p className="mt-0.5 text-sm text-navy-600">
              A IA cria as questões faltantes pelos conteúdos da disciplina, sem precisar de material.
            </p>
            <button
              type="button"
              onClick={() => requestGenerate(remainingItems, undefined, { mode: 'pura' })}
              disabled={saving || hasExcessByType}
              className="btn-primary mt-3 w-full justify-center px-5 py-3.5 text-base"
            >
              <Sparkles size={20} />
              Criar as {missing} questões faltantes com IA pura
            </button>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className="text-sm text-navy-500">Prefere escrever você mesmo?</span>
          <button
            type="button"
            onClick={handleCompleteManually}
            disabled={saving}
            className="btn-secondary"
          >
            <PenLine size={16} />
            Completar manualmente
          </button>
        </div>
      </div>
    );
  };

  /**
   * Barra fixa de "próximo passo": fica grudada no rodapé da tela de
   * questões e diz, em uma frase, o que fazer agora — com o botão da
   * ação principal na própria barra. É o antídoto para "não encontrei
   * o botão": a próxima ação está sempre na frente do professor.
   */
  const renderNextStepBar = () => {
    let message: string;
    let action: { label: string; onClick: () => void; disabled?: boolean } | null = null;

    const compositionText =
      `Objetivas: ${objInExam} de ${configuredCounts.objetiva} · ` +
      `Discursivas: ${discInExam} de ${configuredCounts.discursiva}.`;
    if (generating) {
      message = 'A IA está criando as questões. Aguarde terminar — não feche esta tela.';
    } else if (saving) {
      message = 'Salvando as questões no banco de dados...';
    } else if (pendingReviewCount > 0) {
      message =
        `Você tem ${pendingReviewCount} questão(ões) na revisão que ainda não entraram na prova. ` +
        'Toque em "Adicionar à prova" para elas contarem.';
      action = { label: 'Adicionar à prova', onClick: addAllPendingReview };
    } else if (manualTypedCount > 0) {
      message =
        `Você digitou ${manualTypedCount} questão(ões) manual(is) que ainda não entraram na prova — ` +
        'por isso o contador não subiu. Toque no botão ao lado para elas contarem.';
      action = {
        label: `Adicionar ${manualTypedCount} manual(is) à prova`,
        onClick: handleAddManual,
      };
    } else if (totalInExam === 0) {
      message =
        'Comece pelo número 1: insira as questões que você já tem (de colegas ou escritas por você). ' +
        'Ou toque em "Complementar a avaliação" para a IA criar as questões.';
      action = { label: 'Complementar a avaliação', onClick: scrollToComplement };
    } else if (hasExcessByType) {
      message =
        `${compositionText} Há excesso de ` +
        `${excessObjective > 0 ? `${excessObjective} objetiva(s)` : ''}` +
        `${excessObjective > 0 && excessDiscursive > 0 ? ' e ' : ''}` +
        `${excessDiscursive > 0 ? `${excessDiscursive} discursiva(s)` : ''}. ` +
        'Exclua o excesso na lista de questões; depois complemente somente o tipo que falta.';
      if (remainingItems.length > 0) {
        action = { label: 'Ver complementar', onClick: scrollToComplement };
      }
    } else if (remainingItems.length > 0) {
      message =
        `${compositionText} Faltam ${missingObjCount} objetiva(s) e ${missingDiscCount} discursiva(s). ` +
        'Insira mais questões no número 1 ou toque em "Complementar a avaliação": ' +
        'com material enviado ou com IA pura.';
      action = { label: 'Complementar a avaliação', onClick: scrollToComplement };
    } else if (generated.length > 0) {
      message =
        `Prova completa na composição certa (${compositionText}) ` +
        'Toque em "Salvar todas as questões".' +
        (delivered ? ' Ela continua entregue depois de salvar.' : '');
      action = {
        label: `Salvar todas as questões (${generated.length} pendente${generated.length === 1 ? '' : 's'})`,
        onClick: () => void handleSaveAll(),
      };
    } else if (delivered) {
      message = `Avaliação entregue e composição certa (${compositionText}) Já pode ser aplicada à turma.`;
    } else {
      message = `Tudo salvo e composição certa (${compositionText}) Toque em "Entregar avaliação" quando estiver pronta.`;
      action = {
        label: 'Entregar avaliação',
        onClick: () => void handleDeliver(),
        disabled: delivering,
      };
    }

    return (
      <div className="sticky bottom-4 z-30 rounded-2xl border-2 border-teal-600 bg-white p-4 shadow-xl">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <p className="flex-1 text-base font-medium text-navy-900">
            <span className="font-bold text-teal-700">Próximo passo: </span>
            {message}
          </p>
          {action && (
            <button
              type="button"
              onClick={action.onClick}
              disabled={action.disabled}
              className="btn-primary shrink-0 justify-center px-6 py-3.5 text-base"
            >
              {action.label}
            </button>
          )}
          {(generating || saving) && <Loader2 size={22} className="shrink-0 animate-spin text-teal-600" />}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br from-teal-500 to-teal-700 text-white shadow-sm">
            <Sparkles size={24} />
          </div>
          <div>
            <h2 className="font-display text-xl font-bold text-navy-900 sm:text-2xl">
              Questões da avaliação
            </h2>
            <p className="text-sm text-navy-500">
              {examName} — {questionItems.length} questão(ões) configurada(s). Siga os números 1, 2 e 3 abaixo.
            </p>
          </div>
        </div>

        <button type="button" onClick={handleBack} className="btn-secondary">
          <ArrowLeft size={18} />
          Voltar para configuração
        </button>
      </div>

      {error && (
        <div className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <AlertCircle size={18} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {partialError && (
        <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-700">
          <AlertCircle size={18} className="mt-0.5 shrink-0" />
          <span>{partialError}</span>
        </div>
      )}
      {success && (
        <div className="flex items-start gap-2.5 rounded-lg border border-teal-200 bg-teal-50 px-4 py-3 text-sm text-teal-700">
          <CheckCircle2 size={18} className="mt-0.5 shrink-0" />
          <span>{success}</span>
        </div>
      )}
      {restoredDraftCount !== null && (
        <div className="flex items-start gap-2.5 rounded-lg border border-teal-200 bg-teal-50 px-4 py-3 text-sm text-teal-700">
          <CheckCircle2 size={18} className="mt-0.5 shrink-0" />
          <span className="flex-1">
            {restoredDraftCount > 0
              ? `Rascunho restaurado com ${restoredDraftCount} questão(ões) não salvas. Elas voltaram para a lista abaixo — clique em "Salvar todas as questões" quando estiver pronto.`
              : 'Rascunho restaurado: você tinha trabalho não salvo nesta avaliação (questões na revisão ou manuais).'}
          </span>
          <button
            type="button"
            onClick={discardDraft}
            className="shrink-0 rounded-lg px-2 py-1 text-xs font-medium text-teal-800 underline hover:bg-teal-100"
          >
            Descartar rascunho
          </button>
          <button
            type="button"
            onClick={() => setRestoredDraftCount(null)}
            className="shrink-0 rounded-lg p-1 text-teal-600 hover:bg-teal-100"
            title="Fechar aviso"
          >
            <X size={16} />
          </button>
        </div>
      )}

      {/* Contador da prova: soma as questões de todas as origens */}
      <div className="card border-2 border-navy-900 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-2xl font-bold text-navy-900">
              Questões na prova: {totalInExam} de {questionItems.length}
              {totalInExam < questionItems.length
                ? ` — faltam ${questionItems.length - totalInExam}`
                : compositionMismatch
                  ? ' — total completo, mas a composição está diferente!'
                  : ' — prova completa!'}
            </h3>
            <p className="mt-1 text-base font-semibold text-navy-800">
              Objetivas: {objInExam} de {configuredCounts.objetiva} · Discursivas: {discInExam} de{' '}
              {configuredCounts.discursiva}
            </p>
            <p className="mt-1 text-base text-navy-600">
              {savedQuestions.length} salva(s) + {generated.length} pendente(s) para salvar.
            </p>
            {compositionMismatch && (
              <p className="mt-1 text-base font-semibold text-amber-700">
                Composição diferente da configuração: configurado {formatTypeCounts(configuredCounts)};
                na prova {formatTypeCounts(actualCounts)}.
                {hasExcessByType
                  ? ' Exclua o excesso na lista de questões e complemente só o tipo que falta.'
                  : ''}
              </p>
            )}
            {manualTypedCount > 0 && (
              <p className="mt-1 text-base font-semibold text-amber-700">
                + {manualTypedCount} questão(ões) manual(is) digitada(s) ainda NÃO adicionada(s) — toque em
                "Adicionar à prova" (seção "Escrever eu mesmo" ou barra "Próximo passo" abaixo) para contarem aqui.
              </p>
            )}
          </div>
          {totalInExam > questionItems.length && (
            <span className="badge bg-amber-100 text-amber-700">Acima do configurado</span>
          )}
        </div>
        <div className="mt-3 h-3.5 overflow-hidden rounded-full bg-navy-100">
          <div
            className="h-full rounded-full bg-gradient-to-r from-teal-500 to-teal-600 transition-all duration-500"
            style={{ width: `${questionItems.length > 0 ? Math.min(100, Math.round((totalInExam / questionItems.length) * 100)) : 0}%` }}
          />
        </div>
        {remainingItems.length > 0 && (
          <div className="mt-4 border-t border-navy-100 pt-4">
            <p className="text-sm text-navy-600">
              Faltam {missingObjCount} objetiva(s) e {missingDiscCount} discursiva(s) para a
              composição configurada. Complete somente o que falta:
              {hasExcessByType
                ? ' antes, exclua o excesso do outro tipo na lista de questões.'
                : ''}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => {
                  setComplementMode(materials.length > 0 ? 'material' : 'pura');
                  setShowComplementChooser((v) => !v);
                }}
                disabled={generating}
                className="btn-primary"
              >
                <Sparkles size={18} />
                Complementar com IA
              </button>
              <button
                type="button"
                onClick={handleCompleteManually}
                disabled={generating}
                className="btn-secondary"
              >
                <PenLine size={18} />
                Completar manualmente
              </button>
            </div>
            {showComplementChooser && (
              <div className="mt-4 rounded-xl border border-teal-200 bg-teal-50/50 p-4">
                <p className="text-sm font-medium text-navy-900">
                  Como a IA deve completar as {remainingItems.length} questão(ões) faltante(s)?
                </p>
                <p className="mt-1 text-sm text-navy-500">
                  {missingObjCount} objetiva(s) · {missingDiscCount} discursiva(s) — só o que falta; o que já
                  foi fornecido (recebido, manual, salvo) não é refeito nem substituído.
                  {origins.manual && missingDiscCount > 0
                    ? ' Inclui as discursivas: a IA vai criá-las mesmo com "Escrever eu mesmo" ligado.'
                    : ''}
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <Cpu size={16} className="text-navy-500" />
                  <label className="text-sm font-medium text-navy-700">Provedor de IA:</label>
                  <div className="inline-flex rounded-lg border border-navy-200 bg-white p-0.5">
                    {(['gemini', 'groq', 'openrouter', 'nvidia'] as AiProvider[]).map((p) => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => chooseProvider(p)}
                        className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                          provider === p
                            ? 'bg-teal-600 text-white shadow-sm'
                            : 'text-navy-600 hover:bg-navy-50'
                        }`}
                      >
                        {PROVIDER_LABELS[p]}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => setComplementMode('pura')}
                    className={`rounded-xl border-2 p-4 text-left transition-colors ${
                      complementMode === 'pura'
                        ? 'border-teal-600 bg-teal-50/50'
                        : 'border-navy-200 bg-white hover:border-navy-300'
                    }`}
                  >
                    <p className="font-medium text-navy-900">Complementar com IA pura</p>
                    <p className="mt-0.5 text-xs text-navy-500">
                      A IA cria as questões faltantes pelos conteúdos da disciplina.
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => setComplementMode('material')}
                    disabled={materials.length === 0}
                    className={`rounded-xl border-2 p-4 text-left transition-colors ${
                      complementMode === 'material'
                        ? 'border-teal-600 bg-teal-50/50'
                        : 'border-navy-200 bg-white hover:border-navy-300'
                    } ${materials.length === 0 ? 'cursor-not-allowed opacity-60' : ''}`}
                  >
                    <p className="font-medium text-navy-900">Complementar com material enviado</p>
                    <p className="mt-0.5 text-xs text-navy-500">
                      A IA lê o material enviado e cria as questões faltantes somente a partir dele.
                    </p>
                    {materials.length === 0 && (
                      <p className="mt-1 text-xs text-amber-700">
                        Anexe um material no bloco "2. Complementar a avaliação", logo depois das questões,
                        ou ligue "Material para a IA ler" abaixo.
                      </p>
                    )}
                  </button>
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setShowComplementChooser(false);
                      requestGenerate(remainingItems, undefined, { mode: complementMode });
                    }}
                    disabled={generating || hasExcessByType || (complementMode === 'material' && materials.length === 0)}
                    className="btn-primary"
                  >
                    <Sparkles size={18} />
                    Gerar {remainingItems.length} questão(ões) faltante(s)
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowComplementChooser(false)}
                    className="btn-secondary"
                  >
                    Cancelar
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Aviso: há questões na revisão ainda não adicionadas — gerar agora faria a IA criar também esses itens */}
      {pendingGenerate && pendingReviewCount > 0 && (
        <div ref={pendingReviewWarningRef} className="card border-amber-300 bg-amber-50 p-5">
          <div className="flex items-start gap-3">
            <AlertCircle size={20} className="mt-0.5 shrink-0 text-amber-600" />
            <div className="min-w-0 flex-1">
              <h3 className="font-display text-base font-semibold text-navy-900">
                Você tem {pendingReviewCount} questão(ões) na revisão ainda não adicionada(s) à prova
              </h3>
              <p className="mt-1 text-sm text-navy-600">
                {pendingReviewReceived > 0 && `${pendingReviewReceived} do material recebido`}
                {pendingReviewReceived > 0 && pendingReviewImported > 0 && ' · '}
                {pendingReviewImported > 0 && `${pendingReviewImported} do PDF importado`}
                {' '}— elas ainda não contam no contador. Se gerar agora, a IA vai criar questões também
                para esses itens e as recebidas ficarão sobrando na prova.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" onClick={addAllPendingReview} className="btn-primary">
                  <Plus size={18} />
                  Adicionar à prova
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const req = pendingGenerate;
                    setPendingGenerate(null);
                    void handleGenerate(req.items, undefined, req.mode ? { mode: req.mode } : undefined);
                  }}
                  className="btn-secondary"
                >
                  Gerar mesmo assim
                </button>
                <button type="button" onClick={() => setPendingGenerate(null)} className="btn-secondary">
                  Cancelar
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 1. Insira as questões que você já tem (origens combináveis) */}
      <div className="card p-5">
        <h3 className="font-display text-xl font-bold text-navy-900">1. Insira as questões que você já tem</h3>
        <p className="mt-1 text-base text-navy-600">
          Comece por aqui: questões de colegas ou escritas por você. Toque para ligar ou desligar
          cada opção — pode ligar várias ao mesmo tempo, todas entram na mesma prova.
          O que faltar, você completa depois no bloco <strong>"2. Complementar a avaliação"</strong>,
          logo depois das questões: com material enviado ou com IA pura.
        </p>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          {ORIGIN_OPTIONS.map(({ key, icon: Icon, title, desc }) => (
            <button
              key={key}
              type="button"
              onClick={() => toggleOrigin(key)}
              disabled={generating}
              className={`rounded-xl border-2 p-4 text-left transition-colors ${
                origins[key]
                  ? 'border-teal-600 bg-teal-50/50'
                  : 'border-navy-200 bg-white hover:border-navy-300'
              }`}
            >
              <div className="flex items-center gap-2">
                <Icon size={18} className="text-teal-600" />
                <span className="font-display font-semibold text-navy-900">{title}</span>
                {origins[key] && <CheckCircle2 size={16} className="ml-auto text-teal-600" />}
              </div>
              <p className="mt-2 text-sm text-navy-600">{desc}</p>
            </button>
          ))}
        </div>
        {!origins.ia && !origins.received && !origins.material && !origins.manual && (
          <p className="mt-3 text-base font-medium text-amber-700">
            Nenhuma opção ligada. Ligue ao menos uma opção acima para inserir questões —
            ou use o bloco "2. Complementar a avaliação", logo depois das questões.
          </p>
        )}
      </div>

      {/* Material a enviar: a IA gera as questões só desse material */}
      {origins.material && (
      <div className="card p-5">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-teal-500 to-teal-700 text-white shadow-sm">
            <BookOpen size={20} />
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="font-display text-lg font-bold text-navy-900">Material para a IA ler</h3>
            <p className="mt-1 text-sm text-navy-500">
              Envie apostilas, slides ou textos com o conteúdo específico da prova (PDF, PPTX, DOCX, TXT ou MD).
              A IA usará apenas esse material como fonte das questões. O texto é extraído no
              seu navegador e o material fica salvo nesta avaliação.
            </p>
          </div>
        </div>

        <div className="mt-4">
          <label className="btn-secondary inline-flex cursor-pointer">
            <Upload size={16} />
            {extracting ? 'Extraindo texto...' : 'Enviar arquivos'}
            <input
              type="file"
              accept={ACCEPTED_EXTENSIONS.join(',')}
              multiple
              className="hidden"
              disabled={extracting}
              onChange={(e) => {
                void handleMaterialFiles(e.target.files);
                e.target.value = '';
              }}
            />
          </label>
          {extracting && <Loader2 size={18} className="ml-3 inline animate-spin text-teal-600" />}
          {materialError && (
            <p className="mt-2 text-sm text-red-600">{materialError}</p>
          )}
        </div>

        {materials.length === 0 ? (
          <p className="mt-3 text-sm text-navy-400">
            Nenhum material enviado. Anexe um arquivo acima e o botão para gerar as questões
            faltantes a partir dele aparece aqui. Sem material, a IA gera as questões a partir
            do conhecimento geral da disciplina.
          </p>
        ) : (
          <div className="mt-4 space-y-2">
            {materials.map((file) => (
              <div key={file.id} className="rounded-lg border border-navy-100 bg-navy-50/50 p-3">
                <div className="flex items-center gap-2">
                  <FileText size={16} className="shrink-0 text-teal-600" />
                  <span className="min-w-0 flex-1 truncate text-sm font-medium text-navy-800">{file.name}</span>
                  <span className="badge bg-navy-100 text-navy-700">{kindLabel(file.kind)}</span>
                  <span className="badge bg-teal-100 text-teal-700">
                    {file.charCount.toLocaleString('pt-BR')} caracteres
                  </span>
                  <button
                    type="button"
                    onClick={() => setPreviewFileId((prev) => (prev === file.id ? null : file.id))}
                    className="rounded-lg px-2 py-1 text-xs font-medium text-teal-700 hover:bg-teal-50"
                  >
                    {previewFileId === file.id ? 'Ocultar prévia' : 'Ver prévia'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleRemoveMaterial(file.id)}
                    className="rounded-lg p-1.5 text-navy-400 transition-colors hover:bg-red-50 hover:text-red-600"
                    title="Remover material"
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
                {previewFileId === file.id && (
                  <p className="mt-2 max-h-32 overflow-y-auto whitespace-pre-wrap rounded-lg bg-white p-3 text-xs leading-relaxed text-navy-600">
                    {file.text.slice(0, 2000)}
                    {file.text.length > 2000 ? '…' : ''}
                  </p>
                )}
              </div>
            ))}
            <p className="text-xs text-navy-400">
              {totalMaterialChars > MAX_SOURCE_MATERIAL_CHARS
                ? `Conteúdo total: ${totalMaterialChars.toLocaleString('pt-BR')} caracteres em ${materials.length} arquivo(s) — distribuído entre os lotes de geração, para que todos os arquivos sejam usados como fonte das questões.`
                : `Total enviado à IA: até ${MAX_SOURCE_MATERIAL_CHARS.toLocaleString('pt-BR')} caracteres.`}
            </p>
            <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-teal-200 bg-teal-50 p-3">
              <input
                type="checkbox"
                checked={strictMaterial}
                onChange={(e) => setStrictMaterial(e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 accent-teal-600"
              />
              <span>
                <span className="block text-sm font-medium text-navy-900">Somente questões do material</span>
                <span className="block text-xs text-navy-500">
                  Ativado: todas as questões são retiradas apenas dos materiais enviados — nada de
                  conhecimento geral. Desative para permitir que a IA complete com conhecimento da disciplina.
                </span>
              </span>
            </label>
            {totalInExam < questionItems.length ? (
              <button
                type="button"
                onClick={() => requestGenerate(remainingItems)}
                disabled={generating || saving || extracting || hasExcessByType}
                className="btn-primary mt-3"
              >
                <BookOpen size={18} />
                Gerar as {remainingItems.length} questões faltantes a partir deste material
              </button>
            ) : (
              <p className="mt-3 text-sm text-teal-700">
                A prova já está completa — nenhuma questão faltando.
              </p>
            )}
          </div>
        )}
      </div>
      )}

      {/* Material recebido (questões prontas de colegas) */}
      {origins.received && (
      <div className="card p-5">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-teal-500 to-teal-700 text-white shadow-sm">
            <FileSearch size={20} />
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="font-display text-lg font-bold text-navy-900">Questões de colegas</h3>
            <p className="mt-1 text-sm text-navy-500">
              Cole o texto das questões enviadas por colegas ou envie o arquivo (PDF, DOCX ou TXT).
              A IA separa as questões e identifica as alternativas. O gabarito pode vir junto: em
              arquivo separado, no mesmo arquivo das questões ou colado no campo "Gabarito enviado"
              abaixo — o app casa cada resposta com a questão pelo número. Questões sem resposta
              entram como "sem gabarito" — você revisa e completa depois.
            </p>
          </div>
        </div>

        <div className="mt-4">
          <label className="label-field">Texto das questões</label>
          <textarea
            value={receivedText}
            onChange={(e) => setReceivedText(e.target.value)}
            rows={8}
            className="input-field"
            placeholder={'Cole aqui as questões recebidas...\n\nEx.:\n1) Qual a principal causa de alveolite?\nA) ...\nB) ...\nGabarito: B'}
          />
        </div>

        <div className="mt-4">
          <label className="label-field">Gabarito enviado (opcional)</label>
          <textarea
            value={receivedAnswerKeyText}
            onChange={(e) => setReceivedAnswerKeyText(e.target.value)}
            rows={4}
            className="input-field"
            placeholder={'Cole aqui o gabarito que veio com as questões...\n\nMúltipla escolha: 1-B, 2-D, 3-A\nou: 1. B  2. D  3. A\n\nDiscursiva: 1. <resposta esperada>  2. <resposta esperada>'}
          />
          <p className="mt-1 text-xs text-navy-400">
            Vale também enviar o gabarito em arquivo separado, ou tudo num só arquivo — o app separa o
            gabarito e casa cada resposta com a questão pelo número.
          </p>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-3">
          <label className="btn-secondary inline-flex cursor-pointer">
            <Upload size={16} />
            {extractingReceived ? 'Extraindo texto...' : receivedFileName ?? 'Arquivo de questões (PDF, DOCX, TXT)'}
            <input
              type="file"
              accept=".pdf,.docx,.txt,.md"
              className="hidden"
              disabled={extractingReceived}
              onChange={(e) => {
                void handleReceivedFile(e.target.files?.[0] ?? null);
                e.target.value = '';
              }}
            />
          </label>
          <label className="btn-secondary inline-flex cursor-pointer">
            <Upload size={16} />
            {extractingAnswerKey ? 'Extraindo texto...' : receivedAnswerKeyFileName ?? 'Arquivo do gabarito (PDF, DOCX, TXT)'}
            <input
              type="file"
              accept=".pdf,.docx,.txt,.md"
              className="hidden"
              disabled={extractingAnswerKey}
              onChange={(e) => {
                void handleReceivedAnswerKeyFile(e.target.files?.[0] ?? null);
                e.target.value = '';
              }}
            />
          </label>
          <button
            type="button"
            onClick={() => void handleParseReceived()}
            disabled={parsingReceived || extractingReceived || extractingAnswerKey || !receivedText.trim()}
            className="btn-primary"
          >
            {parsingReceived ? <Loader2 size={18} className="animate-spin" /> : <FileSearch size={18} />}
            {parsingReceived ? 'Lendo questões...' : 'Ler questões com IA'}
          </button>
        </div>
        {receivedError && <p className="mt-2 text-sm text-red-600">{receivedError}</p>}

        {receivedWarnings.length > 0 && (
          <div className="mt-3 space-y-1 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3">
            {receivedWarnings.map((w, i) => (
              <p key={i} className="text-sm text-amber-700">{w}</p>
            ))}
          </div>
        )}

        {received && received.length > 0 && (
          <div className="mt-4 space-y-4">
            <p className="text-sm font-medium text-navy-900">
              {received.filter((q) => q.type === 'objetiva').length} objetiva(s) +{' '}
              {received.filter((q) => q.type === 'discursiva').length} discursiva(s) lida(s) do material.
              Confira o gabarito antes de adicionar.
            </p>
            {received.map((q, qi) => (
              <div key={q.index} className="rounded-lg border border-navy-100 bg-navy-50/50 p-4">
                <div className="flex items-start justify-between gap-3">
                  <p className="text-sm font-medium text-navy-900">
                    Questão {qi + 1} · {q.type === 'objetiva' ? 'Objetiva' : 'Discursiva'}
                  </p>
                  <div className="flex items-center gap-2">
                    {q.answerKeySource === 'enviado' && (
                      <span className="badge bg-teal-100 text-teal-700">Gabarito enviado</span>
                    )}
                    {!q.has_answer_key && (
                      <span className="badge bg-amber-100 text-amber-700">Sem gabarito</span>
                    )}
                    <button
                      type="button"
                      onClick={() => removeReceived(q.index)}
                      className="rounded-lg p-1.5 text-navy-400 transition-colors hover:bg-red-50 hover:text-red-600"
                      title="Remover desta leitura"
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                </div>
                <label className="mt-2 block text-xs font-medium text-navy-500">
                  Enunciado
                  <textarea
                    value={q.content}
                    onChange={(e) => updateReceived(q.index, { content: e.target.value })}
                    rows={3}
                    className="input-field mt-1 w-full"
                  />
                </label>
                {q.type === 'objetiva' ? (
                  <>
                    <div className="mt-3 space-y-1.5">
                      {q.alternatives.map((a) => (
                        <div key={a.label} className="flex items-start gap-2">
                          <input
                            type="radio"
                            name={`received-correct-${q.index}`}
                            checked={a.is_correct}
                            onChange={() => setReceivedCorrect(q.index, a.label)}
                            className="mt-2.5 h-4 w-4 shrink-0 accent-teal-600"
                            title="Marcar como correta"
                          />
                          <span className="mt-2.5 w-5 shrink-0 text-sm font-semibold text-navy-700">{a.label}</span>
                          <textarea
                            value={a.text}
                            onChange={(e) => {
                              const next = q.alternatives.map((alt) =>
                                alt.label === a.label ? { ...alt, text: e.target.value } : alt,
                              );
                              updateReceived(q.index, { alternatives: next });
                            }}
                            rows={1}
                            className="input-field flex-1"
                          />
                        </div>
                      ))}
                    </div>
                    <label className="mt-3 block text-xs font-medium text-navy-500">
                      Justificativa
                      <textarea
                        value={q.justification}
                        onChange={(e) => updateReceived(q.index, { justification: e.target.value })}
                        rows={2}
                        className="input-field mt-1 w-full"
                      />
                    </label>
                  </>
                ) : (
                  <>
                    <label className="mt-3 block text-xs font-medium text-navy-500">
                      Resposta esperada
                      <textarea
                        value={q.expected_answer}
                        onChange={(e) => updateReceived(q.index, { expected_answer: e.target.value })}
                        rows={3}
                        className="input-field mt-1 w-full"
                      />
                    </label>
                    <label className="mt-2 block text-xs font-medium text-navy-500">
                      Critérios de correção
                      <textarea
                        value={q.correction_criteria}
                        onChange={(e) => updateReceived(q.index, { correction_criteria: e.target.value })}
                        rows={2}
                        className="input-field mt-1 w-full"
                      />
                    </label>
                  </>
                )}
                <label className="mt-3 block text-xs font-medium text-navy-500">
                  Nota (pontos inteiros)
                  <input
                    type="number"
                    min={0}
                    step="1"
                    value={q.score}
                    onChange={(e) => updateReceived(q.index, { score: e.target.value.replace(/\D/g, '') })}
                    className="input-field mt-1 w-32"
                  />
                </label>
              </div>
            ))}
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={handleAddReceived} className="btn-primary">
                <Plus size={18} />
                Adicionar à prova
              </button>
              <button
                type="button"
                onClick={() => {
                  const ok = window.confirm(
                    `Descartar a leitura? As ${received.length} questão(ões) lida(s) do material recebido ` +
                      'serão apagadas e não entrarão na prova.',
                  );
                  if (!ok) return;
                  setReceived(null);
                  setReceivedWarnings([]);
                  setReceivedAnswerKeyText('');
                  setReceivedAnswerKeyFileName(null);
                }}
                className="btn-secondary"
              >
                Descartar leitura
              </button>
            </div>
          </div>
        )}

        {/* Discursiva recebida: inserir uma a uma, direto nas pendentes */}
        <div className="mt-5 border-t border-navy-100 pt-4">
          <h4 className="font-display text-sm font-semibold text-navy-900">Inserir discursiva recebida</h4>
          <p className="mt-1 text-sm text-navy-500">
            Recebeu uma questão discursiva solta de um colega? Digite o enunciado e, se ele mandou a
            resposta, cole a resposta esperada — ela já entra com gabarito. Sem resposta, a questão
            entra como "sem gabarito" e pode ser completada com IA depois.
          </p>
          <label className="mt-3 block text-xs font-medium text-navy-500">
            Enunciado
            <textarea
              value={recvDiscContent}
              onChange={(e) => setRecvDiscContent(e.target.value)}
              rows={3}
              className="input-field mt-1 w-full"
              placeholder="Digite o enunciado da questão discursiva recebida..."
            />
          </label>
          <label className="mt-2 block text-xs font-medium text-navy-500">
            Resposta esperada (gabarito enviado — opcional)
            <textarea
              value={recvDiscExpected}
              onChange={(e) => setRecvDiscExpected(e.target.value)}
              rows={3}
              className="input-field mt-1 w-full"
              placeholder="Resposta que o colega enviou como gabarito..."
            />
          </label>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            <label className="block text-xs font-medium text-navy-500">
              Nota (pontos inteiros)
              <input
                type="number"
                min={0}
                step="1"
                value={recvDiscScore}
                onChange={(e) => setRecvDiscScore(e.target.value.replace(/\D/g, ''))}
                className="input-field mt-1 w-full"
              />
            </label>
            <label className="block text-xs font-medium text-navy-500">
              Dificuldade
              <select
                value={recvDiscDifficulty}
                onChange={(e) => setRecvDiscDifficulty(e.target.value as 'facil' | 'intermediaria' | 'avancada')}
                className="input-field mt-1 w-full"
              >
                <option value="facil">Fácil</option>
                <option value="intermediaria">Média</option>
                <option value="avancada">Difícil</option>
              </select>
            </label>
          </div>
          {recvDiscError && <p className="mt-2 text-sm text-red-600">{recvDiscError}</p>}
          <div className="mt-3">
            <button type="button" onClick={handleAddReceivedDiscursive} className="btn-secondary">
              <Plus size={16} />
              Adicionar discursiva à prova
            </button>
          </div>
        </div>
      </div>
      )}

      {/* Importar questões de PDF (prova + gabarito) */}
      <div className="card p-5">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-teal-500 to-teal-700 text-white shadow-sm">
            <FileUp size={20} />
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="font-display text-base font-semibold text-navy-900">Importar questões de PDF</h3>
            <p className="mt-1 text-sm text-navy-500">
              Envie o PDF da prova e o PDF do gabarito. As questões entram com o gabarito correto e você
              revisa antes de salvar. Depois dá para complementar com questões geradas por IA ou com outro PDF.
            </p>
          </div>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className="btn-secondary inline-flex cursor-pointer justify-center">
            <Upload size={16} />
            {importExamFile ? importExamFile.name : 'PDF da prova'}
            <input
              type="file"
              accept=".pdf"
              className="hidden"
              onChange={(e) => {
                setImportExamFile(e.target.files?.[0] ?? null);
                e.target.value = '';
              }}
            />
          </label>
          <label className="btn-secondary inline-flex cursor-pointer justify-center">
            <Upload size={16} />
            {importGabaritoFile ? importGabaritoFile.name : 'PDF do gabarito'}
            <input
              type="file"
              accept=".pdf"
              className="hidden"
              onChange={(e) => {
                setImportGabaritoFile(e.target.files?.[0] ?? null);
                e.target.value = '';
              }}
            />
          </label>
        </div>

        <div className="mt-3">
          <button
            type="button"
            onClick={() => void handleReadImportPdfs()}
            disabled={importing || !importExamFile || !importGabaritoFile}
            className="btn-primary"
          >
            {importing ? <Loader2 size={18} className="animate-spin" /> : <FileUp size={18} />}
            {importing ? 'Lendo PDFs...' : 'Ler PDFs'}
          </button>
          {importError && <p className="mt-2 text-sm text-red-600">{importError}</p>}
        </div>

        {importWarnings.length > 0 && (
          <div className="mt-3 space-y-1 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3">
            {importWarnings.map((w, i) => (
              <p key={i} className="text-sm text-amber-700">{w}</p>
            ))}
          </div>
        )}

        {imported && imported.length > 0 && (
          <div className="mt-4 space-y-4">
            <p className="text-sm font-medium text-navy-900">
              {imported.filter((q) => q.type === 'objetiva').length} objetiva(s) +{' '}
              {imported.filter((q) => q.type === 'discursiva').length} discursiva(s) lida(s) do PDF.
              Confira o gabarito antes de adicionar.
            </p>
            {imported.map((q, qi) => (
              <div key={q.index} className="rounded-lg border border-navy-100 bg-navy-50/50 p-4">
                <div className="flex items-start justify-between gap-3">
                  <p className="text-sm font-medium text-navy-900">
                    Questão {qi + 1} · {q.type === 'objetiva' ? 'Objetiva' : 'Discursiva'} · {q.score} pontos
                  </p>
                  <button
                    type="button"
                    onClick={() => removeImported(q.index)}
                    className="rounded-lg p-1.5 text-navy-400 transition-colors hover:bg-red-50 hover:text-red-600"
                    title="Remover desta importação"
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
                <p className="mt-2 whitespace-pre-wrap text-sm text-navy-800">{q.content}</p>
                {q.type === 'objetiva' ? (
                  <>
                    <div className="mt-3 space-y-1.5">
                      {q.alternatives.map((a) => (
                        <label key={a.label} className="flex cursor-pointer items-start gap-2 text-sm">
                          <input
                            type="radio"
                            name={`import-correct-${q.index}`}
                            checked={a.is_correct}
                            onChange={() => setImportedCorrect(q.index, a.label)}
                            className="mt-0.5 h-4 w-4 shrink-0 accent-teal-600"
                          />
                          <span className={a.is_correct ? 'font-medium text-teal-700' : 'text-navy-700'}>
                            {a.label}) {a.text}
                          </span>
                        </label>
                      ))}
                    </div>
                    <label className="mt-3 block text-xs font-medium text-navy-500">
                      Justificativa (do gabarito)
                      <textarea
                        value={q.justification}
                        onChange={(e) => updateImported(q.index, { justification: e.target.value })}
                        rows={2}
                        className="input-field mt-1 w-full"
                      />
                    </label>
                  </>
                ) : (
                  <>
                    <label className="mt-3 block text-xs font-medium text-navy-500">
                      Resposta esperada (do gabarito)
                      <textarea
                        value={q.expected_answer}
                        onChange={(e) => updateImported(q.index, { expected_answer: e.target.value })}
                        rows={3}
                        className="input-field mt-1 w-full"
                      />
                    </label>
                    <label className="mt-2 block text-xs font-medium text-navy-500">
                      Critérios de correção
                      <textarea
                        value={q.correction_criteria}
                        onChange={(e) => updateImported(q.index, { correction_criteria: e.target.value })}
                        rows={2}
                        className="input-field mt-1 w-full"
                      />
                    </label>
                  </>
                )}
              </div>
            ))}
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={handleAddImported} className="btn-primary">
                <Plus size={18} />
                Adicionar à avaliação
              </button>
              <button
                type="button"
                onClick={() => {
                  const ok = window.confirm(
                    `Descartar a importação? As ${imported.length} questão(ões) lida(s) do PDF ` +
                      'serão apagadas e não entrarão na prova.',
                  );
                  if (!ok) return;
                  setImported(null);
                  setImportWarnings([]);
                }}
                className="btn-secondary"
              >
                Descartar importação
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Questões do professor (manual): objetivas e discursivas */}
      {origins.manual && !generating && (
        <div ref={manualSectionRef} className="card p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-teal-500 to-teal-700 text-white shadow-sm">
                <PenLine size={20} />
              </div>
              <div>
                <h3 className="font-display text-lg font-bold text-navy-900">
                  Escrever eu mesmo
                </h3>
                <p className="text-sm text-navy-500">
                  {manualTypedCount} de {manualQuestions.length} preenchida(s).
                  Digitar não basta: depois de escrever, toque no botão grande
                  "Adicionar à prova" no fim desta seção para a questão entrar na prova e contar no contador.
                  Na prova, as objetivas vêm primeiro e as discursivas no final — a numeração
                  é ajustada automaticamente ao adicionar.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => addManualQuestion('objetiva')} className="btn-secondary">
                <Plus size={16} />
                Adicionar objetiva
              </button>
              <button type="button" onClick={() => addManualQuestion('discursiva')} className="btn-secondary">
                <Plus size={16} />
                Adicionar discursiva
              </button>
            </div>
          </div>

          {manualQuestions.length === 0 ? (
            <p className="mt-4 text-sm text-navy-500">
              Nenhuma questão manual. Clique em “Adicionar objetiva” ou “Adicionar discursiva” para criar uma.
            </p>
          ) : (
            <div className="mt-4 space-y-4">
              {sortQuestionsByMethodology(manualQuestions, (m) => m.type, (m) => m.index).map((m) => (
                <div key={m.key} className="space-y-3 rounded-xl border border-navy-100 bg-navy-50/40 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="badge bg-navy-900 text-white">
                      Questão manual — {m.type === 'objetiva' ? 'Objetiva (vai para o início da prova)' : 'Discursiva (vai para o final da prova)'}
                    </span>
                    <button
                      type="button"
                      onClick={() => deleteManualQuestion(m.key)}
                      className="rounded-lg p-1.5 text-navy-400 transition-colors hover:bg-red-50 hover:text-red-600"
                      title="Excluir questão manual"
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                  <div>
                    <label className="label-field">Enunciado *</label>
                    <textarea
                      value={m.content}
                      onChange={(e) => updateManual(m.key, { content: e.target.value })}
                      rows={3}
                      className="input-field"
                      placeholder={
                        m.type === 'objetiva'
                          ? 'Digite o enunciado da questão objetiva...'
                          : 'Digite o enunciado da questão discursiva...'
                      }
                    />
                  </div>
                  {m.type === 'objetiva' ? (
                    <>
                      <div>
                        <label className="label-field">Alternativas * (preencha ao menos 2 e marque a correta)</label>
                        <div className="space-y-2">
                          {m.alternatives.map((a) => (
                            <div key={a.label} className="flex items-start gap-2">
                              <input
                                type="radio"
                                name={`manual-correct-${m.key}`}
                                checked={m.correctLabel === a.label}
                                onChange={() => updateManual(m.key, { correctLabel: a.label })}
                                className="mt-2.5 h-4 w-4 shrink-0 accent-teal-600"
                                title="Marcar como correta"
                              />
                              <span className="mt-2.5 w-5 shrink-0 text-sm font-semibold text-navy-700">{a.label}</span>
                              <textarea
                                value={a.text}
                                onChange={(e) => updateManualAlternative(m.key, a.label, e.target.value)}
                                rows={1}
                                className="input-field flex-1"
                                placeholder={`Alternativa ${a.label}`}
                              />
                            </div>
                          ))}
                        </div>
                        <p className="mt-1 text-xs text-navy-400">
                          Sem alternativa marcada, a questão entra como "sem gabarito" e pode ser completada com IA depois.
                        </p>
                      </div>
                      <div>
                        <label className="label-field">Justificativa (opcional)</label>
                        <textarea
                          value={m.justification}
                          onChange={(e) => updateManual(m.key, { justification: e.target.value })}
                          rows={2}
                          className="input-field"
                          placeholder="Por que a alternativa correta está certa..."
                        />
                      </div>
                    </>
                  ) : (
                    <>
                      <div>
                        <label className="label-field">Resposta esperada *</label>
                        <textarea
                          value={m.expected_answer}
                          onChange={(e) => updateManual(m.key, { expected_answer: e.target.value })}
                          rows={3}
                          className="input-field"
                          placeholder="Resposta que o aluno deve apresentar..."
                        />
                      </div>
                      <div>
                        <label className="label-field">Critérios de correção</label>
                        <textarea
                          value={m.correction_criteria}
                          onChange={(e) => updateManual(m.key, { correction_criteria: e.target.value })}
                          rows={2}
                          className="input-field"
                          placeholder="Ex.: citar 3 sinais clínicos (1 ponto cada)..."
                        />
                      </div>
                    </>
                  )}
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className="label-field">Nota</label>
                      <input
                        type="number"
                        min={0}
                        step="1"
                        value={m.score}
                        onChange={(e) => updateManual(m.key, { score: e.target.value.replace(/\D/g, '') })}
                        className="input-field"
                      />
                    </div>
                    <div>
                      <label className="label-field">Dificuldade</label>
                      <select
                        value={m.difficulty}
                        onChange={(e) => updateManual(m.key, { difficulty: e.target.value as ManualQuestion['difficulty'] })}
                        className="input-field"
                      >
                        <option value="facil">Fácil</option>
                        <option value="intermediaria">Média</option>
                        <option value="avancada">Difícil</option>
                      </select>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {manualError && (
            <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-base font-medium text-red-700">
              <AlertCircle size={20} className="mt-0.5 shrink-0" />
              <span>{manualError}</span>
            </div>
          )}
          {manualNotice && !manualError && (
            <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-teal-200 bg-teal-50 px-4 py-3 text-base font-medium text-teal-700">
              <CheckCircle2 size={20} className="mt-0.5 shrink-0" />
              <span>{manualNotice}</span>
            </div>
          )}
          <button
            type="button"
            onClick={handleAddManual}
            disabled={addingManual}
            className="btn-primary mt-4 w-full justify-center px-6 py-4 text-lg"
          >
            {addingManual ? <Loader2 size={20} className="animate-spin" /> : <Plus size={20} />}
            {manualTypedCount > 0
              ? `Adicionar as ${manualTypedCount} questão(ões) manual(is) à prova`
              : 'Adicionar à prova'}
          </button>
          <p className="mt-2 text-center text-sm text-navy-500">
            {manualTypedCount > 0
              ? 'Ao tocar, elas entram na prova, o contador lá em cima sobe e ficam prontas para "Salvar todas as questões".'
              : 'Escreva o enunciado acima e toque aqui para a questão entrar na prova e contar no contador.'}
          </p>
        </div>
      )}

      {origins.ia && remainingAiItems.length > 0 && !generating && (
        <div className="card p-8 text-center">
          <Sparkles size={40} className="mx-auto text-teal-500" />
          <h3 className="mt-3 font-display text-lg font-semibold text-navy-900">
            IA pura: criar as questões que faltam
          </h3>
          <p className="mt-2 max-w-lg mx-auto text-sm text-navy-500">
            A IA criará {remainingAiItems.length} questão(ões) de Odontologia respeitando a disciplina,
            os conteúdos, a dificuldade e a pontuação que você configurou.
            {origins.manual
              ? ' As discursivas são as que você escreveu em "Escrever eu mesmo".'
              : ''}
            {origins.material && materials.length > 0
              ? ' O material de base enviado será usado como fonte das questões.'
              : ''}
            {' '}A geração é feita em lotes de até {BATCH_SIZE} questões para garantir estabilidade.
            Você poderá editar, excluir e regenerar cada questão individualmente antes de salvar.
          </p>
          <div className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-navy-50 px-3 py-1.5 text-xs text-navy-500">
            <Layers size={14} />
            {totalBatches} lote(s) de até {BATCH_SIZE} questões
          </div>

          <div className="mt-5 flex flex-col items-center gap-3">
            <div className="flex items-center gap-2">
              <Cpu size={16} className="text-navy-500" />
              <label className="text-sm font-medium text-navy-700">Provedor de IA:</label>
              <div className="inline-flex rounded-lg border border-navy-200 bg-white p-0.5">
                <button
                  type="button"
                  onClick={() => chooseProvider('gemini')}
                  className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                    provider === 'gemini'
                      ? 'bg-teal-600 text-white shadow-sm'
                      : 'text-navy-600 hover:bg-navy-50'
                  }`}
                >
                  Gemini
                </button>
                <button
                  type="button"
                  onClick={() => chooseProvider('groq')}
                  className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                    provider === 'groq'
                      ? 'bg-teal-600 text-white shadow-sm'
                      : 'text-navy-600 hover:bg-navy-50'
                  }`}
                >
                  Groq (gpt-oss-120b)
                </button>
                <button
                  type="button"
                  onClick={() => chooseProvider('openrouter')}
                  className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                    provider === 'openrouter'
                      ? 'bg-teal-600 text-white shadow-sm'
                      : 'text-navy-600 hover:bg-navy-50'
                  }`}
                >
                  OpenRouter
                </button>
                <button
                  type="button"
                  onClick={() => chooseProvider('nvidia')}
                  className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                    provider === 'nvidia'
                      ? 'bg-teal-600 text-white shadow-sm'
                      : 'text-navy-600 hover:bg-navy-50'
                  }`}
                >
                  NVIDIA NIM
                </button>
              </div>
            </div>
            <button type="button" onClick={(e) => requestGenerate(remainingAiItems, e)} className="btn-primary mt-1">
              <Sparkles size={18} />
              Gerar {remainingAiItems.length} questão(ões) com {PROVIDER_LABELS[provider]}
            </button>
          </div>
        </div>
      )}

      {!hasGenerated && !hasSaved && !generating && (!origins.ia || remainingAiItems.length === 0) && (
        <div className="card p-8 text-center">
          <ListChecks size={40} className="mx-auto text-teal-500" />
          <h3 className="mt-3 font-display text-lg font-semibold text-navy-900">
            Comece pelo número 1, logo acima
          </h3>
          <p className="mt-2 max-w-lg mx-auto text-sm text-navy-500">
            Insira as questões que você já tem (de colegas ou escritas por você).
            Depois, no bloco "2. Complementar a avaliação", a IA cria só as que faltarem:
            do material que você enviar ou por IA pura. Você também pode importar questões
            de um PDF na seção "Questões de colegas".
          </p>
        </div>
      )}

      {generating && (
        <div className="card flex flex-col items-center justify-center p-12">
          <Loader2 size={32} className="animate-spin text-teal-600" />
          <p className="mt-3 text-sm font-medium text-navy-700">
            {batchProgress.phase === 'generating' && batchProgress.total > 0
              ? `Gerando lote ${batchProgress.current} de ${batchProgress.total}...`
              : batchProgress.phase === 'waiting' && batchProgress.total > 0
                ? `Aguardando o limite da IA antes do lote ${batchProgress.current} de ${batchProgress.total}...`
                : 'A IA está gerando as questões...'}
          </p>
          <p className="mt-1 text-xs text-navy-400">
            {generated.filter((g) => g.source === 'ia').length} de {generatingTotal} questões geradas
          </p>
          {batchProgress.total > 0 && (
            <div className="mt-4 h-2 w-64 overflow-hidden rounded-full bg-navy-100">
              <div
                className="h-full rounded-full bg-gradient-to-r from-teal-500 to-teal-600 transition-all duration-500"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
          )}
          {generated.length > 0 && batchProgress.phase === 'generating' && (
            <div className="mt-5 w-full max-w-md space-y-2">
              {sortedGenerated.slice(-3).map((gq) => (
                <div key={gq.index} className="flex items-center gap-2 rounded-lg bg-teal-50/50 px-3 py-2 text-xs text-navy-600">
                  <CheckCircle2 size={14} className="shrink-0 text-teal-600" />
                  <span className="truncate">Q{pendingDisplayNumbers.get(gq.index) ?? gq.index}: {gq.content.slice(0, 60)}...</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {hasGenerated && !generating && (
        <>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-3">
              <span className="badge bg-amber-100 text-amber-700">
                {generated.length} pendente(s)
              </span>
              {hasSaved && (
                <span className="badge bg-teal-100 text-teal-700">
                  {savedQuestions.length} salva(s)
                </span>
              )}
            </div>
            <p className="text-base font-medium text-navy-700">
              Questões inseridas, ainda pendentes para salvar, já na ordem da prova:
              objetivas primeiro, discursivas no final. Revise abaixo — logo depois delas
              fica o bloco "2. Complementar a avaliação".
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-lg border border-navy-200 bg-white p-0.5">
                <button
                  type="button"
                  onClick={() => chooseProvider('gemini')}
                  disabled={generating}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    provider === 'gemini'
                      ? 'bg-teal-600 text-white shadow-sm'
                      : 'text-navy-600 hover:bg-navy-50'
                  }`}
                >
                  Gemini
                </button>
                <button
                  type="button"
                  onClick={() => chooseProvider('groq')}
                  disabled={generating}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    provider === 'groq'
                      ? 'bg-teal-600 text-white shadow-sm'
                      : 'text-navy-600 hover:bg-navy-50'
                  }`}
                >
                  Groq
                </button>
                <button
                  type="button"
                  onClick={() => chooseProvider('openrouter')}
                  disabled={generating}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    provider === 'openrouter'
                      ? 'bg-teal-600 text-white shadow-sm'
                      : 'text-navy-600 hover:bg-navy-50'
                  }`}
                >
                  OpenRouter
                </button>
                <button
                  type="button"
                  onClick={() => chooseProvider('nvidia')}
                  disabled={generating}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    provider === 'nvidia'
                      ? 'bg-teal-600 text-white shadow-sm'
                      : 'text-navy-600 hover:bg-navy-50'
                  }`}
                >
                  NVIDIA NIM
                </button>
              </div>
              <button
                type="button"
                onClick={handleRegenerateAll}
                disabled={aiPendingItems.length === 0}
                className="btn-secondary"
              >
                <RefreshCw size={16} />
                Gerar novamente
              </button>
              <button type="button" onClick={handleSaveAll} disabled={saving} className="btn-primary">
                {saving ? <Loader2 size={18} className="animate-spin" /> : <Save size={18} />}
                {saving && saveProgress
                  ? `Salvando ${saveProgress.current}/${saveProgress.total}...`
                  : 'Salvar todas as questões'}
              </button>
            </div>
          </div>

          {saving && saveProgress && (
            <div className="rounded-lg border border-teal-200 bg-teal-50 px-4 py-3">
              <div className="flex items-center gap-2 text-sm text-teal-700">
                <Loader2 size={16} className="animate-spin" />
                <span>Salvando questão {saveProgress.current} de {saveProgress.total} no banco de dados...</span>
              </div>
              <div className="mt-2 h-2 overflow-hidden rounded-full bg-teal-100">
                <div
                  className="h-full rounded-full bg-teal-600 transition-all duration-300"
                  style={{ width: `${saveProgress.total > 0 ? Math.round((saveProgress.current / saveProgress.total) * 100) : 0}%` }}
                />
              </div>
            </div>
          )}

          <div className="space-y-4">
            {sortedGenerated.map((gq) => (
              <div key={gq.index} className="card p-5">
                {editingIdx === gq.index ? (
                  <div className="space-y-4">
                    <div>
                      <label className="label-field">Enunciado</label>
                      <textarea
                        value={editContent}
                        onChange={(e) => setEditContent(e.target.value)}
                        rows={4}
                        className="input-field"
                      />
                    </div>
                    {gq.type === 'objetiva' && (
                      <div className="space-y-2">
                        <label className="label-field">Alternativas</label>
                        {editAlternatives.map((alt, i) => (
                          <div key={alt.label} className="flex items-start gap-2">
                            <span className="mt-2.5 w-6 font-semibold text-navy-700">{alt.label}</span>
                            <textarea
                              value={alt.text}
                              onChange={(e) => {
                                const next = [...editAlternatives];
                                next[i] = { ...next[i], text: e.target.value };
                                setEditAlternatives(next);
                              }}
                              rows={2}
                              className="input-field flex-1"
                            />
                            <label className="mt-2.5 flex items-center gap-1 text-xs text-navy-600">
                              <input
                                type="checkbox"
                                checked={alt.is_correct}
                                onChange={(e) => {
                                  const next = editAlternatives.map((a) => ({
                                    ...a,
                                    is_correct: a.label === alt.label ? e.target.checked : false,
                                  }));
                                  setEditAlternatives(next);
                                }}
                              />
                              Correta
                            </label>
                          </div>
                        ))}
                        <div>
                          <label className="label-field">Justificativa</label>
                          <textarea
                            value={editJustification}
                            onChange={(e) => setEditJustification(e.target.value)}
                            rows={2}
                            className="input-field"
                          />
                        </div>
                      </div>
                    )}
                    {gq.type === 'discursiva' && (
                      <div className="space-y-3">
                        <div>
                          <label className="label-field">Resposta esperada</label>
                          <textarea
                            value={editExpectedAnswer}
                            onChange={(e) => setEditExpectedAnswer(e.target.value)}
                            rows={3}
                            className="input-field"
                          />
                        </div>
                        <div>
                          <label className="label-field">Critérios de correção</label>
                          <textarea
                            value={editCriteria}
                            onChange={(e) => setEditCriteria(e.target.value)}
                            rows={2}
                            className="input-field"
                          />
                        </div>
                      </div>
                    )}
                    <div className="flex gap-2">
                      <button type="button" onClick={() => saveEdit(gq)} className="btn-primary">
                        <Save size={16} />
                        Salvar edição
                      </button>
                      <button type="button" onClick={cancelEdit} className="btn-secondary">
                        <X size={16} />
                        Cancelar
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="mb-3 flex items-start justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="badge bg-navy-900 text-white">Questão {pendingDisplayNumbers.get(gq.index) ?? gq.index}</span>
                        <span className={`badge ${gq.type === 'objetiva' ? 'bg-blue-50 text-blue-700' : 'bg-teal-50 text-teal-700'}`}>
                          {gq.type === 'objetiva' ? 'Objetiva' : 'Discursiva'}
                        </span>
                        <span className="badge bg-navy-100 text-navy-700">
                          {difficultyLabels[gq.difficulty] ?? gq.difficulty}
                        </span>
                        <span className="badge bg-amber-50 text-amber-700">
                          {gq.score} ponto(s)
                        </span>
                        {gq.source && gq.source !== 'ia' && (
                          <span className="badge bg-navy-100 text-navy-700">
                            {gq.source === 'material-recebido'
                              ? 'Material recebido'
                              : gq.source === 'manual'
                                ? 'Manual'
                                : 'PDF importado'}
                          </span>
                        )}
                        {((gq.type === 'objetiva' && !gq.alternatives.some((a) => a.is_correct)) ||
                          (gq.type === 'discursiva' && !(gq.expected_answer ?? '').trim())) && (
                          <span className="badge bg-amber-100 text-amber-700">Sem gabarito</span>
                        )}
                      </div>
                      <div className="flex gap-1">
                        <button
                          type="button"
                          onClick={() => startEdit(gq)}
                          className="rounded-lg p-1.5 text-navy-400 transition-colors hover:bg-navy-100 hover:text-navy-700"
                          title="Editar"
                        >
                          <Pencil size={16} />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRegenerateOne(gq.index)}
                          className="rounded-lg p-1.5 text-navy-400 transition-colors hover:bg-teal-50 hover:text-teal-700"
                          title="Regenerar"
                        >
                          <RefreshCw size={16} />
                        </button>
                        <button
                          type="button"
                          onClick={() => deleteGenerated(gq.index)}
                          className="rounded-lg p-1.5 text-navy-400 transition-colors hover:bg-red-50 hover:text-red-600"
                          title="Excluir"
                        >
                          <Trash2 size={16} />
                        </button>
                      </div>
                    </div>
                    <p className="text-sm leading-relaxed text-navy-800">{gq.content}</p>

                    {gq.type === 'objetiva' && Array.isArray((gq as { alternatives?: unknown[] }).alternatives) && (
                      <div className="mt-3 space-y-1.5">
                        {(gq as { alternatives: { label: string; text: string; is_correct: boolean }[] }).alternatives.map((alt) => (
                          <div
                            key={alt.label}
                            className={`flex items-start gap-2 rounded-lg px-3 py-2 text-sm ${
                              alt.is_correct ? 'bg-teal-50 text-teal-800' : 'bg-navy-50 text-navy-700'
                            }`}
                          >
                            <span className="font-semibold">{alt.label})</span>
                            <span>{alt.text}</span>
                            {alt.is_correct && <CheckCircle2 size={16} className="ml-auto shrink-0 text-teal-600" />}
                          </div>
                        ))}
                        {gq.type === 'objetiva' && (gq as { justification?: string }).justification && (
                          <div className="mt-2 rounded-lg border border-teal-100 bg-teal-50/50 px-3 py-2 text-xs text-teal-700">
                            <strong>Justificativa:</strong> {(gq as { justification: string }).justification}
                          </div>
                        )}
                      </div>
                    )}

                    {gq.type === 'discursiva' && (
                      <div className="mt-3 space-y-2">
                        <div className="rounded-lg border border-navy-100 bg-navy-50 px-3 py-2 text-sm text-navy-700">
                          <strong className="text-navy-900">Resposta esperada:</strong> {(gq as { expected_answer?: string }).expected_answer ?? ''}
                        </div>
                        <div className="rounded-lg border border-navy-100 bg-navy-50 px-3 py-2 text-sm text-navy-700">
                          <strong className="text-navy-900">Critérios de correção:</strong> {(gq as { correction_criteria?: string }).correction_criteria ?? ''}
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            ))}
          </div>
        </>
      )}

      {/* Complementar a avaliação: logo depois das questões que já existem,
          para não precisar rolar até o topo. Sem pendentes e sem salvas,
          aparece aqui também (a prova está incompleta do mesmo jeito). */}
      {(hasGenerated || !hasSaved) && renderComplementBlock()}

      {/* Completar gabarito com IA: só as questões sem resposta */}
      {missingKeyQuestions.length > 0 && !generating && (
        <div className="card p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-teal-500 to-teal-700 text-white shadow-sm">
                <KeyRound size={20} />
              </div>
              <div>
                <h3 className="font-display text-base font-semibold text-navy-900">Gabarito do professor</h3>
                <p className="text-sm text-navy-500">
                  {missingKeyQuestions.length} {missingKeyQuestions.length === 1 ? 'questão está' : 'questões estão'} sem gabarito.
                  A IA pesquisa a resposta e propõe o gabarito — você revisa e aplica.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleCompleteKeys()}
              disabled={completingKeys}
              className="btn-primary"
            >
              {completingKeys ? <Loader2 size={18} className="animate-spin" /> : <KeyRound size={18} />}
              {completingKeys ? 'Pesquisando respostas...' : 'Completar gabarito com IA'}
            </button>
          </div>
          {keyError && <p className="mt-3 text-sm text-red-600">{keyError}</p>}

          {keyProposals && keyProposals.length > 0 && (
            <div className="mt-4 space-y-4">
              <p className="text-sm font-medium text-navy-900">
                Revise as respostas propostas e aplique as que estiverem certas. Nada é salvo antes de você aplicar.
              </p>
              {keyProposals.map((p) => (
                <div key={p.ref} className="rounded-lg border border-navy-100 bg-navy-50/50 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <p className="text-sm font-medium text-navy-900">
                      {p.type === 'objetiva' ? 'Objetiva' : 'Discursiva'} · {p.questionContent.slice(0, 120)}
                      {p.questionContent.length > 120 ? '…' : ''}
                    </p>
                    {p.applied && <span className="badge bg-teal-100 text-teal-700">Aplicado</span>}
                  </div>
                  {p.type === 'objetiva' ? (
                    <>
                      <label className="mt-3 block text-xs font-medium text-navy-500">
                        Alternativa correta proposta
                        <select
                          value={p.correct_label}
                          onChange={(e) => updateProposal(p.ref, { correct_label: e.target.value })}
                          className="input-field mt-1 w-40"
                          disabled={p.applied}
                        >
                          <option value="">Escolher…</option>
                          {['A', 'B', 'C', 'D', 'E'].map((label) => (
                            <option key={label} value={label}>{label}</option>
                          ))}
                        </select>
                      </label>
                      <label className="mt-2 block text-xs font-medium text-navy-500">
                        Justificativa
                        <textarea
                          value={p.justification}
                          onChange={(e) => updateProposal(p.ref, { justification: e.target.value })}
                          rows={2}
                          className="input-field mt-1 w-full"
                          disabled={p.applied}
                        />
                      </label>
                    </>
                  ) : (
                    <>
                      <label className="mt-3 block text-xs font-medium text-navy-500">
                        Resposta esperada proposta
                        <textarea
                          value={p.expected_answer}
                          onChange={(e) => updateProposal(p.ref, { expected_answer: e.target.value })}
                          rows={3}
                          className="input-field mt-1 w-full"
                          disabled={p.applied}
                        />
                      </label>
                      <label className="mt-2 block text-xs font-medium text-navy-500">
                        Critérios de correção
                        <textarea
                          value={p.correction_criteria}
                          onChange={(e) => updateProposal(p.ref, { correction_criteria: e.target.value })}
                          rows={2}
                          className="input-field mt-1 w-full"
                          disabled={p.applied}
                        />
                      </label>
                    </>
                  )}
                  <div className="mt-3">
                    <button
                      type="button"
                      onClick={() => void applyOneProposal(p.ref)}
                      disabled={
                        p.applied ||
                        applyingKeys ||
                        (p.type === 'objetiva' ? !p.correct_label : !p.expected_answer.trim())
                      }
                      className="btn-secondary"
                    >
                      {p.applied ? <CheckCircle2 size={16} /> : <Save size={16} />}
                      {p.applied ? 'Aplicado' : 'Aplicar esta resposta'}
                    </button>
                  </div>
                </div>
              ))}
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void applyAllProposals()}
                  disabled={applyingKeys || keyProposals.every((p) => p.applied)}
                  className="btn-primary"
                >
                  {applyingKeys ? <Loader2 size={18} className="animate-spin" /> : <CheckCircle2 size={18} />}
                  Aplicar todas
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const ok = window.confirm(
                      'Descartar as propostas de gabarito da IA? Nenhuma resposta será aplicada.',
                    );
                    if (!ok) return;
                    setKeyProposals(null);
                  }}
                  className="btn-secondary"
                >
                  Descartar propostas
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {hasSaved && !generating && (
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <ListChecks size={20} className="text-teal-600" />
            <h3 className="font-display text-lg font-semibold text-navy-900">
              Questões salvas nesta avaliação
            </h3>
            <span className="badge bg-teal-100 text-teal-700">{savedQuestions.length}</span>
          </div>

          {loadingSaved ? (
            <div className="flex justify-center py-8">
              <Loader2 size={24} className="animate-spin text-teal-600" />
            </div>
          ) : (
            <div className="space-y-3">
              {sortedSaved.map((q) => (
                <div key={q.id} className="card p-4">
                  <div className="mb-2 flex items-start justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="badge bg-navy-900 text-white">Questão {savedDisplayNumbers.get(q.id) ?? '—'}</span>
                      <span className={`badge ${q.question_type === 'objetiva' ? 'bg-blue-50 text-blue-700' : 'bg-teal-50 text-teal-700'}`}>
                        {q.question_type === 'objetiva' ? 'Objetiva' : 'Discursiva'}
                      </span>
                      <span className="badge bg-navy-100 text-navy-700">
                        {difficultyLabels[q.difficulty] ?? q.difficulty}
                      </span>
                      <span className="badge bg-amber-50 text-amber-700">
                        {Number(q.score)} ponto(s)
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDeleteSaved(q.id)}
                      className="rounded-lg p-1.5 text-navy-400 transition-colors hover:bg-red-50 hover:text-red-600"
                      title="Excluir"
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                  <p className="text-sm leading-relaxed text-navy-800">{q.content}</p>

                  {q.alternatives && q.alternatives.length > 0 && (
                    <div className="mt-2 space-y-1">
                      {q.alternatives.map((alt) => (
                        <div
                          key={alt.id}
                          className={`flex items-start gap-2 rounded px-2 py-1 text-sm ${
                            alt.is_correct ? 'bg-teal-50 text-teal-800 font-medium' : 'text-navy-600'
                          }`}
                        >
                          <span className="font-semibold">{alt.label})</span>
                          <span>{alt.text}</span>
                          {alt.is_correct && <CheckCircle2 size={14} className="ml-auto shrink-0 text-teal-600" />}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Só há questões salvas (nenhuma pendente): o bloco de complementar
          fica logo depois delas, antes do cartão de entrega. */}
      {!hasGenerated && hasSaved && renderComplementBlock()}

      {/* 3. Salvar e entregar: sempre visível no fim da tela, para o
          professor nunca precisar caçar onde salva nem onde entrega. */}
      {!generating && (
        <div className="card border-2 border-teal-500 bg-teal-50/50 p-5">
          <h3 className="font-display text-xl font-bold text-navy-900">3. Salvar e entregar</h3>
          <p className="mt-1 text-base text-navy-700">
            Objetivas: {objInExam} de {configuredCounts.objetiva} · Discursivas: {discInExam} de{' '}
            {configuredCounts.discursiva}.{' '}
            {compositionMismatch
              ? `Composição diferente da configuração (${formatTypeCounts(configuredCounts)}). ` +
                'Exclua o excesso e complemente somente o tipo que falta.'
              : delivered
                ? 'Avaliação entregue e composição certa. Se corrigir alguma questão e salvar, ela continua entregue.'
                : totalInExam === 0
                  ? 'Ainda não há questões na prova. Insira questões no número 1 ou complemente no número 2.'
                  : generated.length > 0 || manualTypedCount > 0
                    ? 'Salve as questões pendentes e depois entregue.'
                    : 'Tudo salvo. Confira acima e entregue quando estiver pronta.'}
          </p>
          <div className="mt-4 flex flex-col gap-3 sm:flex-row">
            <button
              type="button"
              onClick={handleSaveAll}
              disabled={saving || (generated.length === 0 && manualTypedCount === 0)}
              className="btn-primary flex-1 justify-center px-6 py-4 text-lg"
            >
              {saving ? <Loader2 size={22} className="animate-spin" /> : <Save size={22} />}
              {saving && saveProgress
                ? `Salvando ${saveProgress.current}/${saveProgress.total}...`
                : generated.length > 0 || manualTypedCount > 0
                  ? `Salvar todas as questões (${generated.length + manualTypedCount} pendente${generated.length + manualTypedCount === 1 ? '' : 's'})`
                  : 'Todas as questões já estão salvas'}
            </button>
            <button
              type="button"
              onClick={handleDeliver}
              disabled={delivered || delivering || totalInExam === 0}
              className="btn-secondary flex-1 justify-center border-2 border-teal-600 px-6 py-4 text-lg text-teal-800"
            >
              {delivering ? (
                <Loader2 size={22} className="animate-spin" />
              ) : (
                <CheckCircle2 size={22} />
              )}
              {delivered ? 'Já entregue' : 'Entregar avaliação'}
            </button>
          </div>
          {!delivered && totalInExam > 0 && (totalInExam < questionItems.length || compositionMismatch) && (
            <p className="mt-3 text-sm text-amber-700">
              Entregar incompleta ou com composição diferente pede uma confirmação com os números antes —
              nada é entregue sem você confirmar.
            </p>
          )}
        </div>
      )}

      {/* Próximo passo: sempre visível, grudado no rodapé da tela */}
      {renderNextStepBar()}
    </div>
  );
}
