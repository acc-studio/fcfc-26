// The bot's login cookie jar (YTDLP_COOKIES), shared by yt-dlp and by our own
// direct requests (Reddit's post JSON). Pure parsing lives here; the env
// decoding is the only side input.

/**
 * The jar's text from the YTDLP_COOKIES env: either a raw Netscape cookie jar
 * (has tabs/newlines) or, to fit Vercel's env-var size limit, base64 of one.
 */
export function cookieJarText(env: string | undefined = process.env.YTDLP_COOKIES): string | null {
  if (!env) return null;
  return /[\n\t]/.test(env) ? env : Buffer.from(env, 'base64').toString('utf8');
}

interface Cookie {
  domain: string; // leading dot stripped
  includeSubdomains: boolean;
  path: string;
  name: string;
  value: string;
  expires: number; // unix seconds; 0 = session cookie
}

function parseJar(jar: string): Cookie[] {
  const out: Cookie[] = [];
  for (const raw of jar.split(/\r?\n/)) {
    // Browsers export HttpOnly cookies with this prefix on the domain field.
    const line = raw.startsWith('#HttpOnly_') ? raw.slice('#HttpOnly_'.length) : raw;
    if (!line.trim() || line.startsWith('#')) continue;
    const f = line.split('\t');
    if (f.length < 7) continue;
    const [domain, flag, path, , expires, name, ...rest] = f;
    out.push({
      domain: domain.replace(/^\./, '').toLowerCase(),
      includeSubdomains: flag.toUpperCase() === 'TRUE' || domain.startsWith('.'),
      path: path || '/',
      name,
      value: rest.join('\t'),
      expires: Number(expires) || 0,
    });
  }
  return out;
}

/**
 * A `Cookie:` header value for a request to `url`, from the jar's unexpired
 * cookies that domain- and path-match it. Returns '' when none apply.
 */
export function cookieHeader(jar: string | null, url: string, nowSec = Date.now() / 1000): string {
  if (!jar) return '';
  const u = new URL(url);
  const host = u.hostname.toLowerCase();
  return parseJar(jar)
    .filter((c) => (c.expires === 0 || c.expires > nowSec))
    .filter((c) => host === c.domain || (c.includeSubdomains && host.endsWith('.' + c.domain)))
    .filter((c) => u.pathname.startsWith(c.path))
    .map((c) => `${c.name}=${c.value}`)
    .join('; ');
}
