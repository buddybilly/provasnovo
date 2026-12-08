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
} from 'lucide-react';
import type { QuestionItem, GeneratedQuestion, Question, Alternative } from '@/types/database';
import { loadSettings, saveSettings, PROVIDER_LABELS, type AiProvider } from '@/lib/settings';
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

type GenerationMode = 'ia' | 'manual';

type ManualDiscursive = {
  key: string;
  index: number;
  content: string;
  expected_answer: string;
  correction_criteria: string;
  difficulty: 'facil' | 'intermediaria' | 'avancada';
  score: string;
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

type SavedQuestion = Question & { alternatives?: Alternative[] };

const difficultyLabels: Record<string, string> = {
  facil: 'Fácil',
  intermediaria: 'Média',
  avancada: 'Difícil',
};

const difficultyOrder: Record<string, number> = {
  facil: 0,
  intermediaria: 1,
  avancada: 2,
};

const typeOrder: Record<string, number> = {
  objetiva: 0,
  discursiva: 1,
};

const BATCH_SIZE = 3;

function normalizeQuestion(raw: Record<string, unknown>, expectedItem?: QuestionItem): GeneratedQuestion {
  const type = (raw.type as string) === 'discursiva' ? 'discursiva' : 'objetiva';
  const index = typeof raw.index === 'number' ? raw.index : expectedItem?.index ?? 0;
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

  async function handleDeliver() {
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
    setDelivered(true);
    setSuccess('Avaliação entregue. Já pode ser aplicada à turma.');
  }
  const [saving, setSaving] = useState(false);
  const [editingIdx, setEditingIdx] = useState<number | null>(null);
  const [editContent, setEditContent] = useState('');
  const [editAlternatives, setEditAlternatives] = useState<{ label: string; text: string; is_correct: boolean }[]>([]);
  const [editJustification, setEditJustification] = useState('');
  const [editExpectedAnswer, setEditExpectedAnswer] = useState('');
  const [editCriteria, setEditCriteria] = useState('');
  const [batchProgress, setBatchProgress] = useState<BatchProgress>({ current: 0, total: 0, phase: 'idle' });
  const [partialError, setPartialError] = useState<string | null>(null);
  const [provider, setProvider] = useState<AiProvider>(() => loadSettings().aiProvider);

  // Trocar o provedor aqui também salva a escolha, para não voltar ao padrão ao reabrir.
  const chooseProvider = (next: AiProvider) => {
    setProvider(next);
    saveSettings({ aiProvider: next });
  };
  const [saveProgress, setSaveProgress] = useState<{ current: number; total: number } | null>(null);

  // Modo de geração: "100% por IA" (padrão) ou "Discursivas do professor".
  const [generationMode, setGenerationMode] = useState<GenerationMode>('ia');
  const [manualDiscursive, setManualDiscursive] = useState<ManualDiscursive[]>([]);
  const [savingManual, setSavingManual] = useState(false);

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

  const sortedQuestionItems = useMemo(() => {
    return [...questionItems].sort((a, b) => {
      const typeDiff = (typeOrder[a.type] ?? 0) - (typeOrder[b.type] ?? 0);
      if (typeDiff !== 0) return typeDiff;
      return (difficultyOrder[a.difficulty] ?? 1) - (difficultyOrder[b.difficulty] ?? 1);
    });
  }, [questionItems]);

  const objectiveItems = useMemo(
    () => sortedQuestionItems.filter((i) => i.type === 'objetiva'),
    [sortedQuestionItems],
  );
  const discursiveItems = useMemo(
    () => sortedQuestionItems.filter((i) => i.type === 'discursiva'),
    [sortedQuestionItems],
  );
  /** Itens enviados à IA: no modo manual, só as objetivas. */
  const aiItems = generationMode === 'manual' ? objectiveItems : sortedQuestionItems;

  // Pré-preenche uma questão discursiva manual para cada item discursivo configurado.
  useEffect(() => {
    setManualDiscursive((prev) => {
      if (prev.length > 0) return prev;
      return discursiveItems.map((item) => ({
        key: `manual-${item.index}`,
        index: item.index,
        content: '',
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
          return;
        }
      } catch { /* ignora e tenta o localStorage */ }
      if (cancelled) return;
      try {
        const raw = localStorage.getItem(materialStorageKey);
        if (raw) {
          const parsed = JSON.parse(raw) as SourceMaterialFile[];
          if (Array.isArray(parsed) && parsed.length > 0) setMaterials(parsed);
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

      const legacyQuestions = (legacyData ?? []) as Question[];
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
    }));
    adjusted.sort((a, b) => (orderMap.get(a.id) ?? 0) - (orderMap.get(b.id) ?? 0));

    const withAlts = await loadAlternativesForQuestions(adjusted);
    setSavedQuestions(withAlts);
    setLoadingSaved(false);
  }, [examId]);

  useEffect(() => {
    loadSavedQuestions();
  }, [loadSavedQuestions]);

  const sortedGenerated = useMemo(() => {
    return [...generated].sort((a, b) => {
      const typeDiff = (typeOrder[a.type] ?? 0) - (typeOrder[b.type] ?? 0);
      if (typeDiff !== 0) return typeDiff;
      return (difficultyOrder[a.difficulty] ?? 1) - (difficultyOrder[b.difficulty] ?? 1);
    });
  }, [generated]);

  const sortedSaved = useMemo(() => {
    return [...savedQuestions].sort((a, b) => {
      const typeDiff = (typeOrder[a.question_type] ?? 0) - (typeOrder[b.question_type] ?? 0);
      if (typeDiff !== 0) return typeDiff;
      return (difficultyOrder[a.difficulty] ?? 1) - (difficultyOrder[b.difficulty] ?? 1);
    });
  }, [savedQuestions]);

  function createBatches(items: QuestionItem[]): QuestionItem[][] {
    const batches: QuestionItem[][] = [];
    for (let i = 0; i < items.length; i += BATCH_SIZE) {
      batches.push(items.slice(i, i + BATCH_SIZE));
    }
    return batches;
  }

  async function saveQuestionsToDB(questions: GeneratedQuestion[]): Promise<void> {
    const existingOrder = savedQuestions.length;
    const { data: { user } } = await supabase.auth.getUser();
    const userId = user?.id ?? '';

    for (let qi = 0; qi < questions.length; qi++) {
      const gq = questions[qi];
      setSaveProgress({ current: qi, total: questions.length });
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
    setSaveProgress({ current: questions.length, total: questions.length });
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
    setImported((prev) => prev?.filter((q) => q.index !== index) ?? null);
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
    setGenerated((prev) => [...prev, ...imported]);
    setImported(null);
    setImportWarnings([]);
    setImportExamFile(null);
    setImportGabaritoFile(null);
    setSuccess(`${imported.length} questão(ões) importada(s) do PDF. Revise abaixo e clique em "Salvar todas as questões".`);
  };

  const updateManual = (key: string, patch: Partial<ManualDiscursive>) => {
    setManualDiscursive((prev) => prev.map((m) => (m.key === key ? { ...m, ...patch } : m)));
  };

  const addManualDiscursive = () => {
    const nextIndex = Math.max(0, ...manualDiscursive.map((m) => m.index), ...sortedQuestionItems.map((i) => i.index)) + 1;
    const fallback = discursiveItems[0];
    setManualDiscursive((prev) => [
      ...prev,
      {
        key: `manual-extra-${Date.now()}`,
        index: nextIndex,
        content: '',
        expected_answer: '',
        correction_criteria: '',
        difficulty: 'intermediaria',
        score: fallback?.score ?? '1',
      },
    ]);
  };

  const deleteManualDiscursive = (key: string) => {
    setManualDiscursive((prev) => prev.filter((m) => m.key !== key));
  };

  /** Salva as discursivas manuais preenchidas exatamente como as geradas pela IA. */
  const handleSaveManual = async () => {
    const filled = manualDiscursive.filter((m) => m.content.trim());
    if (filled.length === 0) {
      setError('Preencha ao menos o enunciado de uma questão discursiva antes de salvar.');
      return;
    }
    const incomplete = filled.filter((m) => !m.expected_answer.trim());
    if (incomplete.length > 0) {
      setError('Preencha a resposta esperada de todas as questões discursivas que deseja salvar.');
      return;
    }
    setSavingManual(true);
    setError(null);
    setSuccess(null);
    try {
      const toSave: GeneratedQuestion[] = filled.map((m) => ({
        index: m.index,
        type: 'discursiva',
        content: m.content.trim(),
        expected_answer: m.expected_answer.trim(),
        correction_criteria: m.correction_criteria.trim(),
        difficulty: m.difficulty,
        score: m.score,
      } as GeneratedQuestion));
      await saveQuestionsToDB(toSave);
      setSuccess(`${toSave.length} questão(ões) discursiva(s) salva(s) com sucesso!`);
      setManualDiscursive((prev) =>
        prev.map((m) => (filled.some((f) => f.key === m.key) ? { ...m, content: '', expected_answer: '', correction_criteria: '' } : m)),
      );
      await loadSavedQuestions();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar questões discursivas');
    } finally {
      setSavingManual(false);
    }
  };

  const handleGenerate = async (e?: ReactMouseEvent) => {
    e?.preventDefault();
    e?.stopPropagation();
    setGenerating(true);
    setError(null);
    setPartialError(null);
    setSuccess(null);
    setGenerated([]);

    if (aiItems.length === 0) {
      setError(
        generationMode === 'manual'
          ? 'Nenhuma questão objetiva configurada. Preencha as questões discursivas abaixo ou volte para a configuração.'
          : 'Nenhuma questão configurada.',
      );
      setGenerating(false);
      return;
    }

    const batches = createBatches(aiItems);
    const totalBatches = batches.length;
    const allGenerated: GeneratedQuestion[] = [];
    // O material é distribuído entre os lotes: cada lote recebe um trecho
    // diferente do conteúdo, para que todos os arquivos sejam usados como
    // fonte das questões (antes, só os primeiros 12000 caracteres chegavam).
    const materialChunks = splitSourceMaterialForBatches(materialsRef.current, totalBatches);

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
            strictMaterial,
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
          setPartialError(`Lote ${batchIdx + 1} falhou: ${detail}. Questões anteriores foram mantidas.`);
          continue;
        }

        if (!data?.questions || !Array.isArray(data.questions)) {
          setPartialError(`Lote ${batchIdx + 1}: resposta inválida da IA.`);
          continue;
        }

        const batchQuestions = (data.questions as Record<string, unknown>[]).map((raw, i) => {
          const item = batch[i] ?? batch[batch.length - 1];
          return normalizeQuestion(raw, item);
        });
        allGenerated.push(...batchQuestions);
        setGenerated([...allGenerated]);
      }

      setBatchProgress({ current: 0, total: 0, phase: 'idle' });

      if (allGenerated.length === aiItems.length) {
        setSuccess(`${allGenerated.length} questões geradas em ${totalBatches} lote(s). Revise antes de salvar.`);
      } else if (allGenerated.length > 0) {
        setPartialError(
          `Geração parcial: ${allGenerated.length} de ${aiItems.length} questões geradas. Você pode salvar as geradas ou tentar novamente.`,
        );
      } else {
        setError('A IA não conseguiu gerar nenhuma questão. Tente novamente.');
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

  const handleSaveAll = async (e?: ReactMouseEvent) => {
    e?.preventDefault();
    setSaving(true);
    setError(null);
    setSuccess(null);

    try {
      const existingContents = savedQuestions.map((q) => q.content);
      const toSave = generated.filter((gq) => !existingContents.includes(gq.content));

      if (toSave.length === 0) {
        setSuccess('Todas as questões já estão salvas.');
        setGenerated([]);
        setSaving(false);
        return;
      }

      await saveQuestionsToDB(toSave);

      await supabase.from('exams').update({ status: 'aplicada' }).eq('id', examId);
      setSuccess(`${toSave.length} questão(ões) salva(s) com sucesso!`);
      setGenerated([]);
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
          ...(sourceMaterial ? { sourceMaterial } : {}),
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

      const newQ = normalizeQuestion(data.questions[0] as Record<string, unknown>, item);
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
    setGenerated((prev) => prev.filter((g) => g.index !== index));
  };

  const hasGenerated = generated.length > 0;
  const hasSaved = savedQuestions.length > 0;
  const totalBatches = Math.ceil(aiItems.length / BATCH_SIZE);
  const progressPercent = batchProgress.total > 0
    ? Math.round(((batchProgress.current - (batchProgress.phase === 'generating' ? 0.5 : 0)) / batchProgress.total) * 100)
    : 0;

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br from-teal-500 to-teal-700 text-white shadow-sm">
            <Sparkles size={24} />
          </div>
          <div>
            <h2 className="font-display text-xl font-bold text-navy-900 sm:text-2xl">
              Questões geradas por IA
            </h2>
            <p className="text-sm text-navy-500">
              {examName} — {questionItems.length} questão(ões) configurada(s)
            </p>
          </div>
        </div>

        <button type="button" onClick={onBack} className="btn-secondary">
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

      {/* Modo de geração */}
      <div className="card p-5">
        <h3 className="font-display text-base font-semibold text-navy-900">Como as questões serão criadas?</h3>
        <p className="mt-1 text-sm text-navy-500">
          Escolha o modo antes de gerar. O material de base, quando enviado, vale para os dois modos.
        </p>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <button
            type="button"
            onClick={() => setGenerationMode('ia')}
            disabled={generating}
            className={`rounded-xl border-2 p-4 text-left transition-colors ${
              generationMode === 'ia'
                ? 'border-teal-600 bg-teal-50/50'
                : 'border-navy-200 bg-white hover:border-navy-300'
            }`}
          >
            <div className="flex items-center gap-2">
              <Sparkles size={18} className="text-teal-600" />
              <span className="font-display font-semibold text-navy-900">100% por IA</span>
              {generationMode === 'ia' && <CheckCircle2 size={16} className="ml-auto text-teal-600" />}
            </div>
            <p className="mt-2 text-sm text-navy-600">
              A IA gera todas as questões: múltipla escolha e discursivas, conforme a configuração.
            </p>
          </button>
          <button
            type="button"
            onClick={() => setGenerationMode('manual')}
            disabled={generating}
            className={`rounded-xl border-2 p-4 text-left transition-colors ${
              generationMode === 'manual'
                ? 'border-teal-600 bg-teal-50/50'
                : 'border-navy-200 bg-white hover:border-navy-300'
            }`}
          >
            <div className="flex items-center gap-2">
              <PenLine size={18} className="text-teal-600" />
              <span className="font-display font-semibold text-navy-900">Discursivas do professor</span>
              {generationMode === 'manual' && <CheckCircle2 size={16} className="ml-auto text-teal-600" />}
            </div>
            <p className="mt-2 text-sm text-navy-600">
              Você escreve as questões discursivas. A IA gera apenas as de múltipla escolha.
            </p>
          </button>
        </div>
        {generationMode === 'manual' && discursiveItems.length === 0 && (
          <p className="mt-3 text-sm text-amber-700">
            Nenhuma questão discursiva foi configurada para esta avaliação. Volte para a configuração e
            aumente o número de discursivas, ou use o modo 100% por IA.
          </p>
        )}
      </div>

      {/* Material de base */}
      <div className="card p-5">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-teal-500 to-teal-700 text-white shadow-sm">
            <BookOpen size={20} />
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="font-display text-base font-semibold text-navy-900">Material de base (opcional)</h3>
            <p className="mt-1 text-sm text-navy-500">
              Envie apostilas, slides ou textos com o conteúdo específico da prova (PDF, PPTX, DOCX, TXT ou MD).
              A IA usará apenas esse material como fonte das questões, nos dois modos. O texto é extraído no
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
            Nenhum material enviado. Sem material, a IA gera as questões a partir do conhecimento geral da disciplina.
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
          </div>
        )}
      </div>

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

      {/* Discursivas do professor */}
      {generationMode === 'manual' && !generating && (
        <div className="card p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-teal-500 to-teal-700 text-white shadow-sm">
                <PenLine size={20} />
              </div>
              <div>
                <h3 className="font-display text-base font-semibold text-navy-900">
                  Questões discursivas do professor
                </h3>
                <p className="text-sm text-navy-500">
                  {manualDiscursive.filter((m) => m.content.trim()).length} de {manualDiscursive.length} preenchida(s).
                  Elas são salvas como as questões geradas pela IA.
                </p>
              </div>
            </div>
            <button type="button" onClick={addManualDiscursive} className="btn-secondary">
              <Plus size={16} />
              Adicionar discursiva
            </button>
          </div>

          {manualDiscursive.length === 0 ? (
            <p className="mt-4 text-sm text-navy-500">
              Nenhuma questão discursiva. Clique em “Adicionar discursiva” para criar uma.
            </p>
          ) : (
            <div className="mt-4 space-y-4">
              {manualDiscursive.map((m) => (
                <div key={m.key} className="space-y-3 rounded-xl border border-navy-100 bg-navy-50/40 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="badge bg-navy-900 text-white">Questão {m.index} — Discursiva</span>
                    <button
                      type="button"
                      onClick={() => deleteManualDiscursive(m.key)}
                      className="rounded-lg p-1.5 text-navy-400 transition-colors hover:bg-red-50 hover:text-red-600"
                      title="Excluir questão discursiva"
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
                      placeholder="Digite o enunciado da questão discursiva..."
                    />
                  </div>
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
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className="label-field">Nota</label>
                      <input
                        type="number"
                        min={0}
                        step="0.5"
                        value={m.score}
                        onChange={(e) => updateManual(m.key, { score: e.target.value })}
                        className="input-field"
                      />
                    </div>
                    <div>
                      <label className="label-field">Dificuldade</label>
                      <select
                        value={m.difficulty}
                        onChange={(e) => updateManual(m.key, { difficulty: e.target.value as ManualDiscursive['difficulty'] })}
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

          <div className="mt-4 flex justify-end">
            <button type="button" onClick={() => void handleSaveManual()} disabled={savingManual} className="btn-primary">
              {savingManual ? <Loader2 size={18} className="animate-spin" /> : <Save size={18} />}
              Salvar discursivas na avaliação
            </button>
          </div>
        </div>
      )}

      {!hasGenerated && !generating && (
        <div className="card p-8 text-center">
          <Sparkles size={40} className="mx-auto text-teal-500" />
          <h3 className="mt-3 font-display text-lg font-semibold text-navy-900">
            {generationMode === 'manual'
              ? 'Gerar apenas as questões de múltipla escolha'
              : 'Gerar questões com inteligência artificial'}
          </h3>
          <p className="mt-2 max-w-lg mx-auto text-sm text-navy-500">
            {generationMode === 'manual' ? (
              <>
                A IA criará {aiItems.length} questão(ões) objetiva(s) de Odontologia respeitando a disciplina,
                os conteúdos, a dificuldade e a pontuação que você configurou.
                As questões discursivas são as que você escreveu acima
                {materials.length > 0 ? ' e a IA usará o material de base enviado como fonte' : ''}.
              </>
            ) : (
              <>
                A IA criará {questionItems.length} questão(ões) de Odontologia respeitando a disciplina,
                os conteúdos, a dificuldade e a pontuação que você configurou.
                {materials.length > 0
                  ? ' O material de base enviado será usado como fonte das questões.'
                  : ''}
              </>
            )}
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
            <button type="button" onClick={handleGenerate} disabled={aiItems.length === 0} className="btn-primary mt-1">
              <Sparkles size={18} />
              Gerar {aiItems.length} questão(ões) {generationMode === 'manual' ? 'objetiva(s)' : ''} com {PROVIDER_LABELS[provider]}
            </button>
          </div>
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
            {generated.length} de {aiItems.length} questões geradas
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
                  <span className="truncate">Q{gq.index}: {gq.content.slice(0, 60)}...</span>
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
            <p className="text-sm text-navy-600">
              Revise as questões abaixo antes de salvar no banco de dados.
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
              <button type="button" onClick={handleGenerate} className="btn-secondary">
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
                        <span className="badge bg-navy-900 text-white">Questão {gq.index}</span>
                        <span className={`badge ${gq.type === 'objetiva' ? 'bg-blue-50 text-blue-700' : 'bg-teal-50 text-teal-700'}`}>
                          {gq.type === 'objetiva' ? 'Objetiva' : 'Discursiva'}
                        </span>
                        <span className="badge bg-navy-100 text-navy-700">
                          {difficultyLabels[gq.difficulty] ?? gq.difficulty}
                        </span>
                        <span className="badge bg-amber-50 text-amber-700">
                          {gq.score} ponto(s)
                        </span>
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
              {sortedSaved.map((q, i) => (
                <div key={q.id} className="card p-4">
                  <div className="mb-2 flex items-start justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="badge bg-navy-900 text-white">Questão {i + 1}</span>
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

      {hasSaved && !generating && (
        <div className="card border-teal-200 bg-teal-50/50 p-5">
          <h3 className="font-display text-base font-semibold text-navy-900">
            {delivered ? 'Avaliação entregue' : 'Validação concluída — pronta para entregar'}
          </h3>
          <p className="mt-1 text-sm text-navy-500">
            {savedQuestions.length} questão(ões) salva(s) e revisada(s).
            {delivered
              ? ' A avaliação foi entregue e já pode ser aplicada à turma.'
              : ' Confira as questões acima e entregue a avaliação quando estiver pronta.'}
          </p>
          {!delivered && (
            <button
              type="button"
              onClick={handleDeliver}
              disabled={delivering}
              className="btn-primary mt-4"
            >
              {delivering ? (
                <Loader2 size={18} className="animate-spin" />
              ) : (
                <CheckCircle2 size={18} />
              )}
              Entregar avaliação
            </button>
          )}
        </div>
      )}
    </div>
  );
}
