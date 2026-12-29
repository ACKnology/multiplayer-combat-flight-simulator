/**
 * Filtro das combos (pedido do Chris): digitou um termo, aparecem só os
 * itens que contêm o termo em QUALQUER parte do nome — "gear" acha
 * "Pivot_Landing_Gear_L". Sem diferenciar maiúsculas nem acentos.
 */
export interface FilterableOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export function normalizeSearchText(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();
}

/** Filtra por substring (rótulo ou valor); termo vazio devolve tudo. */
export function filterOptions<T extends FilterableOption>(options: T[], term: string): T[] {
  const t = normalizeSearchText(term);
  if (!t) return options;
  return options.filter(
    (o) => normalizeSearchText(o.label).includes(t) || normalizeSearchText(o.value).includes(t),
  );
}
