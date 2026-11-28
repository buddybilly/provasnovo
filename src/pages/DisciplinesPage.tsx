import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { Layers, Plus, Trash2, Loader2 } from 'lucide-react';
import type { Discipline } from '@/types/database';

export function DisciplinesPage() {
  const [disciplines, setDisciplines] = useState<Discipline[]>([]);
  const [loading, setLoading] = useState(true);
  const [newName, setNewName] = useState('');
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    loadDisciplines();
  }, []);

  async function loadDisciplines() {
    setLoading(true);
    const { data } = await supabase.from('disciplines').select('*').order('name');
    setDisciplines(data as Discipline[] ?? []);
    setLoading(false);
  }

  async function handleAdd() {
    if (!newName.trim()) return;
    setAdding(true);
    const { data } = await supabase
      .from('disciplines')
      .insert({ name: newName.trim() })
      .select()
      .maybeSingle();
    if (data) {
      setNewName('');
      await loadDisciplines();
    }
    setAdding(false);
  }

  async function handleDelete(id: string, userId: string | null) {
    if (userId === null) return;
    await supabase.from('disciplines').delete().eq('id', id);
    await loadDisciplines();
  }

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex items-center gap-3">
        <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br from-teal-500 to-teal-700 text-white shadow-sm">
          <Layers size={24} />
        </div>
        <div>
          <h1 className="font-display text-xl font-bold text-navy-900 sm:text-2xl">Disciplinas</h1>
          <p className="text-sm text-navy-500">22 disciplinas padrão de Odontologia e personalizadas.</p>
        </div>
      </div>

      <div className="card p-4">
        <div className="flex flex-col gap-3 sm:flex-row">
          <input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleAdd()}
            className="input-field flex-1"
            placeholder="Nome da nova disciplina..."
          />
          <button onClick={handleAdd} disabled={adding} className="btn-primary">
            {adding ? <Loader2 size={18} className="animate-spin" /> : <Plus size={18} />}
            Adicionar
          </button>
        </div>
      </div>

      {loading ? (
        <div className="flex justify-center py-12">
          <Loader2 size={28} className="animate-spin text-teal-600" />
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {disciplines.map((d) => (
            <div key={d.id} className="card-hover p-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-navy-100 text-navy-700">
                    <Layers size={18} />
                  </div>
                  <span className="font-medium text-navy-900">{d.name}</span>
                </div>
                <div className="flex items-center gap-2">
                  {d.user_id === null ? (
                    <span className="badge bg-teal-50 text-teal-700">Padrão</span>
                  ) : (
                    <button
                      onClick={() => handleDelete(d.id, d.user_id)}
                      className="rounded-lg p-1.5 text-navy-400 hover:bg-red-50 hover:text-red-600"
                    >
                      <Trash2 size={16} />
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
