import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/context/AuthContext';
import type { Institution, InstitutionalHeader } from '@/types/database';
import {
  AlertCircle,
  Building2,
  CheckCircle2,
  Eye,
  Image,
  Loader2,
  Pencil,
  Plus,
  Star,
  Trash2,
  X,
} from 'lucide-react';

const COMMON_FIELDS = [
  'Nome',
  'Matrícula',
  'Turma',
  'Data',
  'Disciplina',
  'Curso',
  'Semestre',
  'Nota',
  'Professor(a)',
];

const DEFAULT_FIELDS = ['Nome', 'Matrícula', 'Turma', 'Data', 'Nota'];

type FormState = {
  institutionId: string;
  logoUrl: string;
  headerText: string;
  fields: string[];
  isDefault: boolean;
};

const emptyForm: FormState = {
  institutionId: '',
  logoUrl: '',
  headerText: '',
  fields: [...DEFAULT_FIELDS],
  isDefault: false,
};

function fieldLabel(field: string): string {
  if (field === 'Nome') return 'Nome do aluno(a):';
  return `${field}:`;
}

function institutionName(
  header: InstitutionalHeader,
  institutions: Institution[],
): string {
  const inst = institutions.find((i) => i.id === header.institution_id);
  return inst ? inst.name : 'Sem instituição vinculada';
}

export function InstitutionHeaderPage() {
  const { user } = useAuth();
  const [headers, setHeaders] = useState<InstitutionalHeader[]>([]);
  const [institutions, setInstitutions] = useState<Institution[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [customField, setCustomField] = useState('');
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    const [headersRes, institutionsRes] = await Promise.all([
      supabase
        .from('institutional_headers')
        .select('*')
        .order('is_default', { ascending: false })
        .order('created_at', { ascending: false }),
      supabase.from('institutions').select('*').order('name'),
    ]);
    if (headersRes.error) {
      setError(headersRes.error.message);
    } else {
      setHeaders((headersRes.data as InstitutionalHeader[]) ?? []);
    }
    if (!institutionsRes.error) {
      setInstitutions((institutionsRes.data as Institution[]) ?? []);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const defaultHeader = useMemo(
    () => headers.find((h) => h.is_default) ?? null,
    [headers],
  );

  // Pré-visualização: mostra o formulário em edição; senão, o cabeçalho padrão.
  const preview = useMemo(() => {
    if (!formOpen) return defaultHeader;
    return {
      institution_id: form.institutionId || null,
      logo_url: form.logoUrl.trim() || null,
      header_text: form.headerText.trim() || null,
      identification_fields: form.fields,
      is_default: form.isDefault,
    } as InstitutionalHeader;
  }, [formOpen, form, defaultHeader]);

  const previewInstitution = useMemo(() => {
    if (!preview?.institution_id) return null;
    return institutions.find((i) => i.id === preview.institution_id) ?? null;
  }, [preview, institutions]);

  function openCreate() {
    setEditingId(null);
    setForm({ ...emptyForm, isDefault: headers.length === 0 });
    setCustomField('');
    setFormOpen(true);
    setSuccess(null);
    setError(null);
  }

  function openEdit(header: InstitutionalHeader) {
    setEditingId(header.id);
    setForm({
      institutionId: header.institution_id ?? '',
      logoUrl: header.logo_url ?? '',
      headerText: header.header_text ?? '',
      fields:
        header.identification_fields && header.identification_fields.length > 0
          ? header.identification_fields
          : [...DEFAULT_FIELDS],
      isDefault: header.is_default,
    });
    setCustomField('');
    setFormOpen(true);
    setSuccess(null);
    setError(null);
  }

  function toggleField(field: string) {
    setForm((prev) => ({
      ...prev,
      fields: prev.fields.includes(field)
        ? prev.fields.filter((f) => f !== field)
        : [...prev.fields, field],
    }));
  }

  function addCustomField() {
    const value = customField.trim();
    if (!value || form.fields.includes(value)) return;
    setForm((prev) => ({ ...prev, fields: [...prev.fields, value] }));
    setCustomField('');
  }

  async function unsetOtherDefaults(exceptId: string | null) {
    if (!user) return;
    const query = supabase
      .from('institutional_headers')
      .update({ is_default: false })
      .eq('user_id', user.id)
      .eq('is_default', true);
    if (exceptId) query.neq('id', exceptId);
    await query;
  }

  async function handleSave() {
    if (!user) return;
    if (!form.headerText.trim() && !form.institutionId) {
      setError('Informe o texto do cabeçalho ou escolha uma instituição.');
      return;
    }
    setSaving(true);
    setError(null);
    setSuccess(null);

    const payload = {
      institution_id: form.institutionId || null,
      logo_url: form.logoUrl.trim() || null,
      header_text: form.headerText.trim() || null,
      identification_fields: form.fields,
      is_default: form.isDefault,
      user_id: user.id,
    };

    if (form.isDefault) {
      await unsetOtherDefaults(editingId);
    }

    if (editingId) {
      const { error: updateError } = await supabase
        .from('institutional_headers')
        .update(payload)
        .eq('id', editingId);
      if (updateError) {
        setError(updateError.message);
        setSaving(false);
        return;
      }
      setSuccess('Cabeçalho atualizado com sucesso.');
    } else {
      const { error: insertError } = await supabase
        .from('institutional_headers')
        .insert(payload);
      if (insertError) {
        setError(insertError.message);
        setSaving(false);
        return;
      }
      setSuccess('Cabeçalho criado com sucesso.');
    }

    setSaving(false);
    setFormOpen(false);
    setEditingId(null);
    await loadAll();
  }

  async function handleSetDefault(header: InstitutionalHeader) {
    await unsetOtherDefaults(header.id);
    const { error: updateError } = await supabase
      .from('institutional_headers')
      .update({ is_default: true })
      .eq('id', header.id);
    if (updateError) {
      setError(updateError.message);
      return;
    }
    setSuccess(`"${institutionName(header, institutions)}" definido como padrão.`);
    await loadAll();
  }

  async function handleDelete(header: InstitutionalHeader) {
    if (
      !window.confirm(
        `Excluir o cabeçalho "${institutionName(header, institutions)}"? Esta ação não pode ser desfeita.`,
      )
    ) {
      return;
    }
    setDeletingId(header.id);
    const { error: deleteError } = await supabase
      .from('institutional_headers')
      .delete()
      .eq('id', header.id);
    setDeletingId(null);
    if (deleteError) {
      setError(deleteError.message);
      return;
    }
    setSuccess('Cabeçalho excluído.');
    await loadAll();
  }

  const previewFields = preview?.identification_fields ?? [];
  const previewName =
    preview?.header_text?.trim() ||
    previewInstitution?.name ||
    'Instituição de Ensino';
  const previewSub =
    previewInstitution?.acronym ?? previewInstitution?.address ?? 'Odontologia';

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br from-teal-500 to-teal-700 text-white shadow-sm">
            <Building2 size={24} />
          </div>
          <div>
            <h1 className="font-display text-xl font-bold text-navy-900 sm:text-2xl">
              Cabeçalho institucional
            </h1>
            <p className="text-sm text-navy-500">
              Personalização do cabeçalho das avaliações com logo e textos.
            </p>
          </div>
        </div>
        {!formOpen && (
          <button onClick={openCreate} className="btn-primary">
            <Plus size={18} />
            Novo cabeçalho
          </button>
        )}
      </div>

      {error && (
        <div className="card flex items-start gap-3 border-red-200 bg-red-50 p-4 text-sm text-red-700">
          <AlertCircle size={18} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {success && (
        <div className="card flex items-start gap-3 border-teal-200 bg-teal-50 p-4 text-sm text-teal-800">
          <CheckCircle2 size={18} className="mt-0.5 shrink-0" />
          <span>{success}</span>
        </div>
      )}

      {/* Pré-visualização */}
      <div className="card p-5">
        <div className="mb-4 flex items-center gap-2">
          <Eye size={20} className="text-teal-600" />
          <h2 className="font-semibold text-navy-900">Pré-visualização</h2>
          {preview && (
            <span className="badge bg-teal-50 text-teal-700">
              {formOpen
                ? 'Editando'
                : preview.is_default
                  ? 'Cabeçalho padrão'
                  : 'Cabeçalho selecionado'}
            </span>
          )}
        </div>
        {preview ? (
          <div className="pdf-preview-container">
            <div className="pdf-document" style={{ minHeight: 'auto' }}>
              <div className="pdf-header">
                <div className="pdf-institution-box">
                  {preview.logo_url && (
                    <img
                      src={preview.logo_url}
                      alt="Logotipo da instituição"
                      style={{ maxHeight: 48, maxWidth: 140, objectFit: 'contain', marginBottom: 6 }}
                      onError={(e) => {
                        (e.target as HTMLImageElement).style.display = 'none';
                      }}
                    />
                  )}
                  <div className="pdf-institution-name">{previewName}</div>
                  <div className="pdf-institution-sub">{previewSub}</div>
                </div>
                <div className="pdf-exam-title">
                  <h1>Nome da avaliação</h1>
                  <p>Disciplina: Odontologia</p>
                  <p>Professor(a): Nome do professor</p>
                </div>
              </div>
              <div className="pdf-student-info">
                {previewFields.length === 0 && (
                  <p className="text-sm text-navy-500">
                    Nenhum campo de identificação selecionado.
                  </p>
                )}
                {previewFields.map((field) => (
                  <div key={field} className="pdf-field-line">
                    <span className="pdf-field-label">{fieldLabel(field)}</span>
                    <span className="pdf-field-fill" />
                  </div>
                ))}
              </div>
              <p className="text-xs text-navy-400">
                É assim que o cabeçalho aparece no topo da prova e do gabarito em PDF.
              </p>
            </div>
          </div>
        ) : (
          <p className="text-sm text-navy-500">
            Nenhum cabeçalho cadastrado ainda. Crie um cabeçalho e marque-o como padrão
            para que ele apareça nas provas geradas em PDF.
          </p>
        )}
      </div>

      {/* Formulário */}
      {formOpen && (
        <div className="card p-5">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="font-semibold text-navy-900">
              {editingId ? 'Editar cabeçalho' : 'Novo cabeçalho'}
            </h2>
            <button
              onClick={() => setFormOpen(false)}
              className="rounded-lg p-1.5 text-navy-400 hover:bg-navy-100 hover:text-navy-700"
              title="Fechar"
            >
              <X size={18} />
            </button>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="label-field" htmlFor="header-institution">
                Instituição
              </label>
              <select
                id="header-institution"
                value={form.institutionId}
                onChange={(e) => setForm({ ...form, institutionId: e.target.value })}
                className="input-field"
              >
                <option value="">Sem instituição específica</option>
                {institutions.map((inst) => (
                  <option key={inst.id} value={inst.id}>
                    {inst.name}
                    {inst.acronym ? ` (${inst.acronym})` : ''}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-xs text-navy-400">
                As instituições são cadastradas em Avaliações e Configurações.
              </p>
            </div>
            <div>
              <label className="label-field" htmlFor="header-logo">
                URL do logotipo
              </label>
              <input
                id="header-logo"
                value={form.logoUrl}
                onChange={(e) => setForm({ ...form, logoUrl: e.target.value })}
                className="input-field"
                placeholder="https://exemplo.com/logo.png"
                type="url"
              />
              <p className="mt-1 text-xs text-navy-400">
                Por enquanto, o logotipo é informado por URL. A importação de arquivo
                ainda não está disponível.
              </p>
            </div>
          </div>

          <div className="mt-4">
            <label className="label-field" htmlFor="header-text">
              Texto do cabeçalho
            </label>
            <input
              id="header-text"
              value={form.headerText}
              onChange={(e) => setForm({ ...form, headerText: e.target.value })}
              className="input-field"
              placeholder="Ex: Universidade Federal de Odontologia"
            />
          </div>

          <div className="mt-4">
            <span className="label-field">Campos de identificação do aluno</span>
            <div className="flex flex-wrap gap-2">
              {COMMON_FIELDS.map((field) => {
                const active = form.fields.includes(field);
                return (
                  <button
                    key={field}
                    type="button"
                    onClick={() => toggleField(field)}
                    className={`rounded-full border px-3 py-1.5 text-sm font-medium transition-colors ${
                      active
                        ? 'border-teal-600 bg-teal-600 text-white'
                        : 'border-navy-200 bg-white text-navy-700 hover:border-teal-400'
                    }`}
                  >
                    {field}
                  </button>
                );
              })}
            </div>
            <div className="mt-3 flex gap-2">
              <input
                value={customField}
                onChange={(e) => setCustomField(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && addCustomField()}
                className="input-field flex-1"
                placeholder="Outro campo (Ex: Curso)"
              />
              <button type="button" onClick={addCustomField} className="btn-secondary">
                <Plus size={18} />
                Adicionar
              </button>
            </div>
            {form.fields.filter((f) => !COMMON_FIELDS.includes(f)).length > 0 && (
              <div className="mt-2 flex flex-wrap gap-2">
                {form.fields
                  .filter((f) => !COMMON_FIELDS.includes(f))
                  .map((field) => (
                    <span
                      key={field}
                      className="badge bg-navy-100 text-navy-700"
                    >
                      {field}
                      <button
                        type="button"
                        onClick={() => toggleField(field)}
                        className="ml-1 text-navy-400 hover:text-red-600"
                        title={`Remover ${field}`}
                      >
                        <X size={12} />
                      </button>
                    </span>
                  ))}
              </div>
            )}
          </div>

          <label className="mt-4 flex cursor-pointer items-center gap-2 text-sm font-medium text-navy-700">
            <input
              type="checkbox"
              checked={form.isDefault}
              onChange={(e) => setForm({ ...form, isDefault: e.target.checked })}
              className="h-4 w-4 accent-teal-600"
            />
            Usar como cabeçalho padrão nas provas em PDF
          </label>

          <div className="mt-5 flex gap-3">
            <button onClick={handleSave} disabled={saving} className="btn-primary">
              {saving ? (
                <Loader2 size={18} className="animate-spin" />
              ) : (
                <CheckCircle2 size={18} />
              )}
              Salvar cabeçalho
            </button>
            <button
              onClick={() => setFormOpen(false)}
              disabled={saving}
              className="btn-secondary"
            >
              Cancelar
            </button>
          </div>
        </div>
      )}

      {/* Lista */}
      {loading ? (
        <div className="flex justify-center py-12">
          <Loader2 size={28} className="animate-spin text-teal-600" />
        </div>
      ) : headers.length === 0 ? (
        <div className="card p-8 text-center">
          <Image size={40} className="mx-auto text-navy-200" />
          <p className="mt-3 text-sm text-navy-500">
            Nenhum cabeçalho cadastrado ainda.
          </p>
          <button onClick={openCreate} className="btn-primary mt-4">
            <Plus size={18} />
            Criar primeiro cabeçalho
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {headers.map((header) => (
            <div key={header.id} className="card p-5">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  {header.logo_url ? (
                    <img
                      src={header.logo_url}
                      alt="Logotipo"
                      className="h-11 w-11 shrink-0 rounded-lg border border-navy-100 object-contain bg-white p-1"
                      onError={(e) => {
                        (e.target as HTMLImageElement).style.display = 'none';
                      }}
                    />
                  ) : (
                    <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-navy-100 text-navy-700">
                      <Building2 size={20} />
                    </div>
                  )}
                  <div>
                    <p className="font-semibold text-navy-900">
                      {header.header_text?.trim() ||
                        institutionName(header, institutions)}
                    </p>
                    <p className="text-sm text-navy-500">
                      {institutionName(header, institutions)}
                    </p>
                  </div>
                </div>
                {header.is_default && (
                  <span className="badge bg-amber-50 text-amber-700">
                    <Star size={12} />
                    Padrão
                  </span>
                )}
              </div>

              <div className="mt-4 flex flex-wrap gap-1.5">
                {(header.identification_fields ?? []).map((field) => (
                  <span key={field} className="badge bg-navy-100 text-navy-700">
                    {field}
                  </span>
                ))}
                {(header.identification_fields ?? []).length === 0 && (
                  <span className="text-sm text-navy-400">
                    Sem campos de identificação.
                  </span>
                )}
              </div>

              <div className="mt-4 flex flex-wrap gap-2 border-t border-navy-100 pt-4">
                {!header.is_default && (
                  <button
                    onClick={() => handleSetDefault(header)}
                    className="btn-secondary"
                  >
                    <Star size={16} />
                    Tornar padrão
                  </button>
                )}
                <button onClick={() => openEdit(header)} className="btn-secondary">
                  <Pencil size={16} />
                  Editar
                </button>
                <button
                  onClick={() => handleDelete(header)}
                  disabled={deletingId === header.id}
                  className="btn-secondary text-red-600 hover:bg-red-50"
                >
                  {deletingId === header.id ? (
                    <Loader2 size={16} className="animate-spin" />
                  ) : (
                    <Trash2 size={16} />
                  )}
                  Excluir
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <p className="text-xs text-navy-400">
        Os cabeçalhos são visíveis apenas para você, professor(a). O cabeçalho
        padrão é usado automaticamente no topo das provas e dos gabaritos em PDF;
        sem um padrão, o PDF usa o cabeçalho simples atual.
      </p>
    </div>
  );
}
