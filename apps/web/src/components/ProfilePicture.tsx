import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, result, type Auth } from "../api/client";
import BookDialog from "./BookDialog";
import "./profile-picture.css";

// Microsoft Fluent Emoji Flat, MIT. License ships beside the SVGs.
const icons =
  "butterfly dragon cat-face black-cat dog-face fox owl rabbit-face panda tiger-face unicorn wolf penguin frog octopus spouting-whale bear lion robot rocket ringed-planet sunflower books headphone".split(
    " ",
  );
type Picture = string | null;

export function Portrait({ value, name }: { value?: Picture; name: string }) {
  const src =
    value && icons.includes(value)
      ? "/assets/avatars/" + value + ".svg"
      : value?.startsWith("data:image/jpeg;base64,")
        ? value
        : null;
  return (
    <span className="profile-portrait" aria-hidden="true">
      {src ? (
        <img src={src} alt="" />
      ) : (
        name.trim().slice(0, 1).toUpperCase() || "?"
      )}
    </span>
  );
}

async function crop(file: File) {
  if (
    !["image/jpeg", "image/png", "image/webp"].includes(file.type) ||
    file.size > 12 * 1024 * 1024
  )
    throw new Error("Choose a JPG, PNG or WebP up to 12 MB.");
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap)
    throw new Error("This image could not be opened. Try another photo.");
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 192;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, 192, 192);
    const side = Math.min(bitmap.width, bitmap.height);
    ctx.drawImage(
      bitmap,
      (bitmap.width - side) / 2,
      (bitmap.height - side) / 2,
      side,
      side,
      0,
      0,
      192,
      192,
    );
    return canvas.toDataURL("image/jpeg", 0.92);
  } finally {
    bitmap.close();
  }
}

export function PicturePicker({
  name,
  value,
  change,
  disabled = false,
  expanded = false,
}: {
  name: string;
  value: Picture;
  change: (value: Picture) => void;
  disabled?: boolean;
  expanded?: boolean;
}) {
  const [open, setOpen] = useState(expanded);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const request = useRef(0);
  function choose(next: Picture) {
    request.current++;
    setError("");
    change(next);
  }
  return (
    <div className="picture-picker">
      <div className="picture-preview">
        <Portrait value={value} name={name} />
        {!expanded && (
          <button
            type="button"
            aria-expanded={open}
            disabled={disabled}
            onClick={() => setOpen(!open)}
          >
            {open ? "Hide choices" : "Choose picture"}
          </button>
        )}
        {open && (
          <>
            <input
              hidden
              ref={input}
              type="file"
              aria-label="Profile photo"
              accept="image/jpeg,image/png,image/webp"
              disabled={disabled}
              onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (!file) return;
                const id = ++request.current;
                try {
                  const photo = await crop(file);
                  if (id === request.current) choose(photo);
                } catch (err) {
                  if (id === request.current) setError((err as Error).message);
                }
              }}
            />
            <button
              type="button"
              disabled={disabled}
              onClick={() => input.current?.click()}
            >
              Upload photo
            </button>
            {value && (
              <button
                type="button"
                disabled={disabled}
                onClick={() => choose(null)}
              >
                Remove
              </button>
            )}
          </>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {open && (
        <div className="picture-grid" role="group" aria-label="Profile icons">
          {icons.map((icon) => {
            const label =
              icon[0].toUpperCase() + icon.slice(1).replaceAll("-", " ");
            return (
              <button
                key={icon}
                type="button"
                disabled={disabled}
                title={label}
                aria-label={label}
                aria-pressed={value === icon}
                onClick={() => choose(icon)}
              >
                <Portrait value={icon} name={label} />
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function ProfilePicture({
  user,
  menu = false,
}: {
  user: Auth["user"];
  menu?: boolean;
}) {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState<Picture>(null);
  const save = useMutation({
    mutationFn: async () =>
      result(await api.PUT("/api/auth/me/avatar", { body: { avatar: value } })),
    onSuccess: (updated) => {
      client.setQueryData<Auth>(["session"], (old) =>
        old && old.user.id === updated.id
          ? { ...old, user: { ...old.user, avatar: updated.avatar } }
          : old,
      );
      client.invalidateQueries({ queryKey: ["accounts"] });
      setOpen(false);
    },
  });
  return (
    <>
      <button
        type="button"
        className={menu ? "profile-menu-button" : "profile-button"}
        title={user.display_name + " · " + user.access_label}
        aria-label="Change profile picture"
        onClick={() => {
          save.reset();
          setValue(user.avatar ?? null);
          setOpen(true);
        }}
      >
        <Portrait value={user.avatar} name={user.display_name} />
        {menu && "Profile picture"}
      </button>
      {open && (
        <BookDialog
          title="Profile picture"
          className="profile-dialog"
          close={() => {
            if (!save.isPending) setOpen(false);
          }}
        >
          <PicturePicker
            expanded
            name={user.display_name}
            value={value}
            change={setValue}
            disabled={save.isPending}
          />
          {save.error && <p role="alert">{save.error.message}</p>}
          <div className="picture-actions">
            <button
              type="button"
              disabled={save.isPending}
              onClick={() => setOpen(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="primary"
              disabled={save.isPending || value === (user.avatar ?? null)}
              onClick={() => save.mutate()}
            >
              Save picture
            </button>
          </div>
        </BookDialog>
      )}
    </>
  );
}
