/**
 * Formata uma data somente-dia ("YYYY-MM-DD") como DD/MM/AAAA.
 *
 * Não passa por `new Date(...)`: uma data sem hora é interpretada como
 * meia-noite UTC e, no fuso America/Sao_Paulo, voltaria um dia
 * (14/12 viraria 13/12). Aqui só rearranjamos a string.
 */
export function formatExamDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const [year, month, day] = value.split('-');
  if (!year || !month || !day) return null;
  return `${day.padStart(2, '0')}/${month.padStart(2, '0')}/${year}`;
}
