/**
 * Impressão de documentos da avaliação sem nenhuma menção ao sistema:
 * o cabeçalho/rodapé que o navegador imprime usa o título da página —
 * sem trocar, sairia o nome do app no topo de cada folha e como título
 * do PDF salvo. Durante a impressão o título vira só o nome da
 * avaliação e volta ao original ao fechar o diálogo.
 */
export function printExamDocument(examName: string): void {
  const originalTitle = document.title;
  document.title = examName;
  const restore = () => {
    document.title = originalTitle;
    window.removeEventListener('afterprint', restore);
  };
  window.addEventListener('afterprint', restore);
  window.print();
  // afterprint nem sempre dispara (ex.: diálogo cancelado em alguns
  // navegadores): garante a restauração sem prender o título trocado.
  setTimeout(restore, 1000);
}
