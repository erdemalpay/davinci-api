// Oyun asistanının sabitleri. Model değişikliği yalnızca ASSISTANT_MODEL ile yapılır.

// Asistanın çalıştığı yerler. Yeni bir site eklemek için buraya ve SOURCE_PROMPTS'a
// eklenir. Panel buraya eklenmez: bu uç herkese açıktır, panel girişli ayrı uç kullanır.
export enum AssistantSource {
  OYUN_VAR_MI = 'oyun-varmi',
  TABLE_QR = 'table-qr',
}

export const ASSISTANT_MODEL = 'claude-haiku-5-5';

// Liste fiyatları, milyon token başına USD (2026-11). Bütçe hesabında cache okumaları
// da tam girdi fiyatından sayılır: tahmin bilerek yukarı yuvarlanır.
// Önbellekten okunan girdi tokenı onda bir fiyatına, önbelleğe yazılan 1,25 katına sayılır.
export const CACHE_READ_PRICE_FACTOR = 0.1;
export const CACHE_WRITE_PRICE_FACTOR = 1.25;

export const MODEL_PRICES_USD_PER_MTOK: Record<
  string,
  { input: number; output: number }
> = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
  'claude-sonnet-5-5': { input: 2, output: 10 },
};

export const ASSISTANT_LIMITS = {
  maxMessageChars: 300,
  maxMessages: 10,
  // Araç kullanılan tur sayısı; bir turda birden çok araç çağrılabilir.
  maxToolRounds: 4,
  maxShowGames: 5,
  maxReplyChars: 600,
  maxSearchResults: 15,
  maxSimilarResults: 10,
  clientMessagesPerHour: 30,
  ipMessagesPerHour: 300,
  llmTimeoutMs: 10_000,
  llmMaxTokens: 2048,
  catalogFreshSeconds: 600,
  // Sohbet geçmişi sunucuda bu kadar tutulur; masada oturma süresini karşılar.
  conversationSeconds: 3 * 60 * 60,
  catalogCacheSeconds: 24 * 60 * 60,
  popularityWindowDays: 365,
  // RulesPal kural metni ve SSS: oyun başına bir gün tutulur (API belgesinin önerisi).
  rulesCacheSeconds: 24 * 60 * 60,
  rulesTimeoutMs: 5_000,
  // Catan'ın kuralı ~43 bin, SSS'i ~140 bin karakter; modele bu kadarı gider.
  rulesMaxChars: 60_000,
  faqMaxChars: 30_000,
  // Dış servisten indirilen tek cevabın üst sınırı (Catan SSS'i ~150 KB).
  rulesMaxBytes: 1_000_000,
};

export const RULESPAL_API_URL = 'https://www.rulespal.com/api/games';

export const DEFAULT_DAILY_BUDGET_USD = 5;

// Bütçe sayacı Redis'te tam sayı tutar: 1 USD = 1.000.000 mikro-USD.
export const MICRO_USD = 1_000_000;

export const ASSISTANT_STYLES = [
  'party',
  'strategy',
  'family',
  'thematic',
  'abstract',
  'cooperative',
  'deduction',
  'word',
  'card',
] as const;
export type AssistantStyle = (typeof ASSISTANT_STYLES)[number];

export const DIFFICULTIES = ['easy', 'medium', 'hard'] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];

// AvgWeight (1-5) aralıkları. Aralıklar bilerek örtüşür: 1.9 hem kolay hem orta sayılır.
export const DIFFICULTY_WEIGHT_RANGES: Record<Difficulty, [number, number]> = {
  easy: [0, 2.0],
  medium: [1.8, 3.0],
  hard: [2.8, 5],
};

// BGG numaraları -> stil. Kodlar davinci-prod'daki gerçek oyunlarla doğrulandı
// (Codenames 5498/1030/1025, Secret Hitler 1039/2814, Splendor 5499).
export const STYLE_RULES: Record<
  AssistantStyle,
  { subdomains?: number[]; categories?: number[]; mechanics?: number[] }
> = {
  party: { subdomains: [5498], categories: [1030] },
  family: { subdomains: [5499] },
  strategy: { subdomains: [5497] },
  thematic: { subdomains: [5496] },
  abstract: { subdomains: [4666], categories: [1009] },
  cooperative: { mechanics: [2023] },
  deduction: { categories: [1039], mechanics: [2814] },
  word: { categories: [1025] },
  card: { categories: [1002] },
};

export const ASSISTANT_LANGUAGES = ['tr', 'en'] as const;
export type AssistantLanguage = (typeof ASSISTANT_LANGUAGES)[number];

export const ASSISTANT_TEXTS = {
  tr: {
    offTopic: 'Tam anlayamadım 🙂 Ne aradığınızı kısaca yazar mısınız?',
    tooLong: 'Mesajınız biraz uzun oldu, kısaca yazabilir misiniz?',
    cardsOnly: 'Size uygun olabilecek oyunlar:',
    fallbackAtTable:
      'Şu an size yardımcı olamıyorum. Bu ekrandan oyun anlatıcısı ya da servis çağırabilirsiniz.',
    fallback:
      'Şu an size yardımcı olamıyorum. "Ne Oynasak" sihirbazıyla oyun seçebilirsiniz.',
  },
  en: {
    offTopic: "I didn't quite get that 🙂 What are you looking for?",
    tooLong: 'That message is a bit long, could you shorten it?',
    cardsOnly: 'Games that could suit you:',
    fallbackAtTable:
      "I can't help right now. You can call a game master or service from this screen.",
    fallback:
      'I can\'t help right now. You can pick a game with the "Ne Oynasak" wizard.',
  },
};

// Modelin kendine yazdığı not ("Reply in Turkish, no tool call needed") müşteriye gitmez.
export const SELF_NOTE_MARKERS = ['Reply in ', 'tool', 'Plain text'];
