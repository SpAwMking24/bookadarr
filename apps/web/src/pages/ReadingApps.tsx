import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Notice } from "../components";
import {
  readingAppsKey,
  readingAppsRequest,
  useReadingApps,
  type MailSettings,
  type ReadingApps as Settings,
} from "../api/readingApps";

export default function ReadingApps({ admin }: { admin: boolean }) {
  const state = useReadingApps();
  if (!state.data)
    return state.error ? (
      <Notice error={state.error} />
    ) : (
      <p className="muted">Loading…</p>
    );
  return (
    <>
      <Feed value={state.data} />
      <Kindle value={state.data} admin={admin} />
      {admin && <Mail value={state.data.mail} />}
    </>
  );
}

function useSaved() {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: readingAppsKey });
}

function Feed({ value }: { value: Settings }) {
  const saved = useSaved();
  const [password, setPassword] = useState("");
  const create = useMutation({
    mutationFn: () =>
      readingAppsRequest<{ password: string }>("/feed-password", "POST"),
    onSuccess: (reply) => {
      setPassword(reply.password);
      void saved();
    },
  });
  const remove = useMutation({
    mutationFn: () => readingAppsRequest("/feed-password", "DELETE"),
    onSuccess: () => {
      setPassword("");
      void saved();
    },
  });
  const address = `${window.location.origin}/opds`;
  return (
    <section className="settings-block">
      <div className="setting-subheading">
        <h3>Other reading apps</h3>
      </div>
      <p className="muted">
        Browse and download your ebooks in KOReader, Moon+ Reader, Librera or
        any app that supports OPDS catalogues.
      </p>
      {value.feed_enabled && (
        <dl className="reading-app-address">
          <div>
            <dt>Address</dt>
            <dd>{address}</dd>
          </div>
          <div>
            <dt>Username</dt>
            <dd>{value.username}</dd>
          </div>
          <div>
            <dt>Password</dt>
            <dd>{password || "Hidden. Make a new one if you need it"}</dd>
          </div>
        </dl>
      )}
      {password && (
        <p role="status">Copy the password now. It is only shown once.</p>
      )}
      <Notice error={create.error || remove.error} />
      <div className="button-row">
        <button
          type="button"
          className={value.feed_enabled ? undefined : "primary"}
          disabled={create.isPending || remove.isPending}
          onClick={() => create.mutate()}
        >
          {value.feed_enabled ? "New password" : "Turn on"}
        </button>
        {value.feed_enabled && (
          <button
            type="button"
            disabled={create.isPending || remove.isPending}
            onClick={() => remove.mutate()}
          >
            Turn off
          </button>
        )}
      </div>
    </section>
  );
}

function Kindle({ value, admin }: { value: Settings; admin: boolean }) {
  const saved = useSaved();
  const [email, setEmail] = useState(value.kindle_email);
  const save = useMutation({
    mutationFn: () => readingAppsRequest("/kindle", "PUT", { email }),
    onSuccess: saved,
  });
  return (
    <section className="settings-block">
      <div className="setting-subheading">
        <h3>Send to Kindle</h3>
      </div>
      {value.mail_ready ? (
        <p className="muted">
          In your Amazon account, add <strong>{value.mail_sender}</strong> to
          the approved senders under Preferences, Personal Document Settings.
        </p>
      ) : (
        <p className="muted">
          {admin
            ? "Add your outgoing email details below first."
            : "Your administrator needs to add outgoing email first."}
        </p>
      )}
      <form
        className="metadata-form"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <label>
          Your Kindle address
          <input
            type="email"
            maxLength={254}
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
              save.reset();
            }}
            placeholder="name@kindle.com"
          />
        </label>
        <div className="button-row metadata-actions">
          <button
            className="primary"
            disabled={save.isPending || email.trim() === value.kindle_email}
          >
            Save
          </button>
        </div>
      </form>
      <Notice error={save.error} />
    </section>
  );
}

function Mail({ value }: { value: MailSettings | null }) {
  const saved = useSaved();
  const [form, setForm] = useState({
    host: value?.host ?? "",
    port: String(value?.port ?? 587),
    security: value?.security ?? "starttls",
    username: value?.username ?? "",
    sender: value?.sender ?? "",
  });
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const change = (key: keyof typeof form, next: string) => {
    setForm((current) => ({ ...current, [key]: next }));
    setMessage("");
  };
  const save = useMutation({
    mutationFn: () =>
      readingAppsRequest("/mail", "PUT", {
        ...form,
        port: Number(form.port),
        ...(password ? { password } : {}),
      }),
    onSuccess: () => {
      setPassword("");
      setMessage("Saved");
      void saved();
    },
  });
  const test = useMutation({
    mutationFn: () =>
      readingAppsRequest<{ message: string }>("/mail/test", "POST"),
    onSuccess: (reply) => setMessage(reply.message),
  });
  const remove = useMutation({
    mutationFn: () => readingAppsRequest("/mail", "DELETE"),
    onSuccess: saved,
  });
  const busy = save.isPending || test.isPending || remove.isPending;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate();
  };
  return (
    <section className="settings-block">
      <div className="setting-subheading">
        <h3>Outgoing email</h3>
      </div>
      <p className="muted">
        Used for Send to Kindle, by everyone on this server. Gmail needs an app
        password, not your normal one.
      </p>
      <form className="metadata-form" onSubmit={submit}>
        <label>
          Mail server
          <input
            required
            value={form.host}
            onChange={(event) => change("host", event.target.value.trim())}
            placeholder="smtp.gmail.com"
          />
        </label>
        <label>
          Port
          <input
            required
            type="number"
            min={1}
            max={65535}
            value={form.port}
            onChange={(event) => change("port", event.target.value)}
          />
        </label>
        <label>
          Security
          <select
            value={form.security}
            onChange={(event) => change("security", event.target.value)}
          >
            <option value="starttls">STARTTLS (usually port 587)</option>
            <option value="ssl">SSL/TLS (usually port 465)</option>
            <option value="none">None</option>
          </select>
        </label>
        <label>
          Send from
          <input
            required
            type="email"
            value={form.sender}
            onChange={(event) => change("sender", event.target.value)}
            placeholder="you@example.com"
          />
        </label>
        <label>
          Username
          <input
            autoComplete="off"
            value={form.username}
            onChange={(event) => change("username", event.target.value)}
          />
        </label>
        <label>
          Password
          <input
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder={value?.password_saved ? "••••••••" : ""}
          />
        </label>
        <div className="button-row metadata-actions">
          <button className="primary" disabled={busy}>
            Save
          </button>
          {value && (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => test.mutate()}
              >
                {test.isPending ? "Sending…" : "Send test email"}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => remove.mutate()}
              >
                Remove
              </button>
            </>
          )}
        </div>
      </form>
      {message && <p role="status">{message}</p>}
      <Notice error={save.error || test.error || remove.error} />
    </section>
  );
}
