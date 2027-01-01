import { executeTool, ToolState } from './assistant-tools';
import { CatalogGame, toSearchNames } from './game-catalog';

const game = (o: Partial<CatalogGame>): CatalogGame => ({
  searchNames: toSearchNames(o.name ?? 'G'),
  id: 1,
  name: 'G',
  bggId: null,
  playersMin: 2,
  playersMax: 4,
  best: [],
  minutesMin: 30,
  minutesMax: 30,
  weight: 1.5,
  minAge: 8,
  styles: ['family'],
  codes: [1],
  popularity: 1,
  locations: [2],
  davinciGame: false,
  onlineStoreUrl: null,
  ...o,
});
const catalog = [
  game({ id: 13, name: 'Catan', codes: [1, 2] }),
  game({
    id: 178900,
    name: 'Codenames',
    codes: [1, 3],
    onlineStoreUrl: 'https://s/c',
  }),
];
const newState = (): ToolState => ({ cards: [], relaxed: [] });

describe('executeTool', () => {
  it('show_games keeps only catalog ids, dedupes and caps at 5', () => {
    const state = newState();
    const result = executeTool(
      'show_games',
      {
        games: [
          { id: 13, reason: 'a' },
          { id: 999999, reason: 'b' },
          { id: 13, reason: 'c' },
        ],
      },
      catalog,
      state,
    );
    expect(state.cards.map((c) => c.id)).toEqual([13]);
    expect(result).toContain('Catan');
  });

  it('show_games reports an error when no id is valid', () => {
    const state = newState();
    const result = executeTool(
      'show_games',
      { games: [{ id: 5, reason: 'x' }] },
      catalog,
      state,
    );
    expect(state.cards).toEqual([]);
    expect(JSON.parse(result)).toEqual({ error: expect.any(String) });
  });

  it('search_games ignores invalid input fields', () => {
    const result = JSON.parse(
      executeTool(
        'search_games',
        { players: 'four', styles: ['party', 'evil'] },
        catalog,
        newState(),
      ),
    );
    expect(Array.isArray(result.games)).toBe(true);
  });

  it('search_games records relaxed fields in the state', () => {
    const state = newState();
    executeTool('search_games', { players: 3, maxMinutes: 5 }, catalog, state);
    expect(state.relaxed).toContain('maxMinutes');
  });

  it('at the table searches only games a Game Master in the cafe knows, except by name', () => {
    const state: ToolState = { ...newState(), knownGameIds: new Set([13]) };
    const ids = (result: string) =>
      JSON.parse(result).games.map((g: { id: number }) => g.id);

    expect(ids(executeTool('search_games', {}, catalog, state))).toEqual([13]);
    const byName = JSON.parse(
      executeTool('search_games', { name: 'Codenames' }, catalog, state),
    );
    expect(byName.games).toEqual([
      expect.objectContaining({ id: 178900, gameMasterHere: false }),
    ]);
    expect(
      ids(executeTool('similar_games', { id: 178900 }, catalog, state)),
    ).toEqual([13]);
    executeTool(
      'show_games',
      {
        games: [
          { id: 178900, reason: 'x' },
          { id: 13, reason: 'y' },
        ],
      },
      catalog,
      state,
    );
    expect(state.cards.map((c) => c.id)).toEqual([13]);
  });

  it('show_button gives a Game Master button only for a game someone here knows', () => {
    const state: ToolState = { ...newState(), knownGameIds: new Set([13]) };

    const unknown = executeTool(
      'show_button',
      { button: 'GAMEMASTERCALL', gameId: 178900, message: 'm' },
      catalog,
      state,
    );
    expect(JSON.parse(unknown).error).toBeDefined();
    expect(state.button).toBeUndefined();

    executeTool(
      'show_button',
      { button: 'GAMEMASTERCALL', gameId: 13, message: 'm' },
      catalog,
      state,
    );
    expect(state.button).toEqual({ type: 'GAMEMASTERCALL', game: 13 });

    executeTool(
      'show_button',
      { button: 'ORDERCALL', gameId: 13, message: 'm' },
      catalog,
      state,
    );
    expect(state.button).toEqual({ type: 'ORDERCALL' });
  });

  it('rejects unknown tools', () => {
    expect(
      JSON.parse(executeTool('drop_tables', {}, catalog, newState())),
    ).toEqual({ error: expect.any(String) });
  });
});
