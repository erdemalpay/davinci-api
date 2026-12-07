import { Request } from 'express';
import { AssistantController } from './assistant.controller';
import { AssistantSource } from './assistant.constants';
import { ChatDto } from './assistant.dto';

jest.mock('./assistant-guard.service', () => ({
  AssistantGuardService: class AssistantGuardService {},
}));
jest.mock('./assistant.service', () => ({
  AssistantService: class AssistantService {},
}));

describe('AssistantController.chat', () => {
  const dto: ChatDto = {
    clientId: 'client-123',
    conversationId: 'conversation-1',
    source: AssistantSource.OYUN_VAR_MI,
    message: 'selam',
  };
  const ipFor = (headers: Request['headers']) => {
    const chat = jest.fn();
    const controller = new AssistantController({ chat } as never, {} as never);
    const req = { header: (name: string) => headers[name], ip: '10.0.0.1' };
    controller.chat(dto, req as Request);
    return chat.mock.calls[0][1];
  };

  it('uses the IP set by Cloudflare, not the one the client can send', () => {
    expect(
      ipFor({ 'x-forwarded-for': '6.6.6.6', 'cf-connecting-ip': '1.2.3.4' }),
    ).toBe('1.2.3.4');
  });

  it('ignores x-forwarded-for when Cloudflare is not in front', () => {
    expect(ipFor({ 'x-forwarded-for': '6.6.6.6' })).toBe('10.0.0.1');
  });
});

describe('AssistantController.getAvailability', () => {
  it('tells the sites whether to show the chat', async () => {
    const guard = { isAvailable: jest.fn().mockResolvedValue(false) };
    const controller = new AssistantController({} as never, guard as never);
    expect(await controller.getAvailability()).toEqual({ available: false });
  });
});
