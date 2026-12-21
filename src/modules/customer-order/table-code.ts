export interface TableCode {
  location: number;
  tableName: string;
}

// Masadaki karekodun adresi. davinci-customer-interface iki biçim üretti:
// ".../2/14" ve ".../<base64url("2|14|tuz")>". Tuz, müşteri sitesinin herkese
// açık kodunda durduğu için güvenlik sağlamaz, burada bakılmaz.
export function parseTableCode(code: string): TableCode | null {
  const path = code
    .trim()
    .replace(/^[a-z]+:\/\/[^/]+/i, '')
    .replace(/[?#].*$/, '')
    .replace(/^\/+|\/+$/g, '');

  const plain = /^(\d+)\/([^/]+)$/.exec(path);
  if (plain) return toTableCode(plain[1], safeDecode(plain[2]));

  if (!/^[\w-]+$/.test(path)) return null;
  const decoded = Buffer.from(path, 'base64url').toString('latin1');
  const parts = decoded.split('|');
  return parts.length === 2 || parts.length === 3
    ? toTableCode(parts[0], parts[1])
    : null;
}

function toTableCode(location: string, tableName: string): TableCode | null {
  return /^\d+$/.test(location) && /^[\w -]{1,20}$/.test(tableName)
    ? { location: Number(location), tableName }
    : null;
}

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return '';
  }
}
