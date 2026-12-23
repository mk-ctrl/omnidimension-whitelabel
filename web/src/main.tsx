import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  BrowserRouter,
  NavLink,
  Link,
  Navigate,
  Outlet,
  Route,
  Routes,
} from "react-router";
import {
  QueryClient,
  QueryClientProvider,
  useQueryClient,
} from "@tanstack/react-query";
import {
  AudioLines,
  Bot,
  ChartNoAxesCombined,
  CreditCard,
  FileText,
  LayoutDashboard,
  LogOut,
  Megaphone,
  Phone,
  PhoneCall,
  Users,
} from "lucide-react";
import {
  api,
  getTokens,
  json,
  setExpiryHandler,
  setTokens,
  type Identity,
  type Tokens,
} from "./api";
import { ErrorBox, Field, Form, Page, QueryState, useData, value } from "./ui";
import {
  Dashboard,
  Agents,
  Numbers,
  Campaigns,
  Usage,
  Knowledge,
  Billing,
  Calls,
  Team,
} from "./pages";
import mark from "./tringflow-mark.png";
import "./styles.css";

const client = new QueryClient({
  defaultOptions: {
    queries: { retry: false, staleTime: 10_000 },
    mutations: { retry: false },
  },
});
const groups = [
  {
    label: "Workspace",
    links: [
      ["/", "Overview", LayoutDashboard],
      ["/agents", "Voice agents", Bot],
      ["/calls", "Call history", PhoneCall],
      ["/campaigns", "Campaigns", Megaphone],
    ] as const,
  },
  {
    label: "Configure",
    links: [
      ["/numbers", "Phone numbers", Phone],
      ["/knowledge", "Knowledge files", FileText],
      ["/usage", "Usage", ChartNoAxesCombined],
      ["/billing", "Billing", CreditCard],
      ["/team", "Team", Users],
    ] as const,
  },
];
function Brand() {
  return (
    <div className="flex items-center gap-3 font-semibold tracking-tight">
      <img
        className="size-8 rounded-md bg-white object-contain"
        src={mark}
        alt=""
      />
      TringFlow
    </div>
  );
}
function Auth({
  onAuthenticated,
}: {
  onAuthenticated: (identity: Identity) => void;
}) {
  const [mode, setMode] = useState<"login" | "signup" | "invite">(
    new URLSearchParams(location.search).has("token") ? "invite" : "login",
  );
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [country, setCountry] = useState("IN");
  async function submit(form: FormData) {
    setBusy(true);
    setError(null);
    try {
      const email = value(form, "email"),
        password = value(form, "password");
      const path =
        mode === "login"
          ? "/auth/login"
          : mode === "signup"
            ? "/orgs/signup"
            : "/auth/accept-invitation";
      const body =
        mode === "login"
          ? { email, password }
          : mode === "invite"
            ? { token: value(form, "token"), password }
            : {
                companyName: value(form, "company"),
                country,
                currency: country === "IN" ? "INR" : "USD",
                ownerEmail: email,
                ownerPassword: password,
                ownerPhone: value(form, "phone") || undefined,
              };
      setTokens(await api<Tokens>(path, json("POST", body), false));
      onAuthenticated(await api<Identity>("/auth/me"));
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="grid min-h-screen bg-white lg:grid-cols-2">
      <aside
        className="sidebar relative hidden flex-col justify-between overflow-hidden p-10 text-white lg:flex"
        style={{
          backgroundImage:
            "radial-gradient(600px 400px at 0% 0%, #312e81, transparent 70%)",
        }}
      >
        <Brand />
        <div className="max-w-md space-y-6">
          <AudioLines className="size-12 text-indigo-300" />
          <h2 className="text-4xl font-semibold tracking-tight">
            Your voice AI workspace.
          </h2>
          <p className="leading-relaxed text-white/65">
            Create agents, connect phone numbers, and manage customer
            conversations from a single workspace.
          </p>
          {[
            [Bot, "Build voice agents"],
            [Megaphone, "Manage outbound campaigns"],
            [ChartNoAxesCombined, "Track performance and usage"],
          ].map(([Icon, label]) => {
            const Component = Icon as typeof Bot;
            return (
              <div
                key={String(label)}
                className="flex items-center gap-3 text-white/80"
              >
                <Component className="size-5 text-indigo-300" />
                {String(label)}
              </div>
            );
          })}
        </div>
        <p className="text-xs text-white/40">
          © {new Date().getFullYear()} TringFlow
        </p>
      </aside>
      <main className="flex flex-col justify-center p-6 sm:p-12">
        <div className="mx-auto w-full max-w-md">
          <div className="mb-8 lg:hidden">
            <Brand />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">
            {mode === "login"
              ? "Welcome back"
              : mode === "signup"
                ? "Create your workspace"
                : "Accept invitation"}
          </h1>
          <p className="muted mt-1 mb-6">
            Access your TringFlow voice workspace.
          </p>
          <ErrorBox error={error} />
          <Form
            title={mode === "signup" ? "Workspace details" : "Account details"}
            busy={busy}
            submit={submit}
            label={
              mode === "login"
                ? "Sign in"
                : mode === "signup"
                  ? "Create account"
                  : "Join workspace"
            }
          >
            {mode === "signup" && (
              <>
                <Field label="Company name">
                  <input name="company" required />
                </Field>
                <Field label="Country">
                  <select
                    value={country}
                    onChange={(e) => setCountry(e.target.value)}
                  >
                    <option value="IN">India · INR</option>
                    <option value="US">United States · USD</option>
                  </select>
                </Field>
                <Field label="Phone (international format)">
                  <input name="phone" type="tel" placeholder="+919876543210" />
                </Field>
              </>
            )}
            {mode !== "invite" ? (
              <Field label="Email">
                <input
                  name="email"
                  type="email"
                  required
                  autoComplete="email"
                />
              </Field>
            ) : (
              <Field label="Invitation token">
                <input
                  name="token"
                  required
                  defaultValue={
                    new URLSearchParams(location.search).get("token") || ""
                  }
                />
              </Field>
            )}
            <Field label="Password">
              <input
                name="password"
                type="password"
                minLength={mode === "login" ? 1 : 15}
                maxLength={128}
                required
                autoComplete={
                  mode === "login" ? "current-password" : "new-password"
                }
              />
            </Field>
            {mode !== "login" && (
              <p className="muted text-xs">Use at least 15 characters.</p>
            )}
          </Form>
          <div className="mt-5 flex flex-wrap gap-4 text-sm">
            <button
              className="text-indigo-700"
              onClick={() => {
                setMode(mode === "login" ? "signup" : "login");
                setError(null);
              }}
            >
              {mode === "login" ? "Create an account" : "Sign in instead"}
            </button>
            <button
              className="text-indigo-700"
              onClick={() => {
                setMode("invite");
                setError(null);
              }}
            >
              Join with invitation
            </button>
          </div>
        </div>
      </main>
    </div>
  );
}
function Workspace({ user, logout }: { user: Identity; logout: () => void }) {
  const status = useData<{ status: string }>(
    "/orgs/" + user.orgId + "/status",
    true,
    3000,
  );
  return (
    <div className="flex min-h-screen flex-col md:h-screen md:flex-row">
      <aside className="sidebar flex shrink-0 flex-col text-white md:w-60">
        <div className="flex h-16 items-center px-5">
          <Brand />
        </div>
        <nav
          className="flex gap-4 overflow-x-auto p-3 md:flex-col"
          aria-label="Main navigation"
        >
          {groups.map((group) => (
            <div key={group.label} className="flex gap-1 md:flex-col">
              <p className="mb-1 hidden px-2 text-[11px] font-medium tracking-wider text-white/40 uppercase md:block">
                {group.label}
              </p>
              {group.links.map(([to, label, Icon]) => (
                <NavLink
                  key={to}
                  to={to}
                  end={to === "/"}
                  className={({ isActive }) =>
                    "flex shrink-0 items-center gap-3 rounded-md px-2.5 py-2 text-[13px] font-medium " +
                    (isActive
                      ? "bg-white/10 text-white"
                      : "text-white/65 hover:bg-white/5 hover:text-white")
                  }
                >
                  <Icon className="size-4 text-indigo-300" />
                  {label}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        <div className="mt-auto flex items-center gap-3 border-t border-white/10 p-4">
          <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-indigo-700">
            {user.email[0].toUpperCase()}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs">{user.email}</p>
            <p className="text-xs text-white/50 capitalize">{user.role}</p>
          </div>
          <button onClick={logout} aria-label="Sign out">
            <LogOut className="size-4 text-white/65" />
          </button>
        </div>
      </aside>
      <main className="canvas min-w-0 flex-1 overflow-auto">
        {status.data?.status === "active" ? (
          <Outlet />
        ) : (
          <Page
            title="Setting up your workspace"
            subtitle="Your voice workspace will be ready once provisioning completes."
          >
            <QueryState query={status} />
            <div className="panel">
              <p>
                {status.data?.status === "provisioning_failed"
                  ? "Setup could not be completed. Please contact support."
                  : "Preparing your account…"}
              </p>
            </div>
          </Page>
        )}
      </main>
    </div>
  );
}
function App() {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<Identity | null>(null);
  const [loading, setLoading] = useState(Boolean(getTokens()));
  const [error, setError] = useState<unknown>(null);
  const signOut = () => {
    setTokens(null);
    setUser(null);
    queryClient.clear();
  };
  useEffect(() => {
    setExpiryHandler(signOut);
    if (getTokens())
      api<Identity>("/auth/me")
        .then(setUser)
        .catch(setError)
        .finally(() => setLoading(false));
  }, []);
  async function logout() {
    const token = getTokens()?.refreshToken;
    if (token) {
      try {
        await api("/auth/logout", json("POST", { refreshToken: token }), false);
      } catch {
        /* clear local session */
      }
    }
    signOut();
  }
  if (loading) return <main className="p-10">Loading workspace…</main>;
  if (!user)
    return (
      <>
        <ErrorBox error={error} />
        <Auth
          onAuthenticated={(identity) => {
            setError(null);
            setUser(identity);
          }}
        />
      </>
    );
  return (
    <Routes>
      <Route element={<Workspace user={user} logout={() => void logout()} />}>
        <Route index element={<Dashboard />} />
        <Route path="agents" element={<Agents />} />
        <Route path="numbers" element={<Numbers />} />
        <Route path="campaigns" element={<Campaigns />} />
        <Route path="usage" element={<Usage />} />
        <Route path="knowledge" element={<Knowledge />} />
        <Route path="billing" element={<Billing />} />
        <Route path="calls" element={<Calls />} />
        <Route path="team" element={<Team user={user} />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={client}>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </QueryClientProvider>,
);
