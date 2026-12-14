// Matching Instagram posts to a product by its name in the caption.

export type InstagramPostRecord = {
  id: string;
  account: string;
  // InstagramToken key of the account the post was read with.
  tokenKey?: string;
  caption?: string;
  mediaType?: string;
  mediaUrl?: string;
  thumbnailUrl?: string;
  permalink: string;
  timestamp?: string;
};

const TURKISH_FOLD: Record<string, string> = {
  ı: 'i',
  ş: 's',
  ğ: 'g',
  ü: 'u',
  ö: 'o',
  ç: 'c',
  â: 'a',
  î: 'i',
  û: 'u',
};

// Lower case, Turkish letters folded, anything but letters and digits a
// single space.
export function normalizeText(text?: string): string {
  return (text ?? '')
    .toLocaleLowerCase('tr-TR')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[ışğüöçâîû]/g, (c) => TURKISH_FOLD[c] ?? c)
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// The product name to look for: without parentheses ("(Ek Paket)",
// "(Türkçe)") and brackets.
export function productSearchName(title?: string): string {
  return normalizeText(
    (title ?? '').replace(/\([^)]*\)/g, ' ').replace(/\[[^\]]*\]/g, ' '),
  );
}

// Names shorter than this match only as a hashtag (#trio), not as words.
const MIN_PHRASE_LENGTH = 4;

const hashtagsOf = (caption?: string) =>
  new Set(
    [...(caption ?? '').matchAll(/#([\p{L}\p{N}_]+)/gu)].map((m) =>
      normalizeText(m[1]).replace(/ /g, ''),
    ),
  );

// Whether the caption names the product: the whole name as words, or as a
// hashtag written without spaces (#derinsulordlari).
export function captionMentions(caption: string | undefined, name: string) {
  if (!name) return false;
  if (hashtagsOf(caption).has(name.replace(/ /g, ''))) return true;
  if (name.length < MIN_PHRASE_LENGTH) return false;
  return ` ${normalizeText(caption)} `.includes(` ${name} `);
}

// The posts naming the product, newest first.
export function matchProductPosts(
  posts: InstagramPostRecord[],
  title: string,
  limit: number,
): InstagramPostRecord[] {
  const name = productSearchName(title);
  if (!name) return [];
  return posts
    .filter((post) => captionMentions(post.caption, name))
    .sort((a, b) => (b.timestamp ?? '').localeCompare(a.timestamp ?? ''))
    .slice(0, limit);
}
