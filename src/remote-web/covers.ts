// Cover thumbnails for the remote page, as blob: URLs from authorized fetches (ADR-595).

/**
 * One fetch per cover while it succeeds or the cover doesn't exist (404). Any other failure
 * (rate limited, offline, a server error) is forgotten, so the next render asks again instead of
 * showing no cover for the rest of the session.
 */
export function coverCache(
  get: (key: string) => Promise<Response>,
): (key: string) => Promise<string | null> {
  const cache = new Map<string, Promise<string | null>>();
  return (key) => {
    let url = cache.get(key);
    if (!url) {
      url = get(key)
        .then(async (r) => {
          if (r.ok) return URL.createObjectURL(await r.blob());
          if (r.status !== 404) cache.delete(key);
          return null;
        })
        .catch(() => {
          cache.delete(key);
          return null;
        });
      cache.set(key, url);
    }
    return url;
  };
}
