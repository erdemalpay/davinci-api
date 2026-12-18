import axios from 'axios';
import { ASSISTANT_LIMITS, RULESPAL_API_URL } from './assistant.constants';
import { GameRulesService } from './game-rules.service';

const day = 24 * 60 * 60;
const notFound = { response: { status: 404 } };

// RulesPal cevapları adrese göre; listede olmayan adres 404 döner.
const rulesPal = (pages: Record<string, unknown>) =>
  jest.spyOn(axios, 'get').mockImplementation(async (url: string) => {
    if (!(url in pages)) throw notFound;
    const data = pages[url];
    if (data instanceof Error) throw data;
    return { data };
  });

const catanPages = {
  [`${RULESPAL_API_URL}/13`]: { bggid: 13, code: 'catan', name: 'CATAN' },
  [`${RULESPAL_API_URL}/catan/rules`]: '# Catan',
  [`${RULESPAL_API_URL}/catan/faq`]: {
    entries: [{ question: 'Q1', answer: 'A1' }],
  },
};

describe('GameRulesService.getRules', () => {
  const setup = (cached: unknown = null) => {
    const redisService = {
      get: jest.fn().mockResolvedValue(cached),
      set: jest.fn().mockResolvedValue('OK'),
    };
    const service = new GameRulesService(redisService as never);
    return { service, redisService };
  };

  afterEach(() => jest.restoreAllMocks());

  // Da Vinci'nin kendi oyunları için Türkçe kural kitabı src/rulebooks/<bggId>.md'de durur.
  it('reads the Turkish rulebook without calling Redis or RulesPal', async () => {
    const { service, redisService } = setup();
    const get = rulesPal({});

    const rules = await service.getRules(129622, 'Aşk Mektubu');
    expect(rules?.name).toBe('Aşk Mektubu');
    expect(rules?.rules).toMatch(/^# Love Letter \(Aşk Mektubu\)/);
    expect(rules?.faq).toBe('');
    expect(redisService.get).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
  });

  // RulesPal'da olmadığı için önbelleğe "kural yok" yazılmış bir oyuna sonradan dosya eklenebilir.
  it('prefers the Turkish rulebook over a cached RulesPal miss', async () => {
    const { service } = setup({ rules: null });
    rulesPal({});

    expect(await service.getRules(129622, 'Aşk Mektubu')).not.toBeNull();
  });

  it('returns cached rules without calling RulesPal', async () => {
    const cached = { name: 'CATAN', rules: 'R', faq: '' };
    const { service } = setup({ rules: cached });
    const get = rulesPal({});

    expect(await service.getRules(13, 'Catan')).toEqual(cached);
    expect(get).not.toHaveBeenCalled();
  });

  it('fetches rules and FAQ by BGG number and caches them for a day', async () => {
    const { service, redisService } = setup();
    rulesPal(catanPages);

    const rules = { name: 'CATAN', rules: '# Catan', faq: 'Q: Q1\nA: A1' };
    expect(await service.getRules(13, 'Catan')).toEqual(rules);
    expect(redisService.set).toHaveBeenCalledWith(
      'assistant-rules:13',
      { rules },
      day,
    );
  });

  // "13" adlı bir oyunun kodu da 13: RulesPal onu Catan'ın yerine döndürür.
  it('finds the game by name when its BGG number is another game code', async () => {
    const { service } = setup();
    rulesPal({
      ...catanPages,
      [`${RULESPAL_API_URL}/13`]: { bggid: 225441, code: '13', name: '13' },
      [`${RULESPAL_API_URL}/13/rules`]: '# 13',
      [`${RULESPAL_API_URL}?q=Catan`]: {
        games: [
          { bggid: 926, code: 'catan-cities-knights' },
          { bggid: 13, code: 'catan' },
        ],
      },
    });

    expect((await service.getRules(13, 'Catan'))?.rules).toBe('# Catan');
  });

  it('keeps the rules when the game has no FAQ', async () => {
    const { service } = setup();
    const pages = { ...catanPages };
    delete pages[`${RULESPAL_API_URL}/catan/faq`];
    rulesPal(pages);

    expect((await service.getRules(13, 'Catan'))?.faq).toBe('');
  });

  it('remembers games RulesPal does not have', async () => {
    const { service, redisService } = setup();
    rulesPal({});

    expect(await service.getRules(121, 'Dune')).toBeNull();
    expect(redisService.set).toHaveBeenCalledWith(
      'assistant-rules:121',
      { rules: null },
      day,
    );
  });

  it('does not ask RulesPal again for a game it does not have', async () => {
    const { service } = setup({ rules: null });
    const get = rulesPal({});

    expect(await service.getRules(121, 'Dune')).toBeNull();
    expect(get).not.toHaveBeenCalled();
  });

  it('does not cache a failed request', async () => {
    const { service, redisService } = setup();
    const timeout = Object.assign(new Error('timeout'), {
      code: 'ECONNABORTED',
    });
    rulesPal({ ...catanPages, [`${RULESPAL_API_URL}/catan/rules`]: timeout });

    expect(await service.getRules(13, 'Catan')).toBeNull();
    expect(redisService.set).not.toHaveBeenCalled();
  });

  it('cuts long rules and FAQ at the limits', async () => {
    const { service } = setup();
    const entries = Array.from({ length: 2000 }, (_, i) => ({
      question: `Question ${i}?`,
      answer: `Answer ${i}.`,
    }));
    rulesPal({
      ...catanPages,
      [`${RULESPAL_API_URL}/catan/rules`]: 'x'.repeat(
        ASSISTANT_LIMITS.rulesMaxChars + 10,
      ),
      [`${RULESPAL_API_URL}/catan/faq`]: { entries },
    });

    const rules = await service.getRules(13, 'Catan');
    expect(rules?.rules).toHaveLength(ASSISTANT_LIMITS.rulesMaxChars);
    expect(rules?.faq.length).toBeLessThanOrEqual(ASSISTANT_LIMITS.faqMaxChars);
    expect(rules?.faq).toMatch(/A: Answer \d+\.$/);
  });

  it('works when Redis is down', async () => {
    const { service, redisService } = setup();
    redisService.get.mockRejectedValue(new Error('down'));
    redisService.set.mockRejectedValue(new Error('down'));
    rulesPal(catanPages);

    expect((await service.getRules(13, 'Catan'))?.rules).toBe('# Catan');
  });

  // Dış servisten gelen kod adrese olduğu gibi eklenmez, cevap boyutu da sınırlıdır.
  it('asks RulesPal with an encoded game code and a size limit', async () => {
    const { service } = setup();
    const get = rulesPal({
      [`${RULESPAL_API_URL}/13`]: { bggid: 13, code: 'a/b', name: 'AB' },
      [`${RULESPAL_API_URL}/a%2Fb/rules`]: '# AB',
    });

    expect((await service.getRules(13, 'AB'))?.rules).toBe('# AB');
    expect(get).toHaveBeenCalledWith(
      `${RULESPAL_API_URL}/a%2Fb/rules`,
      expect.objectContaining({
        maxContentLength: ASSISTANT_LIMITS.rulesMaxBytes,
      }),
    );
  });
});
