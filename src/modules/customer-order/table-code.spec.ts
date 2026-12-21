import { parseTableCode } from './table-code';

const encoded = (text: string) => Buffer.from(text).toString('base64url');

describe('parseTableCode', () => {
  it.each([
    ['https://menu.example.com/2/14', '14'],
    ['https://menu.example.com/2/14/?x=1', '14'],
    [`https://menu.example.com/${encoded('2|14|salt')}`, '14'],
    ['https://menu.example.com/2/Bar%201', 'Bar 1'],
  ])('reads the table from %s', (code, tableName) => {
    expect(parseTableCode(code)).toEqual({ location: 2, tableName });
  });

  it.each([
    '',
    'https://example.com',
    'https://example.com/a/b/c',
    'https://menu.example.com/2/%E0%A4%A',
    encoded('merhaba'),
    encoded('x|14|salt'),
  ])('rejects %p', (code) => {
    expect(parseTableCode(code)).toBeNull();
  });
});
