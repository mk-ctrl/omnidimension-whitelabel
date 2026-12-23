export interface Tokens {
  accessToken: string;
  refreshToken: string;
}
export interface Identity {
  userId: string;
  orgId: string;
  email: string;
  role: "owner" | "editor";
}
let tokens: Tokens | null = null;
try {
  tokens = JSON.parse(sessionStorage.getItem("tringflow-session") || "null");
} catch {
  /* inaccessible storage */
}
let refresh: Promise<void> | null = null;
let onExpired = () => {};
export function setExpiryHandler(handler: () => void) {
  onExpired = handler;
}
export function getTokens() {
  return tokens;
}
export function setTokens(value: Tokens | null) {
  tokens = value;
  try {
    if (value)
      sessionStorage.setItem("tringflow-session", JSON.stringify(value));
    else sessionStorage.removeItem("tringflow-session");
  } catch {
    /* session remains available in memory */
  }
}
async function request<T>(
  path: string,
  options: RequestInit = {},
  access?: string,
): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && typeof options.body === "string")
    headers.set("Content-Type", "application/json");
  if (access) headers.set("Authorization", "Bearer " + access);
  const response = await fetch("/api" + path, { ...options, headers });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw Object.assign(
      new Error(payload.error || "Request failed (" + response.status + ")"),
      { status: response.status },
    );
  }
  return response.status === 204 ? (undefined as T) : response.json();
}
export async function api<T>(
  path: string,
  options: RequestInit = {},
  authenticated = true,
): Promise<T> {
  const initial = authenticated ? tokens?.accessToken : undefined;
  try {
    return await request<T>(path, options, initial);
  } catch (error) {
    if (
      !authenticated ||
      (error as { status?: number }).status !== 401 ||
      !tokens
    )
      throw error;
    if (initial === tokens.accessToken) {
      if (!refresh) {
        const previous = tokens;
        refresh = request<Tokens>(
          "/auth/refresh",
          json("POST", { refreshToken: previous.refreshToken }),
        )
          .then((next) => {
            if (tokens === previous) setTokens(next);
          })
          .catch((err) => {
            if (tokens === previous && err.status === 401) {
              setTokens(null);
              onExpired();
            }
            throw err;
          })
          .finally(() => {
            refresh = null;
          });
      }
      await refresh;
    }
    return request<T>(path, options, tokens?.accessToken);
  }
}
export const json = (
  method: string,
  body?: unknown,
  key?: string,
): RequestInit => ({
  method,
  body: body === undefined ? undefined : JSON.stringify(body),
  headers: key ? { "Idempotency-Key": key } : undefined,
});
export const id = encodeURIComponent;
