const TIMEOUT_MS = 10_000;
const MAX_BODY_BYTES = 5 * 1024 * 1024;
const SAFE_HEADERS = ['content-type', 'cache-control', 'x-robots-tag', 'retry-after'];
const SLUG = '[a-z0-9]+(?:-[a-z0-9]+)*';
const ALLOWED_PATH = new RegExp(`^(?:${SLUG}/?|authors/${SLUG}/?|sitemap\\.xml|robots\\.txt|llms\\.txt)$`);

function requestPath(req) {
  // Inspect the raw path: URL parsing would normalize traversal before validation.
  return (req.url || '').split('?')[0];
}

function isBlogRequest(req) {
  const path = requestPath(req);
  return path === '/blog' || path.startsWith('/blog/');
}

function fail(req, res, status, message, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(req.method === 'HEAD' ? undefined : message);
}

async function proxyBlog(req, res, canonicalHost) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return fail(req, res, 405, 'Method not allowed', { Allow: 'GET, HEAD' });
  }

  const hostedSlug = process.env.AUTOSEO_HOSTED_SLUG || '';
  if (hostedSlug.length !== 32 || !/^[a-f0-9]{32}$/.test(hostedSlug)) {
    return fail(req, res, 404, 'Not found');
  }

  const path = requestPath(req);
  if (path === '/blog') {
    const queryIndex = req.url.indexOf('?');
    res.writeHead(308, { Location: '/blog/' + (queryIndex < 0 ? '' : req.url.slice(queryIndex)) });
    return res.end();
  }
  const suffix = path.slice('/blog/'.length);
  if (!path.startsWith('/blog/') || (suffix !== '' && !ALLOWED_PATH.test(suffix)) || /[^a-z0-9/.-]/.test(suffix)) {
    return fail(req, res, 404, 'Not found');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const onClose = () => controller.abort();
  res.once('close', onClose);
  try {
    // Nothing from the caller (including query, cookies or auth) goes upstream.
    const upstream = await fetch(`https://timetopost.co/hosted/${hostedSlug}/${suffix.replace(/\/$/, '')}`, {
      method: req.method,
      redirect: 'manual',
      signal: controller.signal,
      headers: {
        'X-TTP-Forwarded-Host': canonicalHost,
        'X-Forwarded-Host': canonicalHost,
        'X-TTP-Forwarded-Prefix': '/blog',
        'X-Forwarded-Prefix': '/blog',
      },
    });
    if (upstream.status >= 300 && upstream.status < 400) {
      controller.abort();
      return fail(req, res, 502, 'Bad gateway');
    }

    const headers = { 'X-Content-Type-Options': 'nosniff' };
    for (const name of SAFE_HEADERS) {
      const value = upstream.headers.get(name);
      if (value) headers[name] = value;
    }
    // Buffer the bounded native response before sending headers so body I/O
    // failures still return 502, rather than a truncated successful document.
    const chunks = [];
    let size = 0;
    if (req.method === 'HEAD') {
      await upstream.body?.cancel();
    } else if (upstream.body) {
      for await (const chunk of upstream.body) {
        size += chunk.byteLength;
        if (size > MAX_BODY_BYTES) throw new Error('Hosted response too large');
        chunks.push(Buffer.from(chunk));
      }
    }
    res.writeHead(upstream.status, headers);
    res.end(req.method === 'HEAD' ? undefined : Buffer.concat(chunks));
  } catch {
    controller.abort();
    if (!res.destroyed) fail(req, res, 502, 'Bad gateway');
  } finally {
    clearTimeout(timer);
    res.removeListener('close', onClose);
  }
}

export { isBlogRequest, proxyBlog };
