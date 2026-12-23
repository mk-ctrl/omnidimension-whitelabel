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
let sessionVersion = 0;
const pendingKeys = new Map<string, string>();
let onExpired = () => {};
export function setExpiryHandler(handler: () => void) {
  onExpired = handler;
}
export function getTokens() {
  return tokens;
}
export function setTokens(value: Tokens | null) {
  sessionVersion += 1;
  refresh = null;
  pendingKeys.clear();
  persistTokens(value);
}
function persistTokens(value: Tokens | null) {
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
async function authenticatedRequest<T>(
  path: string,
  options: RequestInit = {},
  authenticated = true,
): Promise<T> {
  const initial = authenticated ? tokens?.accessToken : undefined;
  const version = sessionVersion;
  try {
    return await request<T>(path, options, initial);
  } catch (error) {
    if (
      !authenticated ||
      (error as { status?: number }).status !== 401 ||
      !tokens ||
      version !== sessionVersion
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
            if (tokens === previous && version === sessionVersion)
              persistTokens(next);
          })
          .catch((err) => {
            if (
              tokens === previous &&
              version === sessionVersion &&
              err.status === 401
            ) {
              setTokens(null);
              onExpired();
            }
            throw err;
          })
          .finally(() => {
            if (version === sessionVersion) refresh = null;
          });
      }
      await refresh;
    }
    if (version !== sessionVersion) throw error;
    return request<T>(path, options, tokens?.accessToken);
  }
}

// A repeated submission after a transport failure must reuse its original key.
// Keep only a hash of the request body, scoped to the current tab and session.
export async function api<T>(
  path: string,
  options: RequestInit = {},
  authenticated = true,
): Promise<T> {
  const headers = new Headers(options.headers);
  const suppliedKey = headers.get("Idempotency-Key");
  if (!suppliedKey)
    return authenticatedRequest<T>(path, options, authenticated);
  const version = sessionVersion;
  const body =
    options.body instanceof Blob
      ? await options.body.arrayBuffer()
      : new TextEncoder().encode(String(options.body ?? ""));
  const digest = await crypto.subtle.digest("SHA-256", body);
  const fingerprint =
    path +
    ":" +
    Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
  if (version !== sessionVersion)
    throw new Error("Session changed. Please sign in again.");
  const operationKey = pendingKeys.get(fingerprint) ?? suppliedKey;
  pendingKeys.set(fingerprint, operationKey);
  headers.set("Idempotency-Key", operationKey);
  try {
    const result = await authenticatedRequest<T>(
      path,
      { ...options, headers },
      authenticated,
    );
    const state = result as
      { status?: string; checkoutStatus?: string } | undefined;
    const unresolved = [
      "pending",
      "processing",
      "creating",
      "unknown",
      "dispatching",
    ].includes(state?.checkoutStatus ?? state?.status ?? "");
    if (!unresolved && pendingKeys.get(fingerprint) === operationKey)
      pendingKeys.delete(fingerprint);
    return result;
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (
      status &&
      status < 500 &&
      status !== 429 &&
      pendingKeys.get(fingerprint) === operationKey
    )
      pendingKeys.delete(fingerprint);
    throw error;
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
