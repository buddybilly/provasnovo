import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { Users, Plus, Loader2, Trash2 } from 'lucide-react';
import type { Student, ClassRoom } from '@/types/database';

export function StudentsPage() {
  const [students, setStudents] = useState<Student[]>([]);
  const [classes, setClasses] = useState<ClassRoom[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ name: '', email: '', registration: '', class_id: '' });

  useEffect(() => {
    loadStudents();
    supabase.from('classes').select('*').order('name').then(({ data }) => {
      if (data) setClasses(data as ClassRoom[]);
    });
  }, []);

  async function loadStudents() {
    setLoading(true);
    const { data } = await supabase.from('students').select('*').order('name');
    setStudents(data as Student[] ?? []);
    setLoading(false);
  }

  async function handleAdd() {
    if (!form.name.trim() || !form.class_id) return;
    const { data } = await supabase
      .from('students')
      .insert({
        name: form.name.trim(),
        email: form.email || null,
        registration: form.registration || null,
        class_id: form.class_id,
      })
      .select()
      .maybeSingle();
    if (data) {
      setForm({ name: '', email: '', registration: '', class_id: '' });
      setShowForm(false);
      await loadStudents();
    }
  }

  async function handleDelete(id: string) {
    await supabase.from('students').delete().eq('id', id);
    await loadStudents();
  }

  const className = (id: string) => classes.find((c) => c.id === id)?.name ?? '—';

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br from-teal-500 to-teal-700 text-white shadow-sm">
            <Users size={24} />
          </div>
          <div>
            <h1 className="font-display text-xl font-bold text-navy-900 sm:text-2xl">Alunos</h1>
            <p className="text-sm text-navy-500">Alunos vinculados às turmas.</p>
          </div>
        </div>
        <button onClick={() => setShowForm(!showForm)} className="btn-primary">
          <Plus size={18} />
          Novo aluno
        </button>
      </div>

      {showForm && (
        <div className="card p-5 animate-fade-in">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="label-field">Nome *</label>
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="input-field" />
            </div>
            <div>
              <label className="label-field">E-mail</label>
              <input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} className="input-field" />
            </div>
            <div>
              <label className="label-field">Matrícula</label>
              <input value={form.registration} onChange={(e) => setForm({ ...form, registration: e.target.value })} className="input-field" />
            </div>
            <div>
              <label className="label-field">Turma *</label>
              <select value={form.class_id} onChange={(e) => setForm({ ...form, class_id: e.target.value })} className="input-field">
                <option value="">Selecione...</option>
                {classes.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>
          </div>
          <div className="mt-4 flex justify-end gap-3">
            <button onClick={() => setShowForm(false)} className="btn-secondary">Cancelar</button>
            <button onClick={handleAdd} className="btn-primary">Salvar</button>
          </div>
        </div>
      )}

      {loading ? (
        <div className="flex justify-center py-12">
          <Loader2 size={28} className="animate-spin text-teal-600" />
        </div>
      ) : students.length === 0 ? (
        <div className="card p-12 text-center">
          <Users size={40} className="mx-auto text-navy-200" />
          <p className="mt-3 text-sm text-navy-500">Nenhum aluno cadastrado.</p>
        </div>
      ) : (
        <div className="card overflow-hidden">
          <table className="w-full text-sm">
            <thead className="border-b border-navy-100 bg-navy-50 text-left text-navy-600">
              <tr>
                <th className="px-4 py-3 font-semibold">Nome</th>
                <th className="px-4 py-3 font-semibold">Matrícula</th>
                <th className="hidden px-4 py-3 font-semibold sm:table-cell">E-mail</th>
                <th className="px-4 py-3 font-semibold">Turma</th>
                <th className="px-4 py-3"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-navy-50">
              {students.map((s) => (
                <tr key={s.id} className="hover:bg-navy-50/50">
                  <td className="px-4 py-3 font-medium text-navy-900">{s.name}</td>
                  <td className="px-4 py-3 text-navy-600">{s.registration ?? '—'}</td>
                  <td className="hidden px-4 py-3 text-navy-600 sm:table-cell">{s.email ?? '—'}</td>
                  <td className="px-4 py-3 text-navy-600">{className(s.class_id)}</td>
                  <td className="px-4 py-3 text-right">
                    <button onClick={() => handleDelete(s.id)} className="rounded-lg p-1.5 text-navy-400 hover:bg-red-50 hover:text-red-600">
                      <Trash2 size={16} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
