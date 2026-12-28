import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, result } from "../api/client";
import { Loading, Notice } from "../components";

export default function OnboardingPolicy() {
  const cache = useQueryClient();
  const policy = useQuery({
    queryKey: ["onboarding-policy"],
    queryFn: async () => result(await api.GET("/api/setup/onboarding-policy")),
  });
  const [draft, setDraft] = useState<boolean | null>(null);
  const show = draft ?? policy.data?.show_member_onboarding ?? true;
  const save = useMutation({
    mutationFn: async (submitted: boolean) =>
      result(
        await api.PUT("/api/setup/onboarding-policy", {
          body: { show_member_onboarding: submitted },
        }),
      ),
    onSuccess: (saved, submitted) => {
      setDraft((current) => (current === submitted ? null : current));
      cache.setQueryData(["onboarding-policy"], saved);
      cache.invalidateQueries({ queryKey: ["session"] });
    },
  });
  return (
    <section
      className="access-onboarding"
      aria-labelledby="onboarding-policy-title"
    >
      <h2 id="onboarding-policy-title">First sign-in</h2>
      {policy.isPending ? (
        <Loading />
      ) : policy.data ? (
        <form
          className="editor"
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate(show);
          }}
        >
          <div>
            <label className="check-label">
              <input
                type="checkbox"
                checked={show}
                onChange={(event) => setDraft(event.target.checked)}
              />
              Show onboarding wizard to new members and viewers
            </label>
            <p className="access-hint">
              They can also start setup later in Settings → General.
            </p>
          </div>
          <button
            type="submit"
            aria-label="Save onboarding preference"
            disabled={save.isPending || draft === null}
          >
            {save.isPending ? "Saving…" : "Save"}
          </button>
        </form>
      ) : null}
      {save.isSuccess && draft === null && (
        <p role="status">Onboarding preference saved.</p>
      )}
      <Notice error={policy.error || save.error} />
    </section>
  );
}
