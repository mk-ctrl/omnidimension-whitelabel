import { useRef, useState, type ReactNode, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

export function useData<T>(path: string, enabled = true, interval?: number) {
  return useQuery({
    queryKey: [path],
    queryFn: () => api<T>(path),
    enabled,
    refetchInterval: interval,
  });
}
export function ErrorBox({ error }: { error: unknown }) {
  return error ? (
    <div className="error" role="alert">
      {error instanceof Error ? error.message : String(error)}
    </div>
  ) : null;
}
export function Page({
  title,
  subtitle,
  action,
  children,
}: {
  title: string;
  subtitle: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="mx-auto max-w-7xl space-y-5 p-5 md:p-8">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
          <p className="muted mt-1">{subtitle}</p>
        </div>
        {action}
      </header>
      {children}
    </section>
  );
}
export function Field({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <label className="field">
      {label}
      {children}
    </label>
  );
}
export function Table({
  headers,
  rows,
  empty = "Nothing here yet.",
}: {
  headers: string[];
  rows: ReactNode[][];
  empty?: string;
}) {
  return (
    <div className="panel !p-0 table-wrap">
      <table>
        <thead>
          <tr>
            {headers.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) => (
                <td key={j}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {!rows.length && <p className="muted p-10 text-center">{empty}</p>}
    </div>
  );
}
export function Status({ value }: { value: string }) {
  return <span className="badge">{value.replaceAll("_", " ")}</span>;
}
export function QueryState({
  query,
}: {
  query: { error: unknown; isPending: boolean; isFetching: boolean };
}) {
  return query.isPending && query.isFetching ? (
    <p className="muted py-3" role="status">
      Loading…
    </p>
  ) : (
    <ErrorBox error={query.error} />
  );
}
export function Metric({
  label,
  value,
  hint,
}: {
  label: string;
  value: ReactNode;
  hint?: string;
}) {
  return (
    <div className="panel">
      <p className="muted text-sm">{label}</p>
      <div className="my-2 text-3xl font-semibold tracking-tight">{value}</div>
      {hint && <p className="muted text-xs">{hint}</p>}
    </div>
  );
}
export function useAction() {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [error, setError] = useState<unknown>(null);
  const [message, setMessage] = useState("");
  async function run(fn: () => Promise<unknown>, success = "Changes saved.") {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    setMessage("");
    try {
      const result = (await fn()) as
        { status?: string; checkoutStatus?: string } | undefined;
      await client.invalidateQueries();
      const state = result?.checkoutStatus ?? result?.status;
      setMessage(
        state &&
          [
            "pending",
            "unknown",
            "processing",
            "creating",
            "dispatching",
          ].includes(state)
          ? `Operation recorded (${state}). Check its status before starting another.`
          : success,
      );
    } catch (err) {
      setError(err);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return {
    busy,
    run,
    feedback: (
      <>
        <ErrorBox error={error} />
        {message && (
          <p className="text-green-700" role="status">
            {message}
          </p>
        )}
      </>
    ),
  };
}
export function Form({
  title,
  children,
  submit,
  busy,
  label = "Save",
}: {
  title: string;
  children: ReactNode;
  submit: (data: FormData) => void;
  busy: boolean;
  label?: string;
}) {
  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    submit(new FormData(event.currentTarget));
  }
  return (
    <form className="panel space-y-4" onSubmit={onSubmit}>
      <h2 className="font-semibold text-base">{title}</h2>
      {children}
      <button className="btn primary" disabled={busy}>
        {busy ? "Working…" : label}
      </button>
    </form>
  );
}
export const value = (form: FormData, key: string) =>
  String(form.get(key) ?? "");
export const format = (number: number | null | undefined) =>
  number == null
    ? "—"
    : new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(
        number,
      );
