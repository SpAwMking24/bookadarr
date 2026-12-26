import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { api, result } from "../api/client";
import { plainRequest } from "../api/readingApps";
import type { components } from "../api/schema";
import { Notice } from "../components";
import BookDialog from "./BookDialog";

type Preview = components["schemas"]["CsvPreview"];

const MAX_BYTES = 4 * 1024 * 1024;

/** Turn a CSV export from Goodreads, StoryGraph or a spreadsheet into a list. */
export default function ImportCsvList({ close }: { close: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState("");
  const [listId, setListId] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [columns, setColumns] = useState({ title: "", author: "" });
  const navigate = useNavigate();
  const cache = useQueryClient();

  const discard = async (id: string) => {
    if (id)
      await plainRequest(`/lists/${id}`, { method: "DELETE" }).catch(() => {});
  };
  const upload = useMutation({
    mutationFn: async (mapping: { title: string; author: string } | null) => {
      if (!file) throw new Error("Choose a CSV file");
      if (file.size > MAX_BYTES)
        throw new Error("CSV files must be no larger than 4 MB");
      let id = listId;
      if (!id) {
        id = result(
          await api.POST("/api/lists", {
            body: { name: name.trim(), shared: false },
          }),
        ).id;
        setListId(id);
      }
      const first = (await file.slice(0, 4096).text()).split(/\r?\n/, 1)[0];
      const count = (mark: string) => first.split(mark).length;
      const delimiter = [",", ";", "\t"].reduce((best, mark) =>
        count(mark) > count(best) ? mark : best,
      );
      const query = new URLSearchParams({ delimiter });
      if (mapping)
        query.set(
          "mapping",
          JSON.stringify(
            Object.fromEntries(
              Object.entries(mapping).filter(([, column]) => column),
            ),
          ),
        );
      try {
        return await plainRequest<Preview>(
          `/lists/${id}/csv/preview?${query}`,
          { method: "POST", body: file, type: "text/csv" },
        );
      } catch (error) {
        setListId("");
        await discard(id);
        throw error;
      }
    },
    onSuccess: (value) => {
      setPreview(value);
      if (value.needs_mapping)
        setColumns({
          title: value.mapping.title ?? "",
          author: value.mapping.author ?? "",
        });
    },
  });
  const ready = (preview?.records ?? []).filter((row) => !row.issue);
  const skipped = (preview?.records.length ?? 0) - ready.length;
  const commit = useMutation({
    mutationFn: async () => {
      const path = `/lists/${listId}/csv/${preview!.id}`;
      await plainRequest(`${path}/commit`, {
        method: "POST",
        body: JSON.stringify({ rows: ready.map((row) => row.row_number) }),
      });
      for (;;) {
        const current = await plainRequest<Preview>(path);
        if (current.state === "completed") return;
        if (current.state === "failed" || current.state === "held")
          throw new Error(current.message);
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    },
    onSuccess: async () => {
      await cache.invalidateQueries({ queryKey: ["lists"] });
      close();
      navigate(`/lists/${listId}`);
    },
  });
  // An import that has started keeps its list, even if this window is closed.
  const cancel = () => {
    if (!commit.isPending && !commit.isSuccess && !commit.isError)
      void discard(listId);
    close();
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    upload.mutate(preview?.needs_mapping ? columns : null);
  };
  const reviewing = preview && !preview.needs_mapping;
  return (
    <BookDialog title="Import a CSV list" close={cancel}>
      {!reviewing ? (
        <form className="explore-add-form" onSubmit={submit}>
          {!preview ? (
            <>
              <label>
                CSV file
                <input
                  type="file"
                  required
                  accept=".csv,text/csv,text/plain"
                  onChange={(event) => {
                    const chosen = event.target.files?.[0] ?? null;
                    setFile(chosen);
                    upload.reset();
                    if (chosen && !name)
                      setName(
                        chosen.name.replace(/\.[^.]+$/, "").slice(0, 200),
                      );
                  }}
                />
              </label>
              <label>
                List name
                <input
                  required
                  maxLength={200}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
            </>
          ) : (
            <>
              <label>
                Title column
                <select
                  required
                  value={columns.title}
                  onChange={(event) =>
                    setColumns({ ...columns, title: event.target.value })
                  }
                >
                  <option value="">Choose</option>
                  {preview.headers.map((header) => (
                    <option key={header}>{header}</option>
                  ))}
                </select>
              </label>
              <label>
                Author column
                <select
                  value={columns.author}
                  onChange={(event) =>
                    setColumns({ ...columns, author: event.target.value })
                  }
                >
                  <option value="">None</option>
                  {preview.headers.map((header) => (
                    <option key={header}>{header}</option>
                  ))}
                </select>
              </label>
            </>
          )}
          <button
            className="primary"
            disabled={upload.isPending || !file || !name.trim()}
          >
            {upload.isPending ? "Reading…" : "Preview"}
          </button>
        </form>
      ) : (
        <>
          <p className="csv-counts">
            {ready.length.toLocaleString()}{" "}
            {ready.length === 1 ? "book" : "books"} ready to add
            {skipped > 0 && `, ${skipped.toLocaleString()} skipped`}
          </p>
          <ul className="csv-rows">
            {preview.records.slice(0, 100).map((row) => (
              <li key={row.row_number}>
                {row.title}
                <small>
                  {row.issue ? `Skipped: ${row.issue}` : row.authors.join(", ")}
                </small>
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="primary"
            disabled={!ready.length || commit.isPending}
            onClick={() => commit.mutate()}
          >
            {commit.isPending ? "Adding…" : "Add list"}
          </button>
        </>
      )}
      <Notice error={upload.error || commit.error} />
      <p className="explore-footnote">
        Works with Goodreads and StoryGraph exports or your own spreadsheet.
        Importing never starts a download.
      </p>
    </BookDialog>
  );
}
