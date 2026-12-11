import Anthropic from '@anthropic-ai/sdk';
import {
  ASSISTANT_LIMITS,
  AssistantSource,
  ASSISTANT_TEXTS,
} from './assistant.constants';
import { AssistantService } from './assistant.service';
import { CatalogGame, toSearchNames } from './game-catalog';

jest.mock('./game-catalog.service', () => ({
  GameCatalogService: class GameCatalogService {},
}));
jest.mock('./cafe-menu.service', () => ({
  CafeMenuService: class CafeMenuService {},
}));
jest.mock('./assistant-guard.service', () => ({
  AssistantGuardService: class AssistantGuardService {},
}));

// Talimat metni önbellek işaretli tek bir blokta gönderilir.
const systemText = (params: Anthropic.MessageCreateParamsNonStreaming) =>
  (params.system as Anthropic.TextBlockParam[])[0].text;

const catan: CatalogGame = {
  id: 13,
  name: 'Catan',
  playersMin: 3,
  playersMax: 4,
  best: [4],
  minutesMin: 60,
  minutesMax: 120,
  weight: 2.28,
  minAge: 10,
  styles: ['family'],
  codes: [1],
  popularity: 1930,
  locations: [2],
  davinciGame: false,
  onlineStoreUrl: null,
  searchNames: toSearchNames('Catan'),
};

const usage = { input_tokens: 1000, output_tokens: 100 };
const toolUse = (name: string, input: unknown, id = name): Anthropic.Message =>
  ({
    stop_reason: 'tool_use',
    content: [{ type: 'tool_use', id, name, input }],
    usage,
  } as unknown as Anthropic.Message);
const endTurn = (text: string): Anthropic.Message =>
  ({
    stop_reason: 'end_turn',
    content: [{ type: 'text', text }],
    usage,
  } as unknown as Anthropic.Message);

const dto = (text: string) => ({
  clientId: 'client-123',
  source: AssistantSource.OYUN_VAR_MI,
  messages: [
    { role: 'assistant' as const, text: 'Size nasıl yardımcı olabiliriz?' },
    { role: 'user' as const, text },
  ],
});

describe('AssistantService.reply', () => {
  const setup = (
    replies: Anthropic.Message[] | Error,
    guard: { available?: boolean; limited?: boolean } = {},
    knownGames: number[] = [13],
  ) => {
    const llm = {
      createMessage: jest.fn().mockImplementation(async () => {
        if (replies instanceof Error) throw replies;
        return replies.shift();
      }),
    };
    const guardService = {
      isAvailable: jest.fn().mockResolvedValue(guard.available ?? true),
      isRateLimited: jest.fn().mockResolvedValue(guard.limited ?? false),
      isMeaningless: jest.fn((t: string) => !/[a-zçğıöşü0-9]/i.test(t)),
      addSpend: jest.fn().mockResolvedValue(undefined),
    };
    const catalogService = {
      getCatalog: jest.fn().mockResolvedValue([catan]),
    };
    const menuService = {
      getMenu: jest.fn().mockResolvedValue({ campaigns: [], menu: [] }),
    };
    const logModel = { create: jest.fn().mockResolvedValue({}) };
    const staffService = {
      findGamesKnownInCafe: jest.fn().mockResolvedValue(new Set(knownGames)),
    };
    const saved = new Map<string, unknown>();
    const redisService = {
      get: jest.fn(async (key: string) => saved.get(key)),
      set: jest.fn(async (key: string, value: unknown) => {
        saved.set(key, value);
      }),
    };
    const service = new AssistantService(
      logModel as never,
      llm as never,
      catalogService as never,
      guardService as never,
      menuService as never,
      redisService as never,
      staffService as never,
    );
    return {
      service,
      llm,
      guardService,
      logModel,
      menuService,
      redisService,
      staffService,
    };
  };

  it('runs tools and returns only validated cards', async () => {
    const { service, logModel } = setup([
      toolUse('search_games', { players: 4 }),
      toolUse('show_games', {
        games: [
          { id: 13, reason: 'Klasik' },
          { id: 999, reason: 'x' },
        ],
      }),
      endTurn('Bunu öneririm.'),
    ]);

    const res = await service.reply(dto('4 kişiyiz'), '1.2.3.4');

    expect(res.unavailable).toBe(false);
    expect(res.games.map((g) => g.id)).toEqual([13]);
    expect(res.text).toBe('Bunu öneririm.');
    expect(logModel.create).toHaveBeenCalledWith(
      expect.objectContaining({ shownGameIds: [13], unanswered: false }),
    );
  });

  it('stops the loop after the tool call limit', async () => {
    const { service, llm } = setup(
      Array.from({ length: 10 }, (_, i) =>
        toolUse('search_games', {}, `t${i}`),
      ),
    );

    const res = await service.reply(dto('oyun'), 'ip');

    expect(llm.createMessage).toHaveBeenCalledTimes(5);
    expect(llm.createMessage.mock.calls[4][0].tool_choice).toEqual({
      type: 'none',
    });
    // Ne metin ne kart var: müşteriye boş balon yerine sihirbaz önerilir.
    expect(res.unavailable).toBe(true);
    expect(res.text).toBe(ASSISTANT_TEXTS.tr.fallback);
  });

  it('asks again when the reply is a tool call written as text', async () => {
    const { service } = setup([
      endTurn('show_games({"games":[{"id":13}]})'),
      endTurn('Reply in Turkish, no tool call needed. Catan var.'),
      endTurn('Catan uygun.'),
    ]);
    const res = await service.reply(dto('catan var mi'), 'ip');
    expect(res.text).toBe('Catan uygun.');
  });

  it('gives the model the facts of a game named in the message', async () => {
    const { service, llm } = setup([endTurn('Orta zorlukta.')]);
    await service.reply(dto('catani yeni baslayan oynar mi'), 'ip');
    const { messages } = llm.createMessage.mock.calls[0][0];
    expect(JSON.stringify(messages)).toContain('Catan (13): 3-4 players');
  });

  it('tells the model which game the previous message named', async () => {
    const { service, llm } = setup([endTurn('Haklısınız.')]);
    await service.reply(
      {
        ...dto('o kadar zor değil'),
        messages: [
          { role: 'user' as const, text: 'catan olur mu' },
          { role: 'assistant' as const, text: 'Catan orta zorlukta.' },
          { role: 'user' as const, text: 'o kadar zor değil' },
        ],
      },
      'ip',
    );
    const { messages } = llm.createMessage.mock.calls[0][0];
    expect(JSON.stringify(messages)).toContain(
      "Games named in the customer's previous message: Catan (13)",
    );
  });

  it('lets the model look up all shown games at once', async () => {
    const lookups = {
      stop_reason: 'tool_use',
      content: [1, 2, 3, 4, 5].map((n) => ({
        type: 'tool_use',
        id: `call-${n}`,
        name: 'search_games',
        input: { name: 'Catan' },
      })),
      usage,
    } as unknown as Anthropic.Message;
    const { service } = setup([lookups, endTurn('En kısası Catan.')]);
    const res = await service.reply(dto('en kısası hangisi'), 'ip');
    expect(res.text).toBe('En kısası Catan.');
  });

  it('introduces the cards when the model shows games without any text', async () => {
    const { service } = setup([
      toolUse('show_games', { games: [{ id: 13, reason: 'Klasik' }] }),
      ...Array.from({ length: ASSISTANT_LIMITS.maxToolRounds }, () =>
        endTurn(''),
      ),
    ]);

    const res = await service.reply(dto('4 kişiyiz'), 'ip');

    expect(res.games.map((g) => g.id)).toEqual([13]);
    expect(res.text).toBe(ASSISTANT_TEXTS.tr.cardsOnly);
    expect(res.unavailable).toBe(false);
  });

  it('logs off-topic and too long messages as unanswered', async () => {
    const { service, logModel } = setup([]);
    await service.reply(dto('😀😀'), 'ip');
    await service.reply(dto('a'.repeat(301)), 'ip');
    expect(logModel.create.mock.calls.map(([log]) => log)).toEqual([
      expect.objectContaining({ userMessage: '😀😀', unanswered: true }),
      expect.objectContaining({
        userMessage: 'a'.repeat(301),
        unanswered: true,
      }),
    ]);
  });

  it('does not call the model for meaningless or too long messages', async () => {
    const { service, llm } = setup([]);
    expect((await service.reply(dto('😀😀'), 'ip')).text).toBe(
      ASSISTANT_TEXTS.tr.offTopic,
    );
    expect((await service.reply(dto('a'.repeat(301)), 'ip')).text).toBe(
      ASSISTANT_TEXTS.tr.tooLong,
    );
    expect(llm.createMessage).not.toHaveBeenCalled();
  });

  it('falls back to the wizard when closed, on errors and on refusals', async () => {
    expect(
      (await setup([], { available: false }).service.reply(dto('a'), 'ip'))
        .unavailable,
    ).toBe(true);
    expect(
      (await setup(new Error('boom')).service.reply(dto('a'), 'ip'))
        .unavailable,
    ).toBe(true);
    const refusal = {
      stop_reason: 'refusal',
      content: [],
      usage,
    } as unknown as Anthropic.Message;
    expect(
      (await setup([refusal]).service.reply(dto('a'), 'ip')).unavailable,
    ).toBe(true);
  });

  it('answers in the language of the screen', async () => {
    const english = { ...dto('😀😀'), language: 'en' as const };
    expect((await setup([]).service.reply(english, 'ip')).text).toBe(
      ASSISTANT_TEXTS.en.offTopic,
    );
    const { service, llm } = setup([endTurn('ok')]);
    await service.reply({ ...english, messages: dto('Catan?').messages }, 'ip');
    expect(systemText(llm.createMessage.mock.calls[0][0])).toContain(
      'Reply in English',
    );
  });

  it('answers rate limited users without calling the model', async () => {
    const { service, llm, logModel } = setup([], { limited: true });
    for (const text of ['4 kişiyiz', '😀😀', 'a'.repeat(301)]) {
      const res = await service.reply(dto(text), 'ip');
      expect(res.text).toBe(ASSISTANT_TEXTS.tr.fallback);
    }
    expect(llm.createMessage).not.toHaveBeenCalled();
    // Sınırı aşan istek kaydedilmez: yoksa tek bir bot veritabanını doldurabilir.
    expect(logModel.create).not.toHaveBeenCalled();
  });

  it('records spend from token usage', async () => {
    const { service, guardService } = setup([endTurn('Merhaba')]);
    await service.reply(dto('selam'), 'ip');
    // 1000 girdi x 0.10 + 100 çıktı x 0.50, milyon token başına
    expect(guardService.addSpend).toHaveBeenCalledWith(0.00015);
  });

  it('sends the shown games so "the first one" can be resolved', async () => {
    const { service, llm } = setup([endTurn('Catan...')]);
    await service.reply({ ...dto('ilkini anlat'), shownGameIds: [13] }, 'ip');
    const params = llm.createMessage.mock.calls[0][0];
    const last = params.messages[params.messages.length - 1];
    expect(JSON.stringify(last.content)).toContain('1) Catan (13)');
  });

  it('recommends only games available at the given location', async () => {
    const showCatan = () => [
      toolUse('show_games', { games: [{ id: 13, reason: 'Klasik' }] }),
      endTurn('Buyurun'),
    ];
    const inLocation = async (location?: number) =>
      (
        await setup(showCatan()).service.reply(
          { ...dto('4 kişiyiz'), location },
          'ip',
        )
      ).games.map((g) => g.id);

    expect(await inLocation(2)).toEqual([13]);
    expect(await inLocation(1)).toEqual([]);
    expect(await inLocation()).toEqual([13]);
  });

  it('gives each site its own instructions and logs where it was asked', async () => {
    const ask = async (source: AssistantSource) => {
      const { service, llm, logModel } = setup([endTurn('ok')]);
      await service.reply({ ...dto('selam'), source, location: 2 }, 'ip');
      expect(logModel.create).toHaveBeenCalledWith(
        expect.objectContaining({ source, location: 2 }),
      );
      return systemText(llm.createMessage.mock.calls[0][0]);
    };

    const tablePrompt = await ask(AssistantSource.TABLE_QR);
    const sitePrompt = await ask(AssistantSource.OYUN_VAR_MI);
    expect(tablePrompt).toContain('sitting at a table');
    expect(sitePrompt).not.toContain('sitting at a table');
  });

  it('answers menu questions only at the table', async () => {
    const atTable = {
      ...dto('tatlı var mı'),
      source: AssistantSource.TABLE_QR,
      location: 2,
    };
    const replies = () => [toolUse('get_menu', {}), endTurn('Cheesecake var.')];
    const toolNames = (llm: { createMessage: jest.Mock }) =>
      llm.createMessage.mock.calls[0][0].tools.map(
        (tool: Anthropic.Tool) => tool.name,
      );

    const table = setup(replies());
    await table.service.reply(atTable, 'ip');
    expect(toolNames(table.llm)).toContain('get_menu');
    expect(table.menuService.getMenu).toHaveBeenCalledWith(2);
    expect(table.logModel.create).toHaveBeenCalledWith(
      expect.objectContaining({ unanswered: false }),
    );

    const site = setup(replies());
    await site.service.reply({ ...dto('tatlı var mı'), location: 2 }, 'ip');
    expect(toolNames(site.llm)).not.toContain('get_menu');
    expect(site.menuService.getMenu).not.toHaveBeenCalled();
  });

  it('shows a call button at the table and ends the turn with its message', async () => {
    const { service, llm, logModel } = setup([
      toolUse('show_button', {
        button: 'GAMEMASTERCALL',
        gameId: 13,
        message: 'Game Master anlatsın.',
      }),
    ]);

    const res = await service.reply(
      {
        ...dto('catan nasıl oynanır'),
        source: AssistantSource.TABLE_QR,
        location: 2,
      },
      'ip',
    );

    expect(res.text).toBe('Game Master anlatsın.');
    expect(res.button).toEqual({ type: 'GAMEMASTERCALL', game: 13 });
    expect(llm.createMessage).toHaveBeenCalledTimes(1);
    expect(logModel.create).toHaveBeenCalledWith(
      expect.objectContaining({ unanswered: false }),
    );
  });

  it('recommends at the table only games a Game Master in the cafe knows', async () => {
    const atTable = {
      ...dto('catan var mı'),
      source: AssistantSource.TABLE_QR,
      location: 2,
    };
    const replies = () => [
      toolUse('show_games', {
        games: [{ id: 13, reason: 'x' }],
        message: 'Catan',
      }),
      endTurn('Şu an Game Master’larımızdan Catan bilen yok.'),
    ];

    const table = setup(replies(), {}, []);
    const res = await table.service.reply(atTable, 'ip');
    expect(table.staffService.findGamesKnownInCafe).toHaveBeenCalledWith(2);
    expect(res.games).toEqual([]);
    expect(
      JSON.stringify(table.llm.createMessage.mock.calls[0][0].messages),
    ).toContain('no Game Master here knows it right now');

    const site = setup(replies(), {}, []);
    await site.service.reply({ ...dto('catan var mı'), location: 2 }, 'ip');
    expect(site.staffService.findGamesKnownInCafe).not.toHaveBeenCalled();
    expect(
      site.llm.createMessage.mock.calls[0][0].tools.map(
        (tool: Anthropic.Tool) => tool.name,
      ),
    ).not.toContain('show_button');
  });

  it('does not send table customers to a wizard that is not on their screen', async () => {
    const { service } = setup(new Error('boom'));
    const res = await service.reply(
      { ...dto('selam'), source: AssistantSource.TABLE_QR, location: 2 },
      'ip',
    );
    expect(res.unavailable).toBe(true);
    expect(res.text).toBe(ASSISTANT_TEXTS.tr.fallbackAtTable);
  });

  it('prices cached input tokens at the cache rate', async () => {
    const cached = {
      ...endTurn('ok'),
      usage: {
        input_tokens: 1000,
        cache_read_input_tokens: 10000,
        cache_creation_input_tokens: 0,
        output_tokens: 100,
      },
    } as unknown as Anthropic.Message;
    const { service, logModel, guardService } = setup([cached]);
    await service.reply(dto('selam'), 'ip');
    // (1000 + 10000 x 0,1) x 0,1 $ + 100 x 0,5 $, milyon token başına
    expect(guardService.addSpend).toHaveBeenCalledWith(0.00025);
    expect(logModel.create).toHaveBeenCalledWith(
      expect.objectContaining({ inputTokens: 11000, costUsd: 0.00025 }),
    );
  });

  it('starts the model conversation with the first user message', async () => {
    const { service, llm } = setup([endTurn('ok')]);
    await service.reply(dto('selam'), 'ip');
    expect(llm.createMessage.mock.calls[0][0].messages[0].role).toBe('user');
  });
});

describe('AssistantService.chat', () => {
  const chatDto = (message: string) => ({
    clientId: 'client-123',
    conversationId: 'conversation-1',
    source: AssistantSource.OYUN_VAR_MI,
    message,
  });
  const setup = (replies: Anthropic.Message[] | Error) => {
    const llm = {
      createMessage: jest.fn().mockImplementation(async () => {
        if (replies instanceof Error) throw replies;
        return replies.shift();
      }),
    };
    const guardService = {
      isAvailable: jest.fn().mockResolvedValue(true),
      isRateLimited: jest.fn().mockResolvedValue(false),
      isMeaningless: jest.fn(() => false),
      addSpend: jest.fn().mockResolvedValue(undefined),
    };
    const saved = new Map<string, unknown>();
    const redisService = {
      get: jest.fn(async (key: string) => saved.get(key)),
      set: jest.fn(async (key: string, value: unknown) => {
        saved.set(key, value);
      }),
    };
    const logModel = { create: jest.fn().mockResolvedValue({}) };
    const service = new AssistantService(
      logModel as never,
      llm as never,
      { getCatalog: jest.fn().mockResolvedValue([catan]) } as never,
      guardService as never,
      { getMenu: jest.fn() } as never,
      redisService as never,
      { findGamesKnownInCafe: jest.fn() } as never,
    );
    return { service, llm, saved, logModel };
  };
  const sentMessages = (llm: { createMessage: jest.Mock }, call: number) =>
    llm.createMessage.mock.calls[call][0].messages.map(
      (m: Anthropic.MessageParam) => [
        m.role,
        typeof m.content === 'string'
          ? m.content
          : (m.content as Anthropic.TextBlockParam[]).at(-1)?.text,
      ],
    );

  it('keeps the history on the server, so the browser cannot write the assistant lines', async () => {
    const { service, llm } = setup([
      endTurn('Merhaba!'),
      endTurn('Catan iyi.'),
    ]);
    await service.chat(chatDto('selam'), 'ip');
    await service.chat(chatDto('ne oynayalım'), 'ip');
    expect(sentMessages(llm, 1)).toEqual([
      ['user', 'selam'],
      ['assistant', 'Merhaba!'],
      ['user', 'ne oynayalım'],
    ]);
  });

  it('remembers the cards shown last for "the first one" questions', async () => {
    const { service, saved } = setup([
      toolUse('show_games', {
        games: [{ id: 13, reason: 'Klasik' }],
        message: 'Catan deneyin.',
      }),
    ]);
    await service.chat(chatDto('4 kişiyiz'), 'ip');
    expect(saved.get('assistant-conversation:conversation-1')).toEqual(
      expect.objectContaining({ shownGameIds: [13] }),
    );
  });

  it('writes the conversation id to the log, so a chat can be read in one piece', async () => {
    const { service, logModel } = setup([endTurn('Merhaba!')]);
    await service.chat(chatDto('selam'), 'ip');
    expect(logModel.create).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conversation-1' }),
    );
  });

  it('does not save the message when the assistant could not answer', async () => {
    const { service, saved } = setup(new Error('boom'));
    await service.chat(chatDto('selam'), 'ip');
    expect(saved.size).toBe(0);
  });

  it('keeps separate chats apart', async () => {
    const { service, llm } = setup([endTurn('a'), endTurn('b')]);
    await service.chat(chatDto('selam'), 'ip');
    await service.chat(
      { ...chatDto('merhaba'), conversationId: 'conversation-2' },
      'ip',
    );
    expect(sentMessages(llm, 1)).toEqual([['user', 'merhaba']]);
  });
});
