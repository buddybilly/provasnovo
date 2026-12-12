/**
 * OMR Layouts — geometria das folhas de respostas (gabarito)
 *
 * Tabela única de geometria usada pelo gerador de testes
 * (omr-test-generator.ts) e pelo processador principal (omr-processor.ts).
 * O worker do celular (public/omr-worker.js) tem uma cópia em JS — manter
 * os três sincronizados; o harness valida o acordo entre eles.
 *
 * Variantes:
 * - 'oficial' (v2.0): folha institucional — NÃO alterar a geometria. As
 *   medidas foram tomadas do modelo oficial da instituição.
 * - 'celular' (v3.0): folha otimizada para leitura pelo celular. Mesmas 20
 *   questões A–E, mesmo QR (mesma posição absoluta), uma página A4.
 *   O que muda e por quê (cada ganho é de leitura por foto de celular):
 *   - Bolhas 9mm (era 7mm) com contorno 2,5px: alvo maior → a amostra
 *     central do leitor (0,7R) fica mais longe da borda da bolha, então
 *     um erro de 1–2mm na correção de perspectiva não tira a marca da
 *     amostra; o contorno mais grosso sobrevive a foto desfocada.
 *   - Linhas de 13mm (era 10mm) e passo de 14mm entre alternativas (era
 *     12,8mm): mais espaço entre bolhas vizinhas → o anel de fundo
 *     (1,3R–2,0R) de uma bolha não alcança a marca da vizinha, e o
 *     borrão de uma questão não contamina a de baixo.
 *   - Marcadores de canto maiores: L de 14mm (era 10mm) com traço de
 *     4px (era 3px). O centro do quadrado do marcador continua a 13mm
 *     (X) / 14mm (Y) da borda da folha — o mesmo que na oficial — então
 *     a correção de perspectiva (offsets 13/14mm) NÃO muda. O marcador
 *     maior fragmenta menos em foto tremida/desfocada e é preferido ao
 *     padrão do QR (5mm) na disputa pelo canto superior direito.
 *   - Preto/branco puro, sem cinza: bordas das tabelas #000 (era #444),
 *     cabeçalho sem fundo cinza (#eef1f4), textos #000. Tons de cinza
 *     viram "quase-marca" no limiar adaptativo (mediana − 50) de foto
 *     escura; com preto puro, o fundo fica limpo e a marca se destaca.
 *   - Números das questões 16px negrito (era 13px) e letras A–E 14px:
 *     o dígito invade menos o anel de fundo da bolha vizinha e continua
 *     legível na foto.
 *   - Moldura de enquadramento (borda preta de 3px a 11mm da borda da
 *     folha): dá ao professor um retângulo de alto contraste para
 *     alinhar na guia da leitura ao vivo. Fica longe das bolhas (anel
 *     de fundo das bolhas da borda termina a >19mm dela) e não toca os
 *     marcadores de canto (folga de ~1–3mm), então não atrapalha a
 *     detecção de cantos nem a leitura.
 *   - Margens laterais 12mm (era 17,9mm) e cabeçalho compactado (74mm,
 *     era 104mm): o espaço ganho paga as bolhas e linhas maiores sem
 *     estourar a página A4. O QR mantém topo a 22mm e borda direita a
 *     17,9mm da folha; desde 2026-12-12 ele é maior (34mm, payload
 *     curto de 25 módulos) para a leitura ao vivo resolver.
 *   - 2 colunas × 10 linhas (não 1 coluna × 20): 1 coluna precisaria
 *     de ~13mm × 20 = 260mm só de grade — não cabe em A4 com cabeçalho.
 *     2 colunas mantêm a grade em 139mm e a folha inteira em ~265mm.
 */

export type OmrSheetVariant = 'oficial' | 'celular';

/** 'auto' deixa o leitor decidir pela versão do QR, com tentativa dupla. */
export type OmrVariantMode = OmrSheetVariant | 'auto';

export type OmrLayout = {
  /** Versão do cartão no QR (payload curto OP3:/OP2: — ver exam-qr.ts). */
  version: string;
  /** Margem lateral da folha (mm). */
  padLeftMm: number;
  /** Topo da grade (tabelas) a partir do topo da página (mm). */
  tableTopMm: number;
  /** Altura da linha de cabeçalho A–E (mm). */
  headerHeightMm: number;
  /** Diâmetro da bolha (mm). */
  bubbleDiameterMm: number;
  /** Passo entre centros de bolhas vizinhas (mm). */
  bubbleSpacingMm: number;
  /** Altura de cada linha de questão (mm). */
  rowHeightMm: number;
  /** Vão entre as duas tabelas (mm). */
  colGapMm: number;
  /** Largura de cada tabela (mm). */
  colWidthMm: number;
  /** Largura da coluna Nº (mm). */
  qNumWidthMm: number;
  /** Lado do quadrado do marcador de canto em L (mm). */
  markerInnerMm: number;
  /** Espessura do traço do marcador (mm, aprox.). */
  markerBarMm: number;
  /** Número de colunas da grade. */
  cols: number;
  /**
   * Moldura forte ao redor do QUADRO DE RESPOSTAS (v3.1, ideia do
   * professor em 2026-12-12): retângulo preto grosso colado na grade.
   * É o alvo PRIMÁRIO de alinhamento do leitor — continua visível
   * quando os marcadores de canto da página saem do quadro da câmera
   * (corte de bordas), que era a causa das leituras desalinhadas.
   * Coordenadas da borda EXTERNA da moldura, em mm da folha A4.
   * A grade em si não se move: bolhas nas mesmas posições da v3.0.
   */
  gridFrame?: {
    leftMm: number;
    topMm: number;
    rightMm: number;
    bottomMm: number;
    /** Espessura do traço da moldura (mm). */
    thicknessMm: number;
  };
};

export const OMR_LAYOUTS: Record<OmrSheetVariant, OmrLayout> = {
  oficial: {
    version: '2.0',
    padLeftMm: 17.9,
    tableTopMm: 119.9,
    headerHeightMm: 7.9,
    bubbleDiameterMm: 7,
    bubbleSpacingMm: 12.8,
    rowHeightMm: 10,
    colGapMm: 10,
    colWidthMm: 76,
    qNumWidthMm: 12,
    markerInnerMm: 10,
    markerBarMm: 0.8,
    cols: 2,
  },
  celular: {
    // v3.1 (2026-12-12): mesma geometria de bolhas da v3.0 + moldura
    // forte ao redor do quadro de respostas (gridFrame abaixo). O QR
    // continua OP3: (payload curto) — quem identifica a moldura é a
    // detecção visual, não a versão do QR, então folhas v3.0 antigas
    // continuam legíveis pelo caminho dos marcadores de canto.
    version: '3.1',
    padLeftMm: 12,
    tableTopMm: 88,
    headerHeightMm: 9,
    bubbleDiameterMm: 9,
    bubbleSpacingMm: 14,
    rowHeightMm: 13,
    colGapMm: 12,
    colWidthMm: 85,
    qNumWidthMm: 15,
    markerInnerMm: 14,
    markerBarMm: 1.06,
    cols: 2,
    // Grade: x 12–194mm, y 88–227mm. Moldura centrada na grade
    // (centro 103 × 157,5mm), 194 × 151mm, traço de 2,2mm: a borda
    // interna fica a ≥5mm de qualquer bolha (anel de fundo termina a
    // 9mm do centro da bolha da borda) e a moldura sobrevive a corte
    // de até ~10% das bordas da foto. Proporção 1,285 (paisagem) —
    // distinta da moldura da página (188 × 275mm, retrato) e da grade
    // de tabelas, e a assinatura de retângulo oco (contorno externo +
    // furo interno de ~95% da área) a separa de qualquer outro
    // retângulo da folha.
    gridFrame: { leftMm: 6, topMm: 82, rightMm: 200, bottomMm: 233, thicknessMm: 2.2 },
  },
};

/** Versões de cartão que o leitor aceita (qualquer outra gera aviso). */
export const OMR_ACCEPTED_VERSIONS = ['2.0', '3.0', '3.1'] as const;

/** Variante da folha a partir da versão lida no QR (null = desconhecida). */
export function omrVariantFromVersion(version: string | null | undefined): OmrSheetVariant | null {
  if (version === '3.0' || version === '3.1') return 'celular';
  if (version === '2.0') return 'oficial';
  return null;
}

/** Rótulos em pt-BR para a interface. */
export const OMR_VARIANT_LABELS: Record<OmrSheetVariant, string> = {
  oficial: 'Folha oficial',
  celular: 'Folha otimizada p/ celular',
};
