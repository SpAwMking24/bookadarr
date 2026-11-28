import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, result } from "../api/client";

export const FAVOURITES_NAME = "Favourites";

/** The signed-in user's own "Favourites" list, if it exists yet. */
export function useFavouritesList() {
  return useQuery({
    queryKey: ["lists", "favourites-list"],
    queryFn: async ({ signal }) => {
      const lists = result(await api.GET("/api/lists", { signal }));
      return (
        (Array.isArray(lists) ? lists : []).find(
          (item) => item.editable && item.name === FAVOURITES_NAME,
        ) ?? null
      );
    },
    staleTime: 30_000,
  });
}

export function useFavouriteBooks() {
  const list = useFavouritesList();
  const id = list.data?.id;
  const books = useQuery({
    queryKey: ["lists", "favourites-books", id],
    enabled: !!id,
    queryFn: async ({ signal }) =>
      result(
        await api.GET("/api/lists/{list_id}", {
          params: { path: { list_id: id! }, query: { limit: 100, sort: "newest" } },
          signal,
        }),
      ),
    staleTime: 15_000,
  });
  return { list, books };
}

export function useFavourite(workId?: string) {
  const cache = useQueryClient();
  const { list, books } = useFavouriteBooks();
  const items = Array.isArray(books.data?.items) ? books.data!.items : [];
  const active = !!workId && items.some((work) => work.id === workId);
  const toggle = useMutation({
    mutationFn: async (id: string) => {
      let listId = list.data?.id;
      const present = items.some((work) => work.id === id);
      if (!listId) {
        const created = result(
          await api.POST("/api/lists", { body: { name: FAVOURITES_NAME, shared: false } }),
        );
        listId = created.id;
      }
      if (present)
        result(
          await api.DELETE("/api/lists/{list_id}/entries/{work_id}", {
            params: { path: { list_id: listId, work_id: id } },
          }),
        );
      else
        result(
          await api.POST("/api/lists/{list_id}/entries", {
            params: { path: { list_id: listId } },
            body: { work_id: id },
          }),
        );
    },
    onSettled: () => cache.invalidateQueries({ queryKey: ["lists"] }),
  });
  return {
    active,
    busy: toggle.isPending,
    error: toggle.error,
    toggle: (id: string) => toggle.mutate(id),
    toggleAsync: (id: string) => toggle.mutateAsync(id),
  };
}
