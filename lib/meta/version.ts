// Upgrade Graph and Marketing API together after verifying reads and ad payloads.
// A stale deployment variable must never downgrade individual requests.
export const META_API_VERSION = "v27.0";

/** Build a Graph endpoint or rebase a Meta paging.next link without losing its cursor. */
export function metaGraphUrl(path: string, video = false): URL {
  const origin = video ? "https://graph-video.facebook.com" : "https://graph.facebook.com";
  let url: URL;
  try {
    url = new URL(path, origin);
  } catch {
    // URL constructor errors may include the whole input, including a paging token.
    throw new Error("Ungültige Meta-Graph-URL.");
  }
  if (url.protocol !== "https:" || url.origin !== origin || url.username || url.password) {
    throw new Error("Ungültige Meta-Graph-URL.");
  }
  const endpoint = url.pathname.replace(/^\/+/, "").replace(/^(?:v\d+\.\d+(?:\/+|$))+/, "");
  url.pathname = `/${META_API_VERSION}/${endpoint}`;
  // Paging links can echo a token. Callers authenticate each request separately.
  if (url.searchParams.has("access_token")) url.searchParams.delete("access_token");
  return url;
}
