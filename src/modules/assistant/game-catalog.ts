import {
  AssistantStyle,
  ASSISTANT_STYLES,
  Difficulty,
  DIFFICULTY_WEIGHT_RANGES,
  ASSISTANT_LIMITS,
  STYLE_RULES,
} from './assistant.constants';

// bgggames kaydının kullandığımız alanları.
export interface BggData {
  GameId?: number;
  PlayersMin?: number;
  PlayersMax?: number;
  PlayTimeMin?: number;
  PlayTimeMax?: number;
  AvgWeight?: number;
  MinPlayerAge?: number;
  Best?: number[];
  Categories?: number[];
  Mechanics?: number[];
  Subdomains?: number[];
}

// ShopifyService.getGamesForWebSite() çıktısındaki bir oyunun kullandığımız alanları.
// bggId populate edilmişse nesne, edilmemişse sayıdır.
export interface WebsiteGame {
  _id: number;
  name: string;
  image?: string;
  expansion?: boolean;
  locations?: number[];
  davinciGame?: boolean;
  onlineStoreUrl?: string | null;
  bggId?: BggData | number | null;
}

export interface CatalogGame {
  id: number;
  name: string;
  // BGG numarası: kural metni RulesPal'dan bununla çekilir.
  bggId: number | null;
  image?: string;
  playersMin: number;
  playersMax: number;
  best: number[];
  minutesMin: number;
  minutesMax: number;
  weight: number;
  minAge: number;
  styles: AssistantStyle[];
  codes: number[];
  popularity: number;
  locations: number[];
  davinciGame: boolean;
  onlineStoreUrl: string | null;
  // Aramada kullanılan sade adlar, katalog kurulurken bir kez hazırlanır.
  searchNames: string[];
}

export interface SearchQuery {
  name?: string;
  davinciGames?: boolean;
  players?: number;
  maxMinutes?: number;
  difficulty?: Difficulty;
  styles?: AssistantStyle[];
  minAge?: number;
  excludeIds?: number[];
}

export type RelaxedField = 'maxMinutes' | 'difficulty' | 'styles';

const hasAny = (values: number[] = [], wanted: number[] = []) =>
  wanted.some((w) => values.includes(w));

// "Yamalı Yorgan", "yamali yorgan" ve "YAMALI-YORGAN" aynı sayılır.
const toWords = (text: string) =>
  text
    .toLocaleLowerCase('tr-TR')
    .replaceAll('ı', 'i')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
const compact = (words: string) => words.replaceAll(' ', '');
const normalizeName = (name: string) => compact(toWords(name));

// Oyunun adı ve iki noktadan önceki kısmı: "Dune: Imperium" için "dune imperium" ve "dune".
// İlki her zaman tam addır.
export const toSearchNames = (name: string): string[] => [
  ...new Set([name, name.split(':')[0]].map(toWords)),
];

export const toCatalogGame = (
  game: WebsiteGame,
  popularity: number,
): CatalogGame | null => {
  const bgg = game.bggId;
  if (game.expansion || !game.locations?.length) return null;
  if (!bgg || typeof bgg !== 'object' || !bgg.PlayersMin || !bgg.PlayersMax) {
    return null;
  }
  const styles = ASSISTANT_STYLES.filter((style) => {
    const rule = STYLE_RULES[style];
    return (
      hasAny(bgg.Subdomains, rule.subdomains) ||
      hasAny(bgg.Categories, rule.categories) ||
      hasAny(bgg.Mechanics, rule.mechanics)
    );
  });
  return {
    id: game._id,
    name: game.name,
    bggId: bgg.GameId ?? null,
    image: game.image,
    playersMin: bgg.PlayersMin,
    playersMax: bgg.PlayersMax,
    best: bgg.Best ?? [],
    minutesMin: bgg.PlayTimeMin ?? bgg.PlayTimeMax ?? 0,
    minutesMax: bgg.PlayTimeMax ?? bgg.PlayTimeMin ?? 0,
    weight: bgg.AvgWeight ?? 0,
    minAge: bgg.MinPlayerAge ?? 0,
    styles,
    codes: [...(bgg.Categories ?? []), ...(bgg.Mechanics ?? [])],
    popularity,
    locations: game.locations,
    davinciGame: Boolean(game.davinciGame),
    onlineStoreUrl: game.onlineStoreUrl ?? null,
    searchNames: toSearchNames(game.name),
  };
};

// Levenshtein: bir adı diğerine çevirmek için gereken harf değişikliği sayısı.
const editDistance = (a: string, b: string): number => {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(
        row[j] + 1,
        next[j - 1] + 1,
        row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    row = next;
  }
  return row[b.length];
};

// Yanlış yazılmış ad: "Carcasone" → Carcassonne. Her dört harfte bir hata kabul edilir.
const findMisspelled = (
  catalog: CatalogGame[],
  name: string,
  limit: number,
): CatalogGame[] => {
  const wanted = normalizeName(name);
  const allowed = Math.round(wanted.length / 4);
  return catalog
    .map((game) => ({
      game,
      distance: Math.min(
        ...game.searchNames.map((n) => editDistance(wanted, compact(n))),
      ),
    }))
    .filter(({ distance }) => distance <= allowed)
    .sort(
      (a, b) =>
        a.distance - b.distance || b.game.popularity - a.game.popularity,
    )
    .slice(0, limit)
    .map(({ game }) => game);
};

// Müşterinin mesajında adı geçen oyunlar. "Dune" yazınca "Dune: Imperium" da bulunur;
// uzun adlara ek gelebilir ("uzakları"), kısa adlar ("Set") tam kelime olmalı.
const LETTERS = /^\p{L}*$/u;
const mentions = (message: string, name: string): boolean => {
  if (name.length < 3) return false;
  const maxSuffix = name.length < 5 ? 0 : 4;
  const start = ` ${name}`;
  for (let at = message.indexOf(start); at !== -1; ) {
    const suffixStart = at + start.length;
    const suffix = message.slice(
      suffixStart,
      message.indexOf(' ', suffixStart),
    );
    if (suffix.length <= maxSuffix && LETTERS.test(suffix)) return true;
    at = message.indexOf(start, at + 1);
  }
  return false;
};

export function findNamedGames(
  catalog: CatalogGame[],
  text: string,
): CatalogGame[] {
  const message = ` ${toWords(text)} `;
  return catalog
    .filter((game) => game.searchNames.some((name) => mentions(message, name)))
    .sort((a, b) => b.popularity - a.popularity)
    .slice(0, 5);
}

// wantedName: aranan adın sade hâli, her oyun için yeniden hesaplanmasın diye dışarıda hazırlanır.
const matches = (game: CatalogGame, q: SearchQuery, wantedName = '') => {
  if (q.excludeIds?.includes(game.id)) return false;
  if (q.davinciGames && !game.davinciGame) return false;
  // Adı sorulan oyun, diğer şartlara uymasa da bulunur: uyup uymadığını model söyler.
  if (q.name) {
    return compact(game.searchNames[0]).includes(wantedName);
  }
  if (
    q.players &&
    (q.players < game.playersMin || q.players > game.playersMax)
  ) {
    return false;
  }
  // BGG'nin üst süresi çoğu zaman abartılı: alt süre ölçülür.
  if (q.maxMinutes && game.minutesMin > q.maxMinutes) return false;
  if (q.difficulty) {
    const [min, max] = DIFFICULTY_WEIGHT_RANGES[q.difficulty];
    if (game.weight < min || game.weight > max) return false;
  }
  if (q.minAge && game.minAge > q.minAge) return false;
  if (q.styles?.length && !q.styles.some((s) => game.styles.includes(s))) {
    return false;
  }
  return true;
};

const score = (game: CatalogGame, q: SearchQuery, wantedName: string) =>
  Math.log1p(game.popularity) +
  (q.players && game.best.includes(q.players) ? 2 : 0) +
  (game.davinciGame ? 1 : 0) +
  // "Pandemic" aranınca önce oyunun kendisi gelir, sonra diğer sürümleri.
  (q.name && compact(game.searchNames[0]) === wantedName ? 100 : 0);

// Puan her oyun için bir kez hesaplanır, sıralama hazır puanları karşılaştırır.
const rank = (games: CatalogGame[], q: SearchQuery, limit: number) => {
  const wantedName = q.name ? normalizeName(q.name) : '';
  return games
    .filter((g) => matches(g, q, wantedName))
    .map((game) => ({ game, points: score(game, q, wantedName) }))
    .sort((a, b) => b.points - a.points)
    .slice(0, limit)
    .map(({ game }) => game);
};

// Sonuç yoksa kısıtlar sırayla gevşetilir: süre x1.5, zorluk, stil.
export const searchGames = (
  catalog: CatalogGame[],
  query: SearchQuery,
  limit = ASSISTANT_LIMITS.maxSearchResults,
): { games: CatalogGame[]; relaxed: RelaxedField[] } => {
  const relaxed: RelaxedField[] = [];
  let q: SearchQuery = { ...query };
  let games = rank(catalog, q, limit);
  if (q.name) {
    return {
      games: games.length ? games : findMisspelled(catalog, q.name, limit),
      relaxed,
    };
  }
  const steps: [RelaxedField, (s: SearchQuery) => SearchQuery][] = [
    [
      'maxMinutes',
      (s) => ({
        ...s,
        maxMinutes: s.maxMinutes && Math.round(s.maxMinutes * 1.5),
      }),
    ],
    ['difficulty', (s) => ({ ...s, difficulty: undefined })],
    ['styles', (s) => ({ ...s, styles: undefined })],
  ];
  for (const [field, relax] of steps) {
    if (games.length) break;
    if (q[field] === undefined) continue;
    q = relax(q);
    relaxed.push(field);
    games = rank(catalog, q, limit);
  }
  return { games, relaxed };
};

// Kategori + mekanik kodlarında Jaccard benzerliği.
export const similarGames = (
  catalog: CatalogGame[],
  id: number,
  query: Pick<SearchQuery, 'players' | 'maxMinutes'>,
  limit = ASSISTANT_LIMITS.maxSimilarResults,
): CatalogGame[] => {
  const base = catalog.find((g) => g.id === id);
  if (!base) return [];
  const baseCodes = new Set(base.codes);
  const similarity = (g: CatalogGame) => {
    const shared = g.codes.filter((c) => baseCodes.has(c)).length;
    const union = new Set([...g.codes, ...base.codes]).size;
    return union ? shared / union : 0;
  };
  return catalog
    .filter((g) => g.id !== id && matches(g, query))
    .map((game) => ({ game, points: similarity(game) }))
    .filter(({ points }) => points > 0)
    .sort(
      (a, b) => b.points - a.points || b.game.popularity - a.game.popularity,
    )
    .slice(0, limit)
    .map(({ game }) => game);
};
