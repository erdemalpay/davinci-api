import {
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import { CallButton, GameCard } from './assistant-tools';
import {
  AssistantLanguage,
  AssistantSource,
  ASSISTANT_LANGUAGES,
  ASSISTANT_LIMITS,
} from './assistant.constants';

export interface ChatMessage {
  role: 'user' | 'assistant';
  text: string;
}

export class ChatDto {
  // Tarayıcıda üretilen anonim kimlik (ör. crypto.randomUUID()).
  @IsString()
  @Matches(/^[A-Za-z0-9-]{8,64}$/)
  clientId: string;

  // Sohbet açılınca tarayıcıda üretilir; geçmiş sunucuda bu kimlikle tutulur.
  // Tarayıcı geçmişi göndermez, bu yüzden asistanın ağzından sahte mesaj eklenemez.
  @IsString()
  @Matches(/^[A-Za-z0-9-]{8,64}$/)
  conversationId: string;

  @IsEnum(AssistantSource)
  source: AssistantSource;

  // Ekranda seçili dil; verilmezse Türkçe.
  @IsOptional()
  @IsIn(ASSISTANT_LANGUAGES)
  language?: AssistantLanguage;

  // Müşterinin bulunduğu şube; verilirse sadece o şubedeki oyunlar önerilir.
  @IsOptional()
  @IsInt()
  location?: number;

  // Sınır 300'den geniş: uzun mesaja servis "kısaltın" diye cevap verir.
  @IsString()
  @MaxLength(ASSISTANT_LIMITS.maxReplyChars)
  message: string;
}

// Servisin modele sorduğu sohbet: geçmiş ve ekrandaki kartlar sunucudan gelir.
export interface ChatInput extends Omit<ChatDto, 'conversationId' | 'message'> {
  // Yalnızca loga yazılır; eval gibi sunucu dışı çağrılarda yoktur.
  conversationId?: string;
  messages: ChatMessage[];
  shownGameIds?: number[];
}

export interface Conversation {
  messages: ChatMessage[];
  shownGameIds: number[];
}

export interface ChatResponse {
  text: string;
  games: GameCard[];
  button?: CallButton;
  unavailable: boolean;
}
