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
    return localStorage.getItem(STORAGE_KEY) === 'oficial' ? 'oficial' : 'celular';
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
