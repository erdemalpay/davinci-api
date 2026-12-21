import { Request } from 'express';

// API Cloudflare arkasında: bu başlığı Cloudflare yazar, istemci değiştiremez.
// x-forwarded-for kullanılmaz, çünkü ilk değerini istemci belirleyebilir.
export const clientIp = (req: Request): string =>
  req.header('cf-connecting-ip') ?? req.ip;
