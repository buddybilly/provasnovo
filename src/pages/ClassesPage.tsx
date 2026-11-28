import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { GraduationCap, Plus, Loader2, Trash2 } from 'lucide-react';
import type { ClassRoom } from '@/types/database';

export function ClassesPage() {
  const [classes, setClasses] = useState<ClassRoom[]>([]);
  const [loading, setLoading] = useState(true);
  const [newName, setNewName] = useState('');
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    loadClasses();
  }, []);

  async function loadClasses() {
    setLoading(true);
    const { data } = await supabase.from('classes').select('*').order('name');
    setClasses(data as ClassRoom[] ?? []);
    setLoading(false);
  }

  async function handleAdd() {
    if (!newName.trim()) return;
    setAdding(true);
    const { data } = await supabase
      .from('classes')
      .insert({ name: newName.trim() })
      .select()
      .maybeSingle();
    if (data) {
      setNewName('');
      await loadClasses();
    }
    setAdding(false);
  }

  async function handleDelete(id: string) {
    await supabase.from('classes').delete().eq('id', id);
    await loadClasses();
  }

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex items-center gap-3">
        <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br from-teal-500 to-teal-700 text-white shadow-sm">
          <GraduationCap size={24} />
        </div>
        <div>
          <h1 className="font-display text-xl font-bold text-navy-900 sm:text-2xl">Turmas</h1>
          <p className="text-sm text-navy-500">Gerencie as turmas vinculadas às suas avaliações.</p>
        </div>
      </div>

      <div className="card p-4">
        <div className="flex flex-col gap-3 sm:flex-row">
          <input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleAdd()}
            className="input-field flex-1"
            placeholder="Nome da turma (Ex: Odonto 2026.1)"
          />
          <button onClick={handleAdd} disabled={adding} className="btn-primary">
            {adding ? <Loader2 size={18} className="animate-spin" /> : <Plus size={18} />}
            Adicionar turma
          </button>
        </div>
      </div>

      {loading ? (
        <div className="flex justify-center py-12">
          <Loader2 size={28} className="animate-spin text-teal-600" />
        </div>
      ) : classes.length === 0 ? (
        <div className="card p-12 text-center">
          <GraduationCap size={40} className="mx-auto text-navy-200" />
          <p className="mt-3 text-sm text-navy-500">Nenhuma turma cadastrada.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {classes.map((c) => (
            <div key={c.id} className="card-hover p-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-navy-100 text-navy-700">
                    <GraduationCap size={18} />
                  </div>
                  <span className="font-medium text-navy-900">{c.name}</span>
                </div>
                <button
                  onClick={() => handleDelete(c.id)}
                  className="rounded-lg p-1.5 text-navy-400 hover:bg-red-50 hover:text-red-600"
                >
                  <Trash2 size={16} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
