/**
 * Índice da lista "tráfego real próximo" (Chris, 02/01/2027).
 *
 * Separação lista × mapa: a captação de 500 km alimenta o MAPA
 * (contatos distantes só-dado); a LISTA da janela tem coleção própria,
 * mantida na INGESTÃO (cadência do poll, ~4 s) — quem está dentro do
 * raio da lista entra no índice, quem sai é removido. O info() da
 * janela resolve SÓ os membros do índice (+ acompanhado/marcado, por
 * busca direta): nunca converte, ordena ou filtra os ~1.500 contatos
 * dos 500 km para mostrar os ~dezenas de perto. Antes era isso —
 * converter/ordenar tudo e filtrar p/ 56 km a cada 500 ms — que
 * deixava o painel lento de manipular/clicar.
 *
 * Sem consulta extra à fonte: uma segunda ida ao adsb.fi/adsb.lol
 * gastaria o rate limit do IP compartilhado da Vercel; a separação é
 * de coleção/caminho de dados, não de rede.
 */
export interface AdsbListIndexEntry {
  /** distância ao jogador (km) no último fix ingerido */
  distKm: number;
  /** instante (performance.now) do último fix que confirmou o membro */
  at: number;
}

export type AdsbListIndex = Map<string, AdsbListIndexEntry>;

/** membro sem fix novo por mais que isto sai do índice (poll da base/
 *  anel pode não cobrir a vizinhança por alguns ciclos; 90 s cobre a
 *  rotação inteira com folga sem segurar fantasma) */
export const LIST_INDEX_MAX_AGE_MS = 90_000;

/**
 * Registra um contato ingerido no índice da lista: dentro do raio (ou
 * protegido: acompanhado/marcado) entra/atualiza; fora do raio sai.
 * Devolve true se o contato é membro da lista após o registro.
 */
export function noteListContact(
  index: AdsbListIndex,
  hex: string,
  distKm: number,
  radiusKm: number,
  keep: boolean,
  now: number,
): boolean {
  if (keep || distKm <= radiusKm) {
    index.set(hex, { distKm, at: now });
    return true;
  }
  index.delete(hex);
  return false;
}

/** Remove membros sem fix fresco (sumiram do feed); protegidos ficam. */
export function pruneListIndex(
  index: AdsbListIndex,
  now: number,
  keepHexes: ReadonlySet<string>,
  maxAgeMs: number = LIST_INDEX_MAX_AGE_MS,
): void {
  for (const [hex, e] of index) {
    if (!keepHexes.has(hex) && now - e.at > maxAgeMs) index.delete(hex);
  }
}
