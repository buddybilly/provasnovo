import type { OmrSheetVariant } from '@/lib/omr-layout';

/**
 * Preferência da folha de respostas para IMPRIMIR (Central de PDFs e
 * preview do Dashboard).
 *
 * Regra do professor: imprimir sempre em modo otimizado para celular.
 * Por isso o padrão é 'celular'; o seletor continua existindo e a
 * escolha dele fica salva nesta chave.
 *
 * A chave é nova (v2) de propósito: a antiga ('omr_sheet_variant') era
 * gravada automaticamente ao abrir a tela com o padrão anterior
 * ('oficial'), mesmo sem ele tocar em nada — reaproveitá-la manteria a
 * folha oficial para sempre. Ignorar a chave antiga faz a regra nova
 * valer já na próxima impressão; se ele trocar para a oficial no
 * seletor, a escolha passa a ficar salva aqui.
 */
const STORAGE_KEY = 'omr_sheet_variant_v2';

export function loadSheetVariantPreference(): OmrSheetVariant {
  try {
    // 2026-12-14 (dia de exame): a folha oficial, sem a moldura grossa
      // de 2,2mm, não é lida pela câmera e gerou leituras erradas.
      // A v3.1 celular é a ÚNICA folha de impressão — preferência salva
      // 'oficial' é ignorada para nunca imprimir sem a borda grossa.
      return 'celular';
  } catch {
    return 'celular';
  }
}

export function saveSheetVariantPreference(variant: OmrSheetVariant): void {
  try {
    localStorage.setItem(STORAGE_KEY, variant);
  } catch {
    // Armazenamento indisponível — a escolha vale só nesta sessão.
  }
}
