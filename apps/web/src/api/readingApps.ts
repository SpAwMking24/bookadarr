import { useQuery } from "@tanstack/react-query";
import { getCsrf } from "./client";

export type MailSettings = {
  host: string;
  port: number;
  security: "starttls" | "ssl" | "none";
  username: string;
  sender: string;
  password_saved: boolean;
};

export type ReadingApps = {
  feed_url: string;
  username: string;
  feed_enabled: boolean;
  kindle_email: string;
  upgrade_ebooks: boolean;
  upgrade_audio: boolean;
  convert_available: boolean;
  mail_ready: boolean;
  mail_sender: string | null;
  mail: MailSettings | null;
};

export type BookJob = {
  id: string;
  state: "working" | "done" | "failed";
  message: string;
  format: string;
};

export const readingAppsKey = ["reading-apps"];

/** Requests that are not part of the generated API description. */
export async function plainRequest<T>(
  path: string,
  init: { method?: string; body?: BodyInit; type?: string } = {},
): Promise<T> {
  const csrf = getCsrf();
  const response = await fetch(`/api${path}`, {
    method: init.method ?? "GET",
    credentials: "same-origin",
    headers: {
      ...(init.body !== undefined
        ? { "Content-Type": init.type ?? "application/json" }
        : {}),
      ...(csrf ? { "X-CSRF-Token": csrf } : {}),
    },
    body: init.body,
  });
  if (!response.ok) {
    const detail = await response
      .json()
      .then((value) => value?.detail)
      .catch(() => null);
    throw new Error(
      typeof detail === "string"
        ? detail
        : response.status === 422
          ? "Check the details you entered and try again"
          : "Something went wrong. Try again",
    );
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}

export const readingAppsRequest = <T = void>(
  path = "",
  method = "GET",
  body?: object,
) =>
  plainRequest<T>(`/reading-apps${path}`, {
    method,
    body: body ? JSON.stringify(body) : undefined,
  });

export const useReadingApps = () =>
  useQuery({
    queryKey: readingAppsKey,
    queryFn: () => readingAppsRequest<ReadingApps>(),
    staleTime: 60_000,
  });

/** Wait for a conversion or delivery to finish. */
export async function followJob(
  job: BookJob,
  update: (message: string) => void,
): Promise<BookJob> {
  let current = job;
  while (current.state === "working") {
    update(current.message);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    current = await readingAppsRequest<BookJob>(`/jobs/${job.id}`);
  }
  if (current.state === "failed") throw new Error(current.message);
  return current;
}
