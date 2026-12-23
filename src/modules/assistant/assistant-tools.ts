import Anthropic from '@anthropic-ai/sdk';
import { ButtonCallTypeEnum } from '../buttonCall/dto/create-buttonCall.dto';
import {
  AssistantStyle,
  ASSISTANT_STYLES,
  Difficulty,
  DIFFICULTIES,
  ASSISTANT_LIMITS,
} from './assistant.constants';
import {
  CatalogGame,
  RelaxedField,
  SearchQuery,
  searchGames,
  similarGames,
} from './game-catalog';

export interface GameCard {
  id: number;
  name: string;
  image?: string;
  players: string;
  minutes: string;
  weight: number;
  reason: string;
  onlineStoreUrl: string | null;
}

// Sohbette cevabın altında gösterilen çağrı butonu; oyun anlatımı için oyun da gelir.
export interface CallButton {
  type: ButtonCallTypeEnum.GAMEMASTERCALL | ButtonCallTypeEnum.ORDERCALL;
  game?: number;
}

// Bir isteğin araç durumu: ekrana basılan kartlar, buton ve gevşetilen kısıtlar.
export interface ToolState {
  cards: GameCard[];
  relaxed: RelaxedField[];
  button?: CallButton;
  // Masada: kafede şu an çağrı alabilen personelin bildiği oyunlar. Yoksa kısıt yok.
  knownGameIds?: Set<number>;
}

const int = { type: 'integer' };

export const ASSISTANT_TOOLS: Anthropic.Tool[] = [
  {
    name: 'search_games',
    description:
      'Search the café library, best matches first. Use before recommending. Fill in only what the customer said.',
    input_schema: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description:
            'Part of the name of one game. Finds it whatever the other fields say',
        },
        davinciGames: {
          type: 'boolean',
          description: 'Only games published by Da Vinci itself',
        },
        players: int,
        maxMinutes: int,
        difficulty: { type: 'string', enum: [...DIFFICULTIES] },
        styles: {
          type: 'array',
          items: { type: 'string', enum: [...ASSISTANT_STYLES] },
        },
        minAge: { ...int, description: 'Age of the youngest player' },
        excludeIds: { type: 'array', items: int },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'similar_games',
    description: 'Library games similar to the given game.',
    input_schema: {
      type: 'object',
      properties: { id: int, players: int, maxMinutes: int },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'show_games',
    // Liste yerine metin gönderilmesini engeller (yoksa araç ikinci kez çağrılıyor).
    strict: true,
    description:
      'Send your reply together with game cards. The only way to recommend games. Use it only when the customer is choosing a game; rules questions, orders, food and everything else get a plain text reply. Max 5, ids from tool results only, one-sentence reason each in the customer’s language. This ends your turn: call it alone, after every other lookup.',
    input_schema: {
      type: 'object',
      properties: {
        games: {
          type: 'array',
          items: {
            type: 'object',
            properties: { id: int, reason: { type: 'string' } },
            required: ['id', 'reason'],
            additionalProperties: false,
          },
        },
        message: {
          type: 'string',
          description:
            'Your text above the cards. First answer every question in the last message one by one (how long, how many players, do you have it, price, which of the two), then say which game to start with.',
        },
      },
      required: ['games', 'message'],
      additionalProperties: false,
    },
  },
];

const CALL_BUTTONS = [
  ButtonCallTypeEnum.GAMEMASTERCALL,
  ButtonCallTypeEnum.ORDERCALL,
] as const;

// Yalnızca masadaki QR ekranında sunulur: müşteri sohbeti kapatmadan çağırabilsin.
export const BUTTON_TOOL: Anthropic.Tool = {
  name: 'show_button',
  strict: true,
  description:
    'Send your reply together with a call button the customer can press. GAMEMASTERCALL when a Game Master should help (a game explained, rules, bringing a game), with gameId when it is about one game. ORDERCALL when they want to order. This ends your turn: call it alone, after every other lookup.',
  input_schema: {
    type: 'object',
    properties: {
      button: { type: 'string', enum: [...CALL_BUTTONS] },
      gameId: { ...int, description: 'Id from a tool result or the notes' },
      message: { type: 'string', description: 'Your text above the button.' },
    },
    required: ['button', 'message'],
    additionalProperties: false,
  },
};

// Yalnızca masadaki QR ekranında sunulur; sonucu CafeMenuService'ten gelir.
export const MENU_TOOL: Anthropic.Tool = {
  name: 'get_menu',
  description:
    "Food, drinks and entry fees with prices in TL, and today's campaigns at this café.",
  input_schema: { type: 'object', properties: {}, additionalProperties: false },
};

export const RULES_TOOL: Anthropic.Tool = {
  name: 'get_rules',
  description:
    'The rules and FAQ of one game in this café (Turkish or English), and whether it is a heavy game. Use for a rules question about a game or how to play it.',
  input_schema: {
    type: 'object',
    properties: { gameId: { type: 'integer' } },
    required: ['gameId'],
    additionalProperties: false,
  },
};

type Input = Record<string, unknown>;

const posInt = (v: unknown): number | undefined =>
  Number.isInteger(v) && (v as number) > 0 ? (v as number) : undefined;
const intList = (v: unknown): number[] | undefined =>
  Array.isArray(v)
    ? v.filter((x): x is number => Number.isInteger(x))
    : undefined;

const parseSearch = (input: Input): SearchQuery => ({
  name: typeof input.name === 'string' ? input.name : undefined,
  davinciGames: input.davinciGames === true,
  players: posInt(input.players),
  maxMinutes: posInt(input.maxMinutes),
  difficulty: DIFFICULTIES.includes(input.difficulty as Difficulty)
    ? (input.difficulty as Difficulty)
    : undefined,
  styles: Array.isArray(input.styles)
    ? input.styles.filter((s): s is AssistantStyle =>
        ASSISTANT_STYLES.includes(s as AssistantStyle),
      )
    : undefined,
  minAge: posInt(input.minAge),
  excludeIds: intList(input.excludeIds),
});

export const difficultyLabel = (w: number) => {
  if (!w) return 'unknown';
  if (w <= 2) return 'easy';
  return w < 2.8 ? 'medium' : 'hard';
};

// Bazı oyunların süresi ya da oyuncu sayısı girilmemiş (0): müşteriye "0 dk" denmez.
export const range = (min: number, max: number) => {
  if (!max) return '?';
  return min === max ? `${min}` : `${min}-${max}`;
};

const summary = (g: CatalogGame, state: ToolState) => ({
  id: g.id,
  name: g.name,
  players: range(g.playersMin, g.playersMax),
  bestWith: g.best,
  minutes: range(g.minutesMin, g.minutesMax),
  difficulty: difficultyLabel(g.weight),
  minAge: g.minAge,
  styles: g.styles,
  playsAtCafeLastYear: g.popularity,
  ...(state.knownGameIds && {
    gameMasterHere: state.knownGameIds.has(g.id),
  }),
});

const toCard = (g: CatalogGame, reason: string): GameCard => ({
  id: g.id,
  name: g.name,
  image: g.image,
  players: range(g.playersMin, g.playersMax),
  minutes: range(g.minutesMin, g.minutesMax),
  weight: g.weight,
  reason: reason.slice(0, 200),
  onlineStoreUrl: g.onlineStoreUrl,
});

const error = (message: string) => JSON.stringify({ error: message });

// Araç sonucu modele JSON metin olarak döner.
export const executeTool = (
  name: string,
  rawInput: unknown,
  catalog: CatalogGame[],
  state: ToolState,
): string => {
  const input: Input =
    rawInput && typeof rawInput === 'object' ? (rawInput as Input) : {};
  const byId = (id: unknown) => catalog.find((g) => g.id === id);
  // Masada yalnızca kafede bilen biri olan oyunlar önerilir; adıyla aranan oyun yine bulunur.
  const known = (g: CatalogGame) =>
    !state.knownGameIds || state.knownGameIds.has(g.id);
  const toSummary = (g: CatalogGame) => summary(g, state);

  switch (name) {
    case 'search_games': {
      const query = parseSearch(input);
      const { games, relaxed } = searchGames(
        query.name ? catalog : catalog.filter(known),
        query,
      );
      state.relaxed.push(...relaxed.filter((r) => !state.relaxed.includes(r)));
      return JSON.stringify({ games: games.map(toSummary), relaxed });
    }
    case 'similar_games': {
      const { players, maxMinutes } = parseSearch(input);
      const id = posInt(input.id);
      if (!id || !byId(id)) return error('Game is not in the café library.');
      return JSON.stringify({
        games: similarGames(
          catalog.filter((g) => g.id === id || known(g)),
          id,
          { players, maxMinutes },
        ).map(toSummary),
      });
    }
    case 'show_games': {
      const requested = Array.isArray(input.games) ? input.games : [];
      for (const item of requested) {
        if (state.cards.length >= ASSISTANT_LIMITS.maxShowGames) break;
        const entry = item && typeof item === 'object' ? (item as Input) : {};
        const game = byId(entry.id);
        if (!game || !known(game) || state.cards.some((c) => c.id === game.id))
          continue;
        state.cards.push(
          toCard(game, typeof entry.reason === 'string' ? entry.reason : ''),
        );
      }
      if (!state.cards.length) {
        return error(
          'None of these games can be shown: they are not in the café library or no Game Master here knows them. Search first.',
        );
      }
      return `Shown to the customer: ${state.cards
        .map((c) => c.name)
        .join(
          ', ',
        )}. Now write to the customer: first answer everything they asked in their last message (how long, how many players, is it suitable, do you have it), then say which game to start with.`;
    }
    case 'show_button': {
      const type = CALL_BUTTONS.find((b) => b === input.button);
      if (!type) return error('Unknown button.');
      const game = byId(input.gameId);
      if (type === ButtonCallTypeEnum.GAMEMASTERCALL && game && !known(game)) {
        return error(
          'No Game Master in the café knows this game right now. Tell the customer so, without a button.',
        );
      }
      state.button = {
        type,
        ...(type === ButtonCallTypeEnum.GAMEMASTERCALL &&
          game && { game: game.id }),
      };
      return 'Button shown to the customer.';
    }
    default:
      return error(`Unknown tool: ${name}`);
  }
};
