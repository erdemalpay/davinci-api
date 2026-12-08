import { Logger } from '@nestjs/common';
import axios from 'axios';
import { getBggThing } from 'bgg-xml-api-client';
import { getBggHomeShoppingGames, getGameDetails } from './bgg';

jest.mock('bgg-xml-api-client', () => ({ getBggThing: jest.fn() }));
jest.mock('axios', () => ({
  __esModule: true,
  default: { get: jest.fn(), defaults: { headers: { common: {} } } },
}));

const mockedThing = getBggThing as jest.Mock;
const mockedGet = axios.get as jest.Mock;

const azulMiniVersion = {
  objectid: 786670,
  name: 'Azul Mini (Turkish edition)',
  linkedname: 'Azul Mini',
  imageurl: 'https://img/full.png',
  images: { thumb: 'https://img/thumb.png' },
  links: { boardgame: [{ objectid: '230802' }] },
};

// Axios hataları istek başlıklarını (BGG token) taşır
const requestError = () =>
  Object.assign(new Error('Request failed with status code 404'), {
    config: { headers: { Authorization: 'Bearer secret' } },
  });

const loggedText = () =>
  JSON.stringify(
    (['warn', 'error'] as const).map(
      (level) => (Logger.prototype[level] as jest.Mock).mock.calls,
    ),
  );

beforeEach(() => {
  jest.clearAllMocks();
  for (const level of ['warn', 'error'] as const) {
    jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  }
});

describe('getGameDetails', () => {
  it('logs only the message when the thing request fails', async () => {
    mockedThing.mockRejectedValue(requestError());

    expect(await getGameDetails(374173)).toBeUndefined();
    expect(loggedText()).toContain('status code 404');
    expect(loggedText()).not.toContain('secret');
  });

  describe('BGG oyun kaydı varsa', () => {
    beforeEach(() => {
      mockedThing.mockResolvedValue({
        data: {
          item: {
            id: 374173,
            type: 'boardgame',
            name: { type: 'primary', value: 'Star Wars' },
            image: 'i',
            thumbnail: 't',
          },
        },
      });
    });

    it('returns the thing when BGG has it', async () => {
      expect(await getGameDetails(374173)).toEqual({
        _id: 374173,
        name: 'Star Wars',
        expansion: false,
        image: 'i',
        thumbnail: 't',
      });
    });

    it('does not call geekdo when thing exists', async () => {
      await getGameDetails(374173);
      expect(mockedGet).not.toHaveBeenCalled();
    });
  });

  describe('BGG oyun kaydı boşsa baskıya bakar', () => {
    beforeEach(() => {
      mockedThing.mockResolvedValue({ data: {} });
    });

    it('falls back to the version when thing is empty', async () => {
      mockedGet.mockResolvedValue({ data: { item: azulMiniVersion } });

      expect(await getGameDetails(786670)).toEqual({
        _id: 786670,
        name: 'Azul Mini',
        expansion: false,
        image: 'https://img/full.png',
        thumbnail: 'https://img/thumb.png',
      });
      const [url, config] = mockedGet.mock.calls[0];
      expect(url).toBe('https://api.geekdo.com/api/geekitems');
      expect(config.params).toEqual({
        objectid: 786670,
        objecttype: 'version',
      });
    });

    it('marks a version of an expansion as expansion', async () => {
      mockedGet.mockResolvedValue({
        data: {
          item: {
            ...azulMiniVersion,
            links: { boardgameexpansion: [{ objectid: '1' }] },
          },
        },
      });

      expect((await getGameDetails(786670))?.expansion).toBe(true);
    });

    it('falls back to name when linkedname is missing', async () => {
      mockedGet.mockResolvedValue({
        data: { item: { ...azulMiniVersion, linkedname: undefined } },
      });

      expect((await getGameDetails(786670))?.name).toBe(
        'Azul Mini (Turkish edition)',
      );
    });

    it('returns undefined when version lookup fails', async () => {
      mockedGet.mockRejectedValue(new Error('network'));

      expect(await getGameDetails(999999999)).toBeUndefined();
    });

    it('logs only the message so request headers stay out of logs', async () => {
      mockedGet.mockRejectedValue(requestError());

      await getGameDetails(999999999);

      expect(loggedText()).toContain('status code 404');
      expect(loggedText()).not.toContain('secret');
    });

    it('returns undefined when geekdo has no item', async () => {
      mockedGet.mockResolvedValue({ data: null });

      expect(await getGameDetails(999999999)).toBeUndefined();
    });
  });
});

describe('getBggHomeShoppingGames', () => {
  it('logs only the message when the request fails', async () => {
    mockedGet.mockRejectedValue(requestError());

    expect(await getBggHomeShoppingGames()).toEqual({
      games: [],
      errorCount: 1,
    });
    expect(loggedText()).toContain('status code 404');
    expect(loggedText()).not.toContain('secret');
  });
});
