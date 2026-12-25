import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { api, id, json, type Identity } from "./api";
import {
  Page,
  Field,
  Form,
  Metric,
  QueryState,
  Status,
  Table,
  useAction,
  useData,
  value,
  format,
} from "./ui";
import type {
  AgentSummary,
  AgentDetail,
  CatalogVoice,
  TestCallResult,
  OwnedNumber,
  AvailableNumber,
  VerificationStatus,
  VerificationStep,
  VerificationStepResult,
  Campaign,
  CampaignProgress,
  OrganizationUsage,
  KnowledgeFile,
  CallSummary,
  CallDetail,
  CampaignContactResult,
} from "../../src/omnidimension/types";

type Summary = {
  currency: string;
  recordedMinutes: number;
  linesPurchased: number;
};
const key = () => crypto.randomUUID();
const usDollar = (n: number | null | undefined) =>
  n == null ? "—" : "$" + format(n);
const useAgents = () =>
  useData<{ agents: AgentSummary[]; total: number }>("/agents?pageSize=100");
const useNumbers = () =>
  useData<{ numbers: OwnedNumber[] }>("/numbers?pageSize=100");
const pageSize = 30;
const pageQuery = (page: number) => `page=${page}&pageSize=${pageSize}`;
function Pagination({ page, hasNext, change }: { page: number; hasNext: boolean; change: (page: number) => void }) {
  if (page === 1 && !hasNext) return null;
  return (
    <nav aria-label="Pagination" className="flex items-center gap-2">
      <button className="btn" disabled={page <= 1} onClick={() => change(page - 1)}>Previous</button>
      <span>Page {page}</span>
      <button className="btn" disabled={!hasNext} onClick={() => change(page + 1)}>Next</button>
    </nav>
  );
}
function AgentSelect({
  agents,
  name = "agentId",
}: {
  agents: AgentSummary[];
  name?: string;
}) {
  return (
    <select name={name} required>
      <option value="">Choose an agent</option>
      {agents.map((a) => (
        <option key={a.id} value={a.id}>
          {a.name}
        </option>
      ))}
    </select>
  );
}
export function Dashboard() {
  const summary = useData<Summary>("/billing/summary"),
    usage = useData<OrganizationUsage>("/billing/usage"),
    agents = useAgents();
  const calls = useData<{ calls: CallSummary[] }>("/calls?pageSize=5");
  return (
    <Page
      title="Overview"
      subtitle="Manage your voice AI workspace and monitor activity."
      action={
        <Link className="btn primary" to="/agents">
          Create an agent
        </Link>
      }
    >
      <QueryState query={summary} />
      <QueryState query={usage} />
      <QueryState query={agents} />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Metric label="Voice agents" value={format(agents.data?.total)} />
        <Metric
          label="Recorded minutes"
          value={format(summary.data?.recordedMinutes)}
          hint="Allocated entitlement"
        />
        <Metric
          label="Call lines"
          value={format(summary.data?.linesPurchased)}
        />
        <Metric label="Calls this month" value={format(usage.data?.calls)} />
      </div>
      <div className="panel">
        <h2 className="mb-3 font-semibold">Get started</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          {[
            [
              "/agents",
              "Create an AI agent",
              "Configure instructions and greetings.",
            ],
            [
              "/numbers",
              "Connect a phone number",
              "Discover inventory and manage verification.",
            ],
            [
              "/campaigns",
              "Build a campaign",
              "Organize an outbound contact list.",
            ],
          ].map(([to, title, desc]) => (
            <Link
              key={to}
              className="rounded-lg border border-zinc-200 p-4 hover:border-indigo-400"
              to={to}
            >
              <p className="font-semibold text-indigo-700">{title} →</p>
              <p className="muted mt-2 text-xs">{desc}</p>
            </Link>
          ))}
        </div>
      </div>
      <h2 className="font-semibold">Recent calls</h2>
      <QueryState query={calls} />
      <Table
        headers={["Agent", "Status", "Duration"]}
        rows={(calls.data?.calls ?? []).map((c) => [
          c.agentName,
          <Status value={c.status} />,
          c.durationSeconds == null ? "—" : c.durationSeconds + " sec",
        ])}
      />
    </Page>
  );
}
export function Agents() {
  const [page, setPage] = useState(1);
  const list = useData<{ agents: AgentSummary[]; total: number }>("/agents?" + pageQuery(page)),
    [selected, setSelected] = useState(""),
    detail = useData<AgentDetail>("/agents/" + id(selected), Boolean(selected));
  const action = useAction();
  const [showForm, setShowForm] = useState(false);
  const voices = useData<{ voices: CatalogVoice[] }>(
    "/catalog/voices?pageSize=100",
  );
  const [testCall, setTestCall] = useState("");
  const call = useData<{ status: string; result: TestCallResult | null }>(
    "/test-calls/" + id(testCall),
    Boolean(testCall),
    3000,
  );
  return (
    <Page
      title="Voice agents"
      subtitle="Build and manage conversational AI agents."
      action={
        <button
          className="btn primary"
          onClick={() => {
            setSelected("");
            setShowForm(true);
          }}
        >
          New agent
        </button>
      }
    >
      {action.feedback}
      <QueryState query={list} />
      <Table
        headers={["Name", "Status", "Actions"]}
        rows={(list.data?.agents ?? []).map((a) => [
          a.name,
          <Status value={a.status} />,
          <button
            className="btn"
            onClick={() => {
              setSelected(a.id);
              setShowForm(true);
            }}
          >
            Configure
          </button>,
        ])}
      />
      <Pagination page={page} hasNext={page * pageSize < (list.data?.total ?? 0)} change={setPage} />
      {showForm && (
        <>
          <QueryState query={detail} />
          {(!selected || detail.data) && (
            <Form
              key={selected || "new"}
              title={selected ? "Edit agent" : "Create agent"}
              busy={action.busy}
              submit={(form) =>
                void action.run(async () => {
                  const existingVoice = detail.data?.voice;
                  const voiceChoice = value(form, "voice");
                  const chosenVoice = voices.data?.voices.find(
                    (voice) =>
                      JSON.stringify([voice.provider, voice.name]) ===
                      voiceChoice,
                  );
                  const voice = chosenVoice
                    ? {
                        provider: chosenVoice.provider,
                        voiceId: chosenVoice.name,
                        speechSpeed: Number(value(form, "speechSpeed")),
                      }
                    : existingVoice
                      ? {
                          ...existingVoice,
                          speechSpeed: Number(value(form, "speechSpeed")),
                        }
                      : undefined;
                  const settings = {
                    name: value(form, "name"),
                    welcomeMessage: value(form, "greeting"),
                    languages: value(form, "languages")
                      .split(",")
                      .map((s) => s.trim())
                      .filter(Boolean),
                    callType: value(form, "direction"),
                    voice,
                    instructions:
                      selected && detail.data
                        ? detail.data.instructions.map((section, index) => ({
                            ...section,
                            title: value(form, "title" + index),
                            body: value(form, "body" + index),
                            enabled: form.has("enabled" + index),
                          }))
                        : [
                            {
                              title: "Purpose",
                              body: value(form, "instructions"),
                              enabled: true,
                            },
                          ],
                  };
                  if (selected)
                    await api(
                      "/agents/" + id(selected),
                      json("PATCH", settings),
                    );
                  else await api("/agents", json("POST", settings, key()));
                  setShowForm(false);
                  setSelected("");
                })
              }
              label={selected ? "Save agent" : "Create agent"}
            >
              <Field label="Name">
                <input name="name" required defaultValue={detail.data?.name} />
              </Field>
              <Field label="Greeting">
                <input
                  name="greeting"
                  defaultValue={detail.data?.welcomeMessage}
                />
              </Field>
              {!selected ? (
                <Field label="Instructions">
                  <textarea name="instructions" rows={5} required />
                </Field>
              ) : (
                detail.data?.instructions.map((section, index) => (
                  <div
                    key={index}
                    className="space-y-2 rounded-lg border border-zinc-200 p-3"
                  >
                    <Field label="Instruction title">
                      <input
                        name={"title" + index}
                        required
                        defaultValue={section.title}
                      />
                    </Field>
                    <Field label="Instructions">
                      <textarea
                        name={"body" + index}
                        rows={4}
                        required
                        defaultValue={section.body}
                      />
                    </Field>
                    <label className="flex gap-2">
                      <input
                        name={"enabled" + index}
                        type="checkbox"
                        defaultChecked={section.enabled}
                      />
                      Enabled
                    </label>
                  </div>
                ))
              )}
              <Field label="Languages (comma separated)">
                <input
                  name="languages"
                  defaultValue={detail.data?.languages.join(", ") || "English"}
                  required
                />
              </Field>
              <Field label="Call direction">
                <select
                  name="direction"
                  defaultValue={detail.data?.callType || "outgoing"}
                >
                  <option value="outgoing">Outbound</option>
                  <option value="incoming">Inbound</option>
                </select>
              </Field>
              <QueryState query={voices} />
              <Field label="Voice">
                <select name="voice" defaultValue="">
                  <option value="">
                    {detail.data?.voice
                      ? `Keep ${detail.data.voice.voiceId}`
                      : "Provider default"}
                  </option>
                  {voices.data?.voices.map((voice) => (
                    <option
                      key={voice.provider + voice.name}
                      value={JSON.stringify([voice.provider, voice.name])}
                    >
                      {voice.displayName} ({voice.provider})
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Speech speed">
                <input
                  name="speechSpeed"
                  type="number"
                  min="0.5"
                  max="2"
                  step="0.1"
                  defaultValue={detail.data?.voice?.speechSpeed ?? 1}
                  required
                />
              </Field>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setShowForm(false);
                  setSelected("");
                }}
              >
                Cancel
              </button>
              {selected && (
                <button
                  type="button"
                  className="btn text-red-700 ml-2"
                  disabled={action.busy}
                  onClick={() => {
                    if (confirm("Delete this agent?"))
                      void action.run(async () => {
                        await api("/agents/" + id(selected), {
                          method: "DELETE",
                        });
                        setSelected("");
                        setShowForm(false);
                      });
                  }}
                >
                  Delete agent
                </button>
              )}
            </Form>
          )}
        </>
      )}
      {selected && detail.data && (
        <Form
          title={`Test ${detail.data.name}`}
          busy={action.busy}
          label="Dispatch test call"
          submit={(form) => {
            if (!confirm("Dispatch a test call to this phone number?")) return;
            void action.run(async () => {
              const result = await api<{ id: string; status: string }>(
                "/agents/" + id(selected) + "/test-calls",
                json("POST", { phoneNumber: value(form, "phone") }, key()),
              );
              setTestCall(result.id);
            }, "Test call recorded. Check the dispatch status below.");
          }}
        >
          <Field label="Destination number">
            <input
              name="phone"
              type="tel"
              required
              pattern="\+[1-9][0-9]{6,14}"
              placeholder="+15551234567"
            />
          </Field>
        </Form>
      )}
      {testCall && (
        <div className="panel space-y-3">
          <h2 className="font-semibold">Test call status</h2>
          <QueryState query={call} />
          {call.data && (
            <>
              <Status value={call.data.status} />
              {call.data.result && (
                <>
                  <p>Outcome: {call.data.result.status}</p>
                  {call.data.result.transcript.map((line, index) => (
                    <p key={index}>
                      <strong>{line.speaker}</strong> · {line.text}
                    </p>
                  ))}
                </>
              )}
            </>
          )}
        </div>
      )}
    </Page>
  );
}
export function Numbers() {
  const [page, setPage] = useState(1);
  const [inventoryPage, setInventoryPage] = useState(1);
  const list = useData<{ numbers: OwnedNumber[]; hasMore: boolean }>("/numbers?" + pageQuery(page)),
    agents = useAgents(),
    carrierList = useData<{ carriers: VerificationStatus[] }>(
      "/numbers/verification",
    );
  const [chosenCarrier, setCarrier] = useState<VerificationStatus | null>(null),
    [search, setSearch] = useState(false),
    [step, setStep] = useState("");
  const [result, setResult] = useState<VerificationStepResult | null>(null);
  const action = useAction();
  const carrier =
    carrierList.data?.carriers.find(
      (c) =>
        c.region === chosenCarrier?.region &&
        c.carrier === chosenCarrier?.carrier,
    ) ?? chosenCarrier;
  const params = carrier
    ? new URLSearchParams({
        region: carrier.region,
        carrier: carrier.carrier,
      }).toString()
    : "";
  const inventory = useData<{ numbers: AvailableNumber[]; total: number }>(
    "/numbers/search?" + params + "&" + pageQuery(inventoryPage),
    Boolean(carrier && search && carrier.canPurchase),
  );
  const requirements = useData<{ steps: VerificationStep[] }>(
    "/numbers/verification/requirements?" + params,
    Boolean(carrier),
  );
  const current = requirements.data?.steps.find((s) => s.step === step);
  return (
    <Page
      title="Phone numbers"
      subtitle="Manage owned numbers, carrier verification, and inventory."
    >
      {action.feedback}
      <QueryState query={list} />
      <Table
        headers={["Number", "Region", "Assigned agent", "Actions"]}
        rows={(list.data?.numbers ?? []).map((n) => [
          n.phoneNumber,
          n.region || "—",
          agents.data?.agents.find((a) => a.id === n.agentId)?.name ||
            "Unassigned",
          <div className="flex gap-2">
            <select
              className="control"
              aria-label="Assign agent"
              value={n.agentId || ""}
              disabled={action.busy}
              onChange={(e) =>
                void action.run(() =>
                  api(
                    "/numbers/" + id(n.id) + "/agent",
                    e.target.value
                      ? json("PUT", { agentId: e.target.value })
                      : { method: "DELETE" },
                  ),
                )
              }
            >
              <option value="">Unassigned</option>
              {agents.data?.agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
            <button
              className="btn text-red-700"
              disabled={action.busy}
              onClick={() => {
                if (confirm("Release this number?"))
                  void action.run(() =>
                    api("/numbers/" + id(n.id), { method: "DELETE" }),
                  );
              }}
            >
              Release
            </button>
          </div>,
        ])}
      />
      <Pagination page={page} hasNext={Boolean(list.data?.hasMore)} change={setPage} />
      <h2 className="font-semibold">Carriers and verification</h2>
      <QueryState query={carrierList} />
      <div className="grid gap-3 sm:grid-cols-2">
        {(carrierList.data?.carriers ?? []).map((c) => (
          <button
            key={c.region + c.carrier}
            className="panel text-left hover:border-indigo-400"
            onClick={() => {
              setCarrier(c);
              setInventoryPage(1);
              setSearch(false);
              setStep(c.nextStep || "");
              setResult(null);
            }}
          >
            <div className="mb-2 flex justify-between">
              <strong>{c.label}</strong>
              <Status value={c.status} />
            </div>
            <p className="muted">
              {c.region} ·{" "}
              {c.canPurchase ? "Purchasing enabled" : "Verification required"}
            </p>
          </button>
        ))}
      </div>
      {carrier && (
        <div className="panel space-y-4">
          <h2 className="font-semibold">{carrier.label}</h2>
          <QueryState query={requirements} />
          <Field label="Verification step">
            <select
              value={step}
              onChange={(e) => {
                setStep(e.target.value);
                setResult(null);
              }}
            >
              <option value="">Select step</option>
              {requirements.data?.steps.map((s) => (
                <option key={s.step} value={s.step}>
                  {s.step.replaceAll("-", " ")}
                </option>
              ))}
            </select>
          </Field>
          {current && (
            <Form
              key={step}
              title="Submit verification"
              busy={action.busy}
              label="Submit"
              submit={(form) =>
                void action.run(async () => {
                  const path = "/numbers/verification/" + id(current.step);
                  if (current.method === "upload") {
                    const file = form.get("document") as File;
                    setResult(
                      await api<VerificationStepResult>(
                        path + "/document?" + params,
                        {
                          method: "POST",
                          headers: { "Content-Type": file.type },
                          body: file,
                        },
                      ),
                    );
                  } else {
                    const fields = Object.fromEntries(
                      [...form.entries()].filter(
                        ([, v]) => typeof v === "string" && v !== "",
                      ),
                    );
                    setResult(
                      await api<VerificationStepResult>(
                        path,
                        json("POST", {
                          region: carrier.region,
                          carrier: carrier.carrier,
                          fields,
                        }),
                      ),
                    );
                  }
                })
              }
            >
              {current.method === "upload" ? (
                <Field label="Document">
                  <input
                    type="file"
                    name="document"
                    accept="application/pdf,image/png,image/jpeg"
                    required
                  />
                </Field>
              ) : (
                [
                  ...new Set([
                    ...current.required,
                    ...current.optional,
                    ...Object.keys(current.requiredIf ?? {}),
                  ]),
                ]
                  .filter((field) => field !== "return_url")
                  .map((field) => {
                    const choices = current.choices?.[field];
                    const pattern = current.patterns?.[field];
                    const required = current.required.includes(field);
                    return (
                      <Field key={field} label={field.replaceAll("_", " ")}>
                        {Array.isArray(choices) &&
                        choices.every(
                          (choice) => typeof choice === "string",
                        ) ? (
                          <select name={field} required={required}>
                            <option value="">Select an option</option>
                            {choices.map((choice) => (
                              <option key={choice} value={choice}>
                                {choice}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <input
                            name={field}
                            required={required}
                            pattern={
                              typeof pattern === "string" ? pattern : undefined
                            }
                          />
                        )}
                      </Field>
                    );
                  })
              )}
            </Form>
          )}
          {result && (
            <div className="space-y-2">
              <Status value={result.status} />
              {result.nextStep && (
                <button
                  className="btn"
                  onClick={() => setStep(result.nextStep || "")}
                >
                  Continue to {result.nextStep}
                </button>
              )}
              {result.redirectUrl && (
                <a
                  className="btn"
                  href={result.redirectUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open verification
                </a>
              )}
            </div>
          )}
          {carrier.canPurchase && (
            <button className="btn primary" onClick={() => setSearch(true)}>
              Search available numbers
            </button>
          )}
        </div>
      )}
      {search && (
        <>
          <QueryState query={inventory} />
          <Pagination page={inventoryPage} hasNext={inventoryPage * pageSize < (inventory.data?.total ?? 0)} change={setInventoryPage} />
          <Table
            headers={["Phone number", "Monthly rental", "Validity", "Action"]}
            rows={(inventory.data?.numbers ?? []).map((n) => [
              n.phoneNumber,
              usDollar(n.monthlyRentalUsd),
              n.validityDays + " days",
              <button
                className="btn"
                disabled={action.busy}
                onClick={() => {
                  if (carrier && confirm("Purchase " + n.phoneNumber + "?"))
                    void action.run(() =>
                      api(
                        "/numbers/purchase",
                        json(
                          "POST",
                          {
                            region: carrier.region,
                            carrier: carrier.carrier,
                            phoneNumber: n.phoneNumber,
                          },
                          key(),
                        ),
                      ),
                    );
                }}
              >
                Purchase
              </button>,
            ])}
          />
        </>
      )}
    </Page>
  );
}
export function Campaigns() {
  const [page, setPage] = useState(1);
  const [contactCursors, setContactCursors] = useState<string[]>([]);
  const list = useData<{ campaigns: Campaign[]; total: number }>("/campaigns?" + pageQuery(page)),
    agents = useAgents(),
    numbers = useNumbers(),
    action = useAction();
  const [create, setCreate] = useState(false),
    [selected, setSelected] = useState("");
  const progress = useData<CampaignProgress>(
    "/campaigns/" + id(selected) + "/progress",
    !!selected,
    5000,
  );
  const contactCursor = contactCursors.at(-1);
  const contacts = useData<{ contacts: CampaignContactResult[]; nextCursor: string | null }>(
    "/campaigns/" + id(selected) + "/contacts" + (contactCursor ? "?cursor=" + encodeURIComponent(contactCursor) : ""),
    !!selected,
    5000,
  );
  return (
    <Page
      title="Campaigns"
      subtitle="Create outbound campaigns and monitor their progress."
      action={
        <button className="btn primary" onClick={() => setCreate(!create)}>
          New campaign
        </button>
      }
    >
      {action.feedback}
      <QueryState query={list} />
      <Table
        headers={["Name", "Status", "Completed", "Actions"]}
        rows={(list.data?.campaigns ?? []).map((c) => [
          c.name,
          <Status value={c.status} />,
          c.completedCalls + " / " + c.totalCalls,
          <div className="flex gap-2">
            <button className="btn" onClick={() => { setSelected(c.id); setContactCursors([]); }}>
              Progress
            </button>
            {["draft", "in_progress", "paused"].includes(c.status) && (
              <button
                className="btn"
                disabled={action.busy}
                onClick={() => {
                  const next =
                    c.status === "draft"
                      ? "start"
                      : c.status === "in_progress"
                        ? "pause"
                        : "resume";
                  if (confirm(next + " campaign?"))
                    void action.run(() =>
                      api(
                        "/campaigns/" + id(c.id) + "/actions",
                        json("POST", { action: next }),
                      ),
                    );
                }}
              >
                {c.status === "draft"
                  ? "Start"
                  : c.status === "in_progress"
                    ? "Pause"
                    : "Resume"}
              </button>
            )}
          </div>,
        ])}
      />
      {create && (
        <Form
          title="Create draft"
          busy={action.busy}
          label="Create draft"
          submit={(form) =>
            void action.run(async () => {
              await api(
                "/campaigns",
                json(
                  "POST",
                  {
                    name: value(form, "name"),
                    agentId: value(form, "agentId"),
                    numberId: value(form, "numberId"),
                    concurrency: Number(value(form, "concurrency")),
                    contacts: value(form, "contacts")
                      .split(/\s+/)
                      .filter(Boolean)
                      .map((phoneNumber) => ({ phoneNumber, variables: {} })),
                  },
                  key(),
                ),
              );
              setCreate(false);
            })
          }
        >
          <Field label="Campaign name">
            <input name="name" required />
          </Field>
          <Field label="Agent">
            <AgentSelect agents={agents.data?.agents ?? []} />
          </Field>
          <Field label="Phone number">
            <select name="numberId" required>
              <option value="">Choose a number</option>
              {numbers.data?.numbers.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.phoneNumber}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Concurrent calls">
            <input
              name="concurrency"
              type="number"
              min="1"
              defaultValue="1"
              required
            />
          </Field>
          <Field label="Contacts (one international number per line)">
            <textarea
              name="contacts"
              rows={5}
              required
              placeholder="+15551234567"
            />
          </Field>
        </Form>
      )}
      <Pagination page={page} hasNext={page * pageSize < (list.data?.total ?? 0)} change={setPage} />
      {selected && (
        <>
          <QueryState query={progress} />
          {progress.data && (
            <div className="grid gap-3 sm:grid-cols-4">
              <Metric label="Total" value={progress.data.totalContacts} />
              <Metric label="Completed" value={progress.data.completed} />
              <Metric label="In progress" value={progress.data.inProgress} />
              <Metric label="Failed" value={progress.data.failed} />
            </div>
          )}
          <QueryState query={contacts} />
          <Table
            headers={["Contact", "Status", "Duration"]}
            rows={(contacts.data?.contacts ?? []).map((c) => [
              c.phoneNumber,
              <Status value={c.status} />,
              c.durationSeconds ?? "—",
            ])}
          />
          <Pagination page={contactCursors.length + 1} hasNext={Boolean(contacts.data?.nextCursor)} change={(nextPage) => {
            if (nextPage <= contactCursors.length) setContactCursors(contactCursors.slice(0, nextPage - 1));
            else if (contacts.data?.nextCursor) setContactCursors([...contactCursors, contacts.data.nextCursor]);
          }} />
        </>
      )}
    </Page>
  );
}
export function Usage() {
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7)),
    usage = useData<OrganizationUsage>(
      "/billing/usage?month=" + month,
      !!month,
    );
  return (
    <Page
      title="Usage"
      subtitle="Track voice usage and telephony expenditure."
      action={
        <Field label="Month">
          <input
            type="month"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
          />
        </Field>
      }
    >
      <QueryState query={usage} />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Metric
          label="Wallet balance (USD)"
          value={usDollar(usage.data?.balanceUsd)}
        />
        <Metric
          label="Total spend"
          value={usDollar(usage.data?.totalSpendUsd)}
        />
        <Metric label="Calls" value={format(usage.data?.calls)} />
        <Metric
          label="Voice minutes"
          value={format(usage.data?.voiceMinutes)}
        />
        <Metric
          label="Telephony minutes"
          value={format(usage.data?.telephonyMinutes)}
        />
      </div>
      {usage.data && (
        <p className="muted">
          {usage.data.dateFrom} – {usage.data.dateTo} · {usage.data.timezone}
        </p>
      )}
    </Page>
  );
}
export function Knowledge() {
  const files = useData<{ files: KnowledgeFile[] }>("/knowledge/files"),
    agents = useAgents(),
    action = useAction();
  return (
    <Page
      title="Knowledge files"
      subtitle="Upload PDFs and attach them to your voice agents."
    >
      {action.feedback}
      <QueryState query={files} />
      <Table
        headers={["File", "Size", "Status", "Actions"]}
        rows={(files.data?.files ?? []).map((f) => [
          f.name,
          Math.ceil(f.sizeBytes / 1024) + " KB",
          <Status value={f.status} />,
          <button
            className="btn text-red-700"
            disabled={action.busy}
            onClick={() => {
              if (confirm("Delete this file and its attachments?"))
                void action.run(() =>
                  api("/knowledge/files/" + id(f.id), { method: "DELETE" }),
                );
            }}
          >
            Delete
          </button>,
        ])}
      />
      <div className="grid gap-4 lg:grid-cols-2">
        <Form
          title="Upload PDF"
          busy={action.busy}
          label="Upload"
          submit={(form) =>
            void action.run(async () => {
              const file = form.get("file") as File;
              await api("/knowledge/files?filename=" + id(file.name), {
                method: "POST",
                headers: {
                  "Content-Type": "application/pdf",
                  "Idempotency-Key": key(),
                },
                body: file,
              });
            })
          }
        >
          <Field label="PDF file (up to 10 MB)">
            <input type="file" name="file" accept="application/pdf" required />
          </Field>
        </Form>
        <Form
          title="Manage agent attachment"
          busy={action.busy}
          label="Update attachment"
          submit={(form) =>
            void action.run(() =>
              api(
                "/agents/" +
                  id(value(form, "agentId")) +
                  "/knowledge/" +
                  id(value(form, "fileId")),
                json("POST", { action: value(form, "action") }),
              ),
            )
          }
        >
          <Field label="Agent">
            <AgentSelect agents={agents.data?.agents ?? []} />
          </Field>
          <Field label="File">
            <select name="fileId" required>
              <option value="">Choose file</option>
              {files.data?.files.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Action">
            <select name="action">
              <option>attach</option>
              <option>detach</option>
            </select>
          </Field>
        </Form>
      </div>
    </Page>
  );
}
type CheckoutSummary = {
  operationId: string;
  checkoutUrl: string | null;
  checkoutStatus: string;
  paymentStatus: string;
  status: string;
  amount: number;
  currency: string;
};

export function Billing() {
  const queryClient = useQueryClient();
  const [transactionPage, setTransactionPage] = useState(1);
  const [checkoutPage, setCheckoutPage] = useState(1);
  const summary = useData<Summary>("/billing/summary"),
    tx = useData<{
      transactions: {
        id: string;
        type: string;
        amount: number;
        minutes: number | null;
        createdAt: string;
      }[];
      hasMore: boolean;
    }>("/billing/transactions?" + pageQuery(transactionPage)),
    action = useAction();
  const history = useData<{ checkouts: CheckoutSummary[]; hasMore: boolean }>("/billing/checkouts?" + pageQuery(checkoutPage));
  const [checkout, setCheckout] = useState<CheckoutSummary | null>(null);
  const currentCheckout = checkout ?? history.data?.checkouts[0];
  const status = useData<CheckoutSummary>(
    "/billing/checkouts/" + id(currentCheckout?.operationId || ""),
    Boolean(currentCheckout?.operationId),
    3000,
  );
  const fulfillment = status.data?.status;
  const operationId = status.data?.operationId;
  useEffect(() => {
    if (fulfillment !== "completed" || !operationId) return;
    void queryClient.invalidateQueries({ queryKey: ["/billing/summary"] });
    void queryClient.invalidateQueries({ predicate: (query) => String(query.queryKey[0]).startsWith("/billing/transactions?") });
  }, [fulfillment, operationId, queryClient]);
  return (
    <Page
      title="Billing"
      subtitle="Review your allocation, purchase options, and transactions."
    >
      {action.feedback}
      <QueryState query={summary} />
      <div className="grid gap-4 sm:grid-cols-3">
        <Metric
          label="Recorded minutes"
          value={format(summary.data?.recordedMinutes)}
        />
        <Metric
          label="Call lines"
          value={format(summary.data?.linesPurchased)}
        />
        <Metric
          label="Account currency"
          value={summary.data?.currency || "—"}
        />
      </div>
      <Form
        title="Purchase minutes or lines"
        busy={action.busy}
        label="Create checkout"
        submit={(form) =>
          void action.run(async () => {
            const created = await api<CheckoutSummary>(
                "/billing/checkout",
                json(
                  "POST",
                  {
                    kind: value(form, "kind"),
                    quantity: Number(value(form, "quantity")),
                  },
                  key(),
                ),
            );
            setCheckout(created);
            setCheckoutPage(1);
            return created;
          })
        }
      >
        <Field label="Product">
          <select name="kind">
            <option value="minutes">Voice minutes</option>
            <option value="lines">Call lines</option>
          </select>
        </Field>
        <Field label="Quantity">
          <input name="quantity" type="number" min="1" required />
        </Field>
      </Form>
      <QueryState query={history} />
      {Boolean(history.data?.checkouts.length) && (
        <Field label="Recent checkouts">
          <select value={history.data?.checkouts.some((item) => item.operationId === currentCheckout?.operationId) ? currentCheckout?.operationId : ""}
            onChange={(event) => setCheckout(history.data?.checkouts.find((item) => item.operationId === event.target.value) ?? null)}>
            <option value="" disabled>Select checkout</option>
            {history.data?.checkouts.map((item) => <option key={item.operationId} value={item.operationId}>
              {item.currency} {format(item.amount)} · {item.operationId.slice(0, 8)}
            </option>)}
          </select>
        </Field>
      )}
      <Pagination page={checkoutPage} hasNext={Boolean(history.data?.hasMore)} change={(page) => { setCheckout(null); setCheckoutPage(page); }} />
      {currentCheckout && (
        <div className="panel space-y-3">
          <QueryState query={status} />
          <p>
            Checkout: {status.data?.checkoutStatus || currentCheckout.checkoutStatus}
          </p>
          <p>Payment: {status.data?.paymentStatus || currentCheckout.paymentStatus}</p>
          {status.data && (
            <>
              <p>
                Amount: {status.data.currency} {format(status.data.amount)}
              </p>
              <p>Fulfillment: {status.data.status}</p>
            </>
          )}
          {status.data?.checkoutUrl && (
            <a
              className="btn primary"
              href={status.data.checkoutUrl}
              target="_blank"
              rel="noreferrer"
            >
              Open secure checkout
            </a>
          )}
        </div>
      )}
      <h2 className="font-semibold">Transactions</h2>
      <QueryState query={tx} />
      <Table
        headers={["Date", "Type", "Amount", "Minutes"]}
        rows={(tx.data?.transactions ?? []).map((t) => [
          new Date(t.createdAt).toLocaleDateString(),
          t.type,
          summary.data?.currency + " " + format(t.amount),
          format(t.minutes),
        ])}
      />
      <Pagination page={transactionPage} hasNext={Boolean(tx.data?.hasMore)} change={setTransactionPage} />
    </Page>
  );
}
export function Calls() {
  const [page, setPage] = useState(1);
  const calls = useData<{ calls: CallSummary[]; total: number }>("/calls?" + pageQuery(page)),
    [selected, setSelected] = useState(""),
    detail = useData<CallDetail>("/calls/" + id(selected), !!selected);
  return (
    <Page
      title="Call history"
      subtitle="Review recent calls and available transcripts."
    >
      <QueryState query={calls} />
      <Table
        headers={["Agent", "From", "To", "Status", "Action"]}
        rows={(calls.data?.calls ?? []).map((c) => [
          c.agentName,
          c.fromNumber || "—",
          c.toNumber || "—",
          <Status value={c.status} />,
          <button className="btn" onClick={() => setSelected(c.id)}>
            View
          </button>,
        ])}
      />
      <Pagination page={page} hasNext={page * pageSize < (calls.data?.total ?? 0)} change={setPage} />
      {selected && (
        <>
          <QueryState query={detail} />
          {detail.data && (
            <div className="panel space-y-3">
              <h2 className="font-semibold">
                Transcript · {detail.data.agentName}
              </h2>
              {detail.data.transcript.map((line, i) => (
                <p key={i}>
                  <strong className="capitalize">{line.speaker}</strong> ·{" "}
                  {line.text}
                </p>
              ))}
              {!detail.data.transcript.length && (
                <p className="muted">No transcript available.</p>
              )}
            </div>
          )}
        </>
      )}
    </Page>
  );
}
export function Team({ user }: { user: Identity }) {
  const members = useData<{ members: Identity[] }>(
      "/orgs/" + id(user.orgId) + "/members",
    ),
    action = useAction(),
    [token, setToken] = useState("");
  return (
    <Page title="Team" subtitle="Manage people in your workspace.">
      {action.feedback}
      <QueryState query={members} />
      <Table
        headers={["Email", "Role"]}
        rows={(members.data?.members ?? []).map((m) => [
          m.email,
          <Status value={m.role} />,
        ])}
      />
      {user.role === "owner" && (
        <Form
          title="Invite teammate"
          busy={action.busy}
          label="Create invitation"
          submit={(form) =>
            void action.run(async () => {
              const result = await api<{ token: string }>(
                "/orgs/" + id(user.orgId) + "/invitations",
                json("POST", {
                  email: value(form, "email"),
                  role: value(form, "role"),
                }),
              );
              setToken(result.token);
            })
          }
        >
          <Field label="Email">
            <input name="email" type="email" required />
          </Field>
          <Field label="Role">
            <select name="role">
              <option value="editor">Editor</option>
              <option value="owner">Owner</option>
            </select>
          </Field>
        </Form>
      )}
      {token && (
        <div className="panel">
          <p className="mb-2">
            Share this one-time invitation token privately. It expires in 24
            hours.
          </p>
          <input
            className="control"
            readOnly
            value={token}
            onFocus={(e) => e.target.select()}
          />
        </div>
      )}
    </Page>
  );
}
