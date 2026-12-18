import { Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import * as config from 'config';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { RedisKeys } from '../redis/redis.dto';
import { RedisService } from '../redis/redis.service';
import { ASSISTANT_LIMITS, RULESPAL_API_URL } from './assistant.constants';

export interface GameRules {
  // RulesPal'daki adı: cevapta anılır, yanlış BGG bağlantısı fark edilir.
  name: string;
  rules: string;
  faq: string;
}

// rules: null = RulesPal'da bu oyunun kuralı yok.
interface CachedRules {
  rules: GameRules | null;
}

interface RulesPalGame {
  bggid: number;
  code: string;
  name: string;
}

interface RulesPalFaq {
  entries?: { question: string; answer: string }[];
}

// Da Vinci'nin kendi oyunlarının Türkçe kural kitapları (src/rulebooks, build ile dist/rulebooks).
const RULEBOOKS_DIR = path.join(__dirname, '..', '..', 'rulebooks');

// RulesPal varsayılan Python kimliğini reddediyor; kendimizi tanıtıyoruz.
const USER_AGENT = 'DaVinciBoardGame-Assistant/1.0';

// SSS sınıra kadar tam girdilerle doldurulur, girdi ortadan kesilmez.
const formatFaq = (entries: RulesPalFaq['entries'] = []): string => {
  let faq = '';
  for (const { question, answer } of entries) {
    const entry = `Q: ${question}\nA: ${answer}`;
    const next = faq ? `${faq}\n\n${entry}` : entry;
    if (next.length > ASSISTANT_LIMITS.faqMaxChars) break;
    faq = next;
  }
  return faq;
};

@Injectable()
export class GameRulesService {
  private readonly logger = new Logger(GameRulesService.name);
  readonly enabled =
    config.has('assistantRulesEnabled') &&
    config.get<boolean>('assistantRulesEnabled');

  constructor(private readonly redisService: RedisService) {}

  // Türkçe kural kitabı varsa o kullanılır; yoksa RulesPal.
  // RulesPal'a ulaşılamazsa null döner ve önbelleğe yazılmaz; sonraki soruda yeniden denenir.
  async getRules(bggId: number, name: string): Promise<GameRules | null> {
    const rulebook = await this.readRulebook(bggId);
    if (rulebook !== null) return { name, rules: rulebook, faq: '' };

    const key = `${RedisKeys.AssistantRules}:${bggId}`;
    const cached = await this.readCache(key);
    if (cached) return cached.rules;

    let rules: GameRules | null;
    try {
      rules = await this.fetchRules(bggId, name);
    } catch (error) {
      this.logger.warn(
        `Failed to fetch rules for BGG ${bggId}: ${error?.message}`,
      );
      return null;
    }
    // Çoğu zaman oyun panelde yanlış BGG baskısına bağlıdır.
    if (!rules) this.logger.warn(`No rules on RulesPal for BGG ${bggId}`);
    await this.writeCache(key, { rules });
    return rules;
  }

  // Dosya yoksa null; önbelleğe alınmaz, disk okuması ucuzdur ve yeni eklenen dosya hemen görünür.
  private async readRulebook(bggId: number): Promise<string | null> {
    try {
      return await fs.promises.readFile(
        path.join(RULEBOOKS_DIR, `${bggId}.md`),
        'utf8',
      );
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        this.logger.warn(
          `Failed to read rulebook for BGG ${bggId}: ${error?.message}`,
        );
      }
      return null;
    }
  }

  private async fetchRules(
    bggId: number,
    name: string,
  ): Promise<GameRules | null> {
    const game = await this.findGame(bggId, name);
    if (!game) return null;
    // Kod dış servisten gelir: adrese kodlanarak eklenir.
    const code = encodeURIComponent(game.code);
    const [rules, faq] = await Promise.all([
      this.get<string>(`${RULESPAL_API_URL}/${code}/rules`, 'text'),
      this.get<RulesPalFaq>(`${RULESPAL_API_URL}/${code}/faq`),
    ]);
    if (rules === null) return null;
    return {
      name: game.name,
      rules: rules.slice(0, ASSISTANT_LIMITS.rulesMaxChars),
      faq: formatFaq(faq?.entries),
    };
  }

  // RulesPal sayı biçimli oyun kodunu BGG numarasından önce çözer (ör. "13" adlı oyun
  // Catan'ın BGG numarasıyla aynı); numara tutmazsa oyun adıyla aranır.
  private async findGame(
    bggId: number,
    name: string,
  ): Promise<RulesPalGame | null> {
    const game = await this.get<RulesPalGame>(`${RULESPAL_API_URL}/${bggId}`);
    if (!game || game.bggid === bggId) return game;
    const found = await this.get<{ games: RulesPalGame[] }>(
      `${RULESPAL_API_URL}?q=${encodeURIComponent(name)}`,
    );
    return found?.games.find((g) => g.bggid === bggId) ?? null;
  }

  // 404 = RulesPal'da yok; diğer hatalar çağırana gider.
  private async get<T>(
    url: string,
    responseType: 'json' | 'text' = 'json',
  ): Promise<T | null> {
    try {
      const { data } = await axios.get<T>(url, {
        timeout: ASSISTANT_LIMITS.rulesTimeoutMs,
        maxContentLength: ASSISTANT_LIMITS.rulesMaxBytes,
        responseType,
        headers: { 'User-Agent': USER_AGENT },
      });
      return data;
    } catch (error) {
      if (error?.response?.status === 404) return null;
      throw error;
    }
  }

  private async readCache(key: string): Promise<CachedRules | null> {
    try {
      return await this.redisService.get(key);
    } catch (error) {
      this.logger.warn(`Failed to read rules from Redis: ${error?.message}`);
      return null;
    }
  }

  private async writeCache(key: string, value: CachedRules): Promise<void> {
    try {
      await this.redisService.set(
        key,
        value,
        ASSISTANT_LIMITS.rulesCacheSeconds,
      );
    } catch (error) {
      this.logger.warn(`Failed to cache rules in Redis: ${error?.message}`);
    }
  }
}
