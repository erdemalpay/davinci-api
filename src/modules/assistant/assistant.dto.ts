import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { GameCard } from './assistant-tools';
import {
  AssistantLanguage,
  AssistantSource,
  ASSISTANT_LANGUAGES,
  ASSISTANT_LIMITS,
} from './assistant.constants';

export class ChatMessageDto {
  @IsIn(['user', 'assistant'])
  role: 'user' | 'assistant';

  // Asistan cevapları da geri gönderildiği için sınır cevap uzunluğuna göre;
  // kullanıcı mesajının 300 karakter sınırı servis içinde ayrıca kontrol edilir.
  @IsString()
  @MaxLength(ASSISTANT_LIMITS.maxReplyChars)
  text: string;
}

export class ChatDto {
  // Tarayıcıda üretilen anonim kimlik (ör. crypto.randomUUID()).
  @IsString()
  @Matches(/^[A-Za-z0-9-]{8,64}$/)
  clientId: string;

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

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(ASSISTANT_LIMITS.maxMessages)
  @ValidateNested({ each: true })
  @Type(() => ChatMessageDto)
  messages: ChatMessageDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(ASSISTANT_LIMITS.maxShownGames)
  @IsInt({ each: true })
  shownGameIds?: number[];
}

export interface ChatResponse {
  text: string;
  games: GameCard[];
  unavailable: boolean;
}
