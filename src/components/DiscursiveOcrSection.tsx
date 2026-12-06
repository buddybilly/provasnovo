/**
 * DiscursiveOcrSection — reconhecimento das respostas discursivas escritas à mão.
 *
 * Depois que o cartão objetivo é salvo, o professor fotografa a resposta
 * escrita de cada questão discursiva (ela fica nas linhas da prova, não na
 * folha de respostas). O OCR (Tesseract.js, português, 100% no aparelho)
 * lê a escrita à mão e o professor revisa/corrige o texto antes de salvar.
 * O texto confirmado vai para `responses.discursive_answer`, e a correção
 * discursiva por IA passa a listar essas respostas.
 */

import { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Save,
  ScanText,
  RotateCcw,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { recognizeHandwriting, terminateOcrWorker } from '@/lib/handwriting-ocr';

export type DiscursiveOcrQuestion = {
  id: string;
  number: number;
  content: string;
  score: number;
};

type Props = {
  examId: string;
  studentId: string | null;
  questions: DiscursiveOcrQuestion[];
};

type ItemStatus = 'idle' | 'processing' | 'done' | 'error';

type ItemState = {
  text: string;
  status: ItemStatus;
  progress: number;
  error: string | null;
  photoUrl: string | null;
  responseId: string | null;
};

function emptyItem(): ItemState {
  return { text: '', status: 'idle', progress: 0, error: null, photoUrl: null, responseId: null };
}

export function DiscursiveOcrSection({ examId, studentId, questions }: Props) {
  const [items, setItems] = useState<Record<string, ItemState>>(() => {
    const initial: Record<string, ItemState> = {};
    for (const q of questions) initial[q.id] = emptyItem();
    return initial;
  });
  const [loadingExisting, setLoadingExisting] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [photoTargetId, setPhotoTargetId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;

  // Carrega respostas discursivas já registradas (reabrir a correção).
  useEffect(() => {
    let cancelled = false;
    const ids = questions.map((q) => q.id);
    const load = async () => {
      setLoadingExisting(true);
      let query = supabase
        .from('responses')
        .select('id, question_id, discursive_answer')
        .eq('exam_id', examId)
        .in('question_id', ids);
      query = studentId ? query.eq('student_id', studentId) : query.is('student_id', null);
      const { data } = await query;
      if (cancelled) return;
      if (data) {
        setItems((prev) => {
          const next = { ...prev };
          for (const row of data as Array<{ id: string; question_id: string; discursive_answer: string | null }>) {
            const text = (row.discursive_answer ?? '').trim();
            if (text) {
              next[row.question_id] = { ...emptyItem(), text, status: 'done', responseId: row.id };
            }
          }
          return next;
        });
      }
      setLoadingExisting(false);
    };
    void load();
    return () => {
      cancelled = true;
      void terminateOcrWorker();
    };
    // Carrega uma vez por avaliação/aluno.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [examId, studentId]);

  const setItem = (questionId: string, patch: Partial<ItemState>) => {
    setItems((prev) => ({ ...prev, [questionId]: { ...prev[questionId], ...patch } }));
  };

  const handlePhotoFile = async (file: File | null) => {
    const questionId = photoTargetId;
    if (!file || !questionId) return;
    const url = URL.createObjectURL(file);
    const prevUrl = itemsRef.current[questionId]?.photoUrl;
    if (prevUrl) URL.revokeObjectURL(prevUrl);
    setItem(questionId, { photoUrl: url, status: 'processing', progress: 0, error: null });
    try {
      const text = await recognizeHandwriting(url, (p) =>
        setItem(questionId, { progress: Math.round(p * 100) }),
      );
      if (text) {
        setItem(questionId, { text, status: 'done', progress: 100 });
      } else {
        setItem(questionId, {
          status: 'error',
          error: 'Não consegui ler nada nesta foto. Tente outra foto, com mais luz e a folha plana, ou digite a resposta abaixo.',
        });
      }
    } catch (err) {
      setItem(questionId, {
        status: 'error',
        error: err instanceof Error ? err.message : 'Falha no reconhecimento. Tente outra foto ou digite a resposta.',
      });
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setSaveError(null);
    setSaved(false);
    try {
      for (const q of questions) {
        const item = itemsRef.current[q.id];
        const text = (item?.text ?? '').trim();
        if (!text) continue;
        if (item?.responseId) {
          const { error } = await supabase
            .from('responses')
            .update({ discursive_answer: text })
            .eq('id', item.responseId);
          if (error) throw error;
        } else {
          const { data, error } = await supabase
            .from('responses')
            .insert({
              exam_id: examId,
              student_id: studentId,
              question_id: q.id,
              selected_label: null,
              discursive_answer: text,
              score: null,
              approved: false,
            })
            .select('id')
            .maybeSingle();
          if (error) throw error;
          const row = data as { id: string } | null;
          if (row) setItem(q.id, { responseId: row.id });
        }
      }
      setSaved(true);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Falha ao salvar as respostas discursivas.');
    } finally {
      setSaving(false);
    }
  };

  const filledCount = questions.filter((q) => (items[q.id]?.text ?? '').trim() !== '').length;

  return (
    <div className="card p-5">
      <h3 className="flex items-center gap-2 font-display text-base font-semibold text-navy-900">
        <ScanText size={18} className="text-teal-600" />
        Respostas discursivas — leitura da escrita à mão
      </h3>
      <p className="mt-1 text-sm text-navy-500">
        Fotografe a resposta escrita de cada questão discursiva (ela está nas linhas da prova).
        O celular lê a escrita à mão e mostra o texto para você revisar — o reconhecimento pode
        errar, então confira e corrija antes de salvar. A correção por IA usa o texto confirmado aqui.
      </p>

      {loadingExisting ? (
        <p className="mt-4 flex items-center gap-2 text-sm text-navy-500">
          <Loader2 size={16} className="animate-spin" /> Carregando respostas já registradas...
        </p>
      ) : (
        <div className="mt-4 space-y-4">
          {questions.map((q) => {
            const item = items[q.id] ?? emptyItem();
            return (
              <div key={q.id} className="rounded-lg border border-navy-100 bg-navy-50/50 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-medium text-navy-900">
                    Questão {q.number} — {q.score.toFixed(2).replace('.', ',')} pontos
                  </p>
                  <span className="text-xs text-navy-500">
                    {item.status === 'done' && item.text.trim() ? 'Texto pronto para revisar' : ''}
                  </span>
                </div>
                <p className="mt-1 line-clamp-2 text-xs text-navy-500" title={q.content}>
                  {q.content}
                </p>

                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={item.status === 'processing'}
                    onClick={() => {
                      setPhotoTargetId(q.id);
                      fileInputRef.current?.click();
                    }}
                  >
                    <Camera size={16} />
                    {item.photoUrl ? 'Fotografar novamente' : 'Fotografar resposta'}
                  </button>
                  {item.status === 'processing' && (
                    <span className="flex items-center gap-2 text-sm text-teal-700">
                      <Loader2 size={16} className="animate-spin" />
                      Lendo escrita à mão... {item.progress}%
                    </span>
                  )}
                  {item.status === 'done' && item.text.trim() && (
                    <span className="flex items-center gap-1 text-sm text-green-700">
                      <CheckCircle2 size={16} /> Texto lido — revise abaixo
                    </span>
                  )}
                </div>

                {item.photoUrl && (
                  <img
                    src={item.photoUrl}
                    alt={`Foto da resposta da questão ${q.number}`}
                    className="mt-3 max-h-48 w-auto rounded-lg border border-navy-100"
                  />
                )}

                {item.error && (
                  <p className="mt-2 flex items-start gap-1 text-sm text-red-600">
                    <AlertCircle size={16} className="mt-0.5 shrink-0" />
                    {item.error}
                  </p>
                )}

                <textarea
                  value={item.text}
                  onChange={(e) => {
                    setItem(q.id, { text: e.target.value, status: e.target.value.trim() ? 'done' : 'idle' });
                    setSaved(false);
                  }}
                  rows={4}
                  placeholder="O texto lido aparece aqui para revisão — ou digite a resposta escrita pelo aluno."
                  className="mt-3 w-full rounded-lg border border-navy-200 bg-white p-3 text-sm text-navy-800 placeholder:text-navy-300 focus:border-teal-500 focus:outline-none"
                />
              </div>
            );
          })}
        </div>
      )}

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => {
          void handlePhotoFile(e.target.files?.[0] ?? null);
          e.target.value = '';
        }}
      />

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => void handleSave()}
          disabled={saving || filledCount === 0}
          className="btn-primary"
        >
          {saving ? (
            <>
              <Loader2 size={16} className="animate-spin" /> Salvando...
            </>
          ) : (
            <>
              <Save size={16} />
              Salvar respostas discursivas ({filledCount} de {questions.length})
            </>
          )}
        </button>
        {saved && (
          <span className="flex items-center gap-1 text-sm text-green-700">
            <CheckCircle2 size={16} /> Salvo. As respostas já podem ser corrigidas pela IA.
          </span>
        )}
        {saveError && (
          <span className="flex items-center gap-1 text-sm text-red-600">
            <AlertCircle size={16} /> {saveError}
          </span>
        )}
      </div>
      <p className="mt-2 flex items-center gap-1 text-xs text-navy-400">
        <RotateCcw size={12} />
        Depois de salvar, abra Correção discursiva por IA para corrigir estas respostas.
      </p>
    </div>
  );
}
