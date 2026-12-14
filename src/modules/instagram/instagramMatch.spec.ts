import {
  captionMentions,
  InstagramPostRecord,
  matchProductPosts,
  productSearchName,
} from './instagramMatch';

const post = (
  id: string,
  caption: string,
  timestamp = '2026-12-01T10:00:00+0000',
): InstagramPostRecord => ({
  id,
  account: 'davinciboardgame',
  caption,
  permalink: `https://instagram.com/p/${id}`,
  timestamp,
});

describe('instagram product match', () => {
  it('drops parentheses and folds Turkish letters', () => {
    expect(productSearchName('Derinsu Lordları (Türkçe)')).toBe(
      'derinsu lordlari',
    );
    expect(productSearchName('Kafatası Rıhtımı Düzenbazları')).toBe(
      'kafatasi rihtimi duzenbazlari',
    );
  });

  it('matches the name as words or as a hashtag', () => {
    const name = productSearchName('Derinsu Lordları');
    expect(captionMentions('Derinsu Lordları çekilişi!', name)).toBe(true);
    expect(captionMentions('Yeni oyun #DerinsuLordları geldi', name)).toBe(
      true,
    );
    expect(captionMentions('Derinsu turnuvası', name)).toBe(false);
  });

  it("doesn't match a name inside another word", () => {
    const name = productSearchName('Trio');
    expect(captionMentions('Trio oynadık #trio', name)).toBe(true);
    expect(captionMentions('Triomino akşamı', name)).toBe(false);
  });

  it('matches short names only as a hashtag', () => {
    const name = productSearchName('Go');
    expect(captionMentions('Let us go play', name)).toBe(false);
    expect(captionMentions('Bu akşam #go', name)).toBe(true);
  });

  it('returns the newest matches up to the limit', () => {
    const posts = [
      post('a', 'Magical Athlete lansmanı', '2026-12-01T10:00:00+0000'),
      post('b', 'Uzaklar turnuvası', '2026-12-03T10:00:00+0000'),
      post('c', '#MagicalAthlete Türkçe!', '2026-12-05T10:00:00+0000'),
      post('d', 'magical athlete', '2026-11-01T10:00:00+0000'),
    ];
    expect(
      matchProductPosts(posts, 'Magical Athlete', 2).map((p) => p.id),
    ).toEqual(['c', 'a']);
  });
});
