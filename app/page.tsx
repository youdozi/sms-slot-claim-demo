"use client";

import type { PGlite } from "@electric-sql/pglite";
import { useEffect, useRef, useState } from "react";
import {
  CLAIM_SQL,
  OFFER_STATE_SQL,
  RESET_SQL,
  SCHEMA_SQL,
  SEED_SQL,
  SEND_OFFERS_SQL,
  WAITLIST_SQL,
} from "../lib/sql";

const REPO = "https://github.com/youdozi/sms-slot-claim-demo";
const CATEGORIES = ["Cleaning", "Filling", "Whitening"];
// Half hours from 8:00 AM to 5:00 PM.
const TIMES = Array.from({ length: 19 }, (_, i) => {
  const minutes = 8 * 60 + i * 30;
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${minutes % 60 ? "30" : "00"}`;
});

type Patient = { id: number; name: string; phone: string; category: string; status: string };
type Offer = { token: string; slot_id: number; patient_id: number; name: string; phone: string };
type OfferState = "open" | "confirmed" | "taken";
type Slot = { date: string; time: string; category: string };

const firstName = (name: string) => name.split(" ")[0];
const linkFor = (token: string) => `clinic.example/c/${token.slice(0, 8)}`;

/** The next 14 days as YYYY-MM-DD in local time, starting tomorrow. */
function nextDays() {
  const pad = (n: number) => String(n).padStart(2, "0");
  return Array.from({ length: 14 }, (_, i) => {
    const d = new Date();
    d.setDate(d.getDate() + i + 1);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  });
}
const formatDay = (date: string) =>
  new Date(`${date}T12:00`).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
const formatTime = (time: string) =>
  new Date(`2030-01-01T${time}`).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });
const describe = ({ date, time }: Slot) => `${formatDay(date)} at ${formatTime(time)}`;

export default function Page() {
  const db = useRef<PGlite | null>(null);
  const smsRef = useRef<HTMLElement>(null);
  const phonesRef = useRef<HTMLElement>(null);
  const [days, setDays] = useState<string[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [patients, setPatients] = useState<Patient[]>([]);
  const [form, setForm] = useState<Slot>({ date: "", time: "14:30", category: "Cleaning" });
  const [sent, setSent] = useState<Slot | null>(null);
  const [offers, setOffers] = useState<Offer[]>([]);
  const [states, setStates] = useState<Record<string, OfferState>>({});
  const [onPhones, setOnPhones] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;
    let instance: PGlite | undefined;
    (async () => {
      const { PGlite } = await import("@electric-sql/pglite");
      instance = await PGlite.create();
      await instance.exec(SCHEMA_SQL + SEED_SQL);
      const { rows } = await instance.query<Patient>(WAITLIST_SQL);
      if (cancelled) return void instance.close();
      db.current = instance;
      setPatients(rows);
      const upcoming = nextDays();
      setDays(upcoming);
      setForm((f) => ({ ...f, date: upcoming[0] }));
      setStatus("ready");
    })().catch((e) => {
      console.error(e);
      if (!cancelled) setStatus("failed");
    });
    return () => {
      cancelled = true;
      if (db.current) {
        void db.current.close();
        db.current = null;
      }
    };
  }, []);

  /** Runs one action at a time and redraws everything from the database. */
  async function act(work: (pg: PGlite) => Promise<Offer[]>) {
    const pg = db.current;
    if (!pg || busy) return;
    setBusy(true);
    setError("");
    try {
      const current = await work(pg);
      const next: Record<string, OfferState> = {};
      for (const { token } of current) {
        const { rows } = await pg.query<{ state: OfferState }>(OFFER_STATE_SQL, [token]);
        next[token] = rows[0].state;
      }
      setStates(next);
      setPatients((await pg.query<Patient>(WAITLIST_SQL)).rows);
    } catch (e) {
      console.error(e);
      setError("That did not work. Reset the demo and try again.");
    } finally {
      setBusy(false);
    }
  }

  const send = async () => {
    await act(async (pg) => {
      const { rows } = await pg.query<Offer>(SEND_OFFERS_SQL, [form.date, form.time, form.category]);
      setOffers(rows);
      setSent(form);
      setOnPhones(rows.slice(0, 2).map((o) => o.token));
      return rows;
    });
    // On a phone the messages are far below the form, so bring them into view.
    if (window.matchMedia("(max-width: 820px)").matches) smsRef.current?.scrollIntoView();
  };

  const claim = (tokens: string[]) =>
    act(async (pg) => {
      // Random order stands in for network timing. PGlite then runs the queries one by one.
      const order = Math.random() < 0.5 ? tokens : [...tokens].reverse();
      await Promise.all(order.map((token) => pg.query(CLAIM_SQL, [token])));
      return offers;
    });

  const reset = () =>
    act(async (pg) => {
      await pg.exec(RESET_SQL);
      setOffers([]);
      setSent(null);
      setOnPhones([]);
      setForm({ date: days[0], time: "14:30", category: "Cleaning" });
      window.scrollTo({ top: 0 });
      return [];
    });

  function openLink(token: string) {
    // A patient who is not on screen takes over the right-hand phone.
    if (!onPhones.includes(token)) setOnPhones([onPhones[0], token]);
    phonesRef.current?.scrollIntoView({ block: "nearest" });
  }

  const winner = offers.find((o) => states[o.token] === "confirmed");
  const recipients = patients.filter((p) => p.category === form.category && p.status === "waiting");
  const canSend = status === "ready" && !busy && !sent;

  return (
    <>
      <p className="notice">
        <strong>Demo only.</strong> Synthetic data. SMS is simulated: nothing is sent and no SMS
        gateway is connected.
      </p>

      <header className="top">
        <div>
          <h1>Cancelled slot, first tap wins</h1>
          <p>Text everyone waiting. Only one patient can book.</p>
        </div>
        <button className="ghost" onClick={reset} disabled={status !== "ready" || busy}>
          Reset demo
        </button>
      </header>

      {status === "failed" && (
        <p className="error" role="alert">
          The in-browser database could not start. Reload the page, or try a current version of
          Chrome, Safari, Edge or Firefox.
        </p>
      )}
      {error && <p className="error" role="alert">{error}</p>}

      <main>
        <section className="reception" id="reception" aria-labelledby="h-reception">
          <h2 id="h-reception"><span>1</span> Reception</h2>

          <div aria-live="polite">
            {winner && sent && (
              <div className="filled">
                <strong>{winner.name} booked the slot</strong>
                <span>{sent.category}, {describe(sent)}. Waitlist entry paused.</span>
              </div>
            )}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (canSend) void send();
            }}
          >
            <fieldset disabled={!!sent || status !== "ready"}>
              <legend>Cancelled appointment</legend>
              <label>
                Date
                <select value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })}>
                  {days.map((d) => <option key={d} value={d}>{formatDay(d)}</option>)}
                </select>
              </label>
              <label>
                Time
                <select value={form.time} onChange={(e) => setForm({ ...form, time: e.target.value })}>
                  {TIMES.map((t) => <option key={t} value={t}>{formatTime(t)}</option>)}
                </select>
              </label>
              <label className="wide">
                Category
                <select
                  value={form.category}
                  onChange={(e) => setForm({ ...form, category: e.target.value })}
                >
                  {CATEGORIES.map((c) => <option key={c}>{c}</option>)}
                </select>
              </label>
            </fieldset>
            <button className="primary" disabled={!canSend}>
              {status === "loading"
                ? "Starting database…"
                : sent
                  ? `SMS sent to ${offers.length} patients`
                  : `Send SMS to ${recipients.length} patients`}
            </button>
          </form>

          <h3>Waitlist</h3>
          <ul className="waitlist">
            {patients.map((p) => {
              const match = p.category === (sent ?? form).category;
              return (
                <li key={p.id} className={match ? "match" : ""}>
                  <span>
                    <b>{p.name}</b>
                    <small>{p.phone}</small>
                  </span>
                  <span className="right">
                    {p.category}
                    <small className={p.status}>
                      {p.status === "paused" ? "Paused, booked" : "Waiting"}
                    </small>
                  </span>
                </li>
              );
            })}
          </ul>
        </section>

        <div className="flow">
          <section aria-labelledby="h-sms" ref={smsRef}>
            <h2 id="h-sms"><span>2</span> Simulated SMS</h2>
            {sent ? (
              <ul className="messages">
                {offers.map((o) => (
                  <li key={o.token}>
                    <small>To {o.name}, {o.phone}</small>
                    <p>
                      Hi {firstName(o.name)}, a {sent.category.toLowerCase()} slot opened{" "}
                      {describe(sent)}. First to book gets it:{" "}
                      <button className="link" onClick={() => openLink(o.token)}>
                        {linkFor(o.token)}
                      </button>
                    </p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="empty">
                Send the SMS and each matching patient gets a message with their own link.
              </p>
            )}
          </section>

          <section aria-labelledby="h-phones" ref={phonesRef}>
            <h2 id="h-phones"><span>3</span> Patient phones</h2>
            {sent ? (
              <>
                <div className="phones">
                  {onPhones.map((token) => {
                    const o = offers.find((x) => x.token === token)!;
                    const state = states[token] ?? "open";
                    return (
                      <article key={token} className={`phone ${state}`} aria-label={`${o.name}'s phone`}>
                        <div className="url">{linkFor(token)}</div>
                        <div className="screen" aria-live="polite">
                          <small>{o.name}</small>
                          {state === "open" && (
                            <>
                              <h3>{sent.category}</h3>
                              <p>{describe(sent)}</p>
                              <button className="primary" disabled={busy} onClick={() => claim([token])}>
                                Book this slot
                              </button>
                            </>
                          )}
                          {state === "confirmed" && (
                            <>
                              <h3>You’re booked</h3>
                              <p>{sent.category}, {describe(sent)}</p>
                            </>
                          )}
                          {state === "taken" && (
                            <>
                              <h3>Already booked</h3>
                              <p>Someone else got this slot first. You’re still on the waitlist.</p>
                            </>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
                {winner ? (
                  <p className="after">
                    <a href="#reception">See the result at reception</a>
                  </p>
                ) : (
                  <button className="race" disabled={busy} onClick={() => claim(onPhones)}>
                    Both patients tap at once
                  </button>
                )}
              </>
            ) : (
              <p className="empty">Two patients’ booking pages appear here, side by side.</p>
            )}
          </section>
        </div>
      </main>

      <footer>
        <details>
          <summary>How is double booking prevented?</summary>
          <p>
            One SQL statement books the slot only while it is still empty. This page runs it in
            Postgres inside your browser (PGlite), which handles one query at a time, so the page
            shows the flow and is not proof of concurrency. The proof is a separate test that runs
            the same SQL on a PostgreSQL server with 20 connections competing for one slot.
          </p>
          <pre tabIndex={0}>{CLAIM_SQL.trim()}</pre>
        </details>
        <p>
          <a href={REPO}>Source code</a>
          <a href={`${REPO}/actions/workflows/ci.yml`}>PostgreSQL test runs</a>
        </p>
      </footer>
    </>
  );
}
