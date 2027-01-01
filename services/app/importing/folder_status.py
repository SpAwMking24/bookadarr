"""Reader-facing text for local folders, including receipts from older builds."""

from app.adapters.local_library import is_local

CHECKING = "Bookadarr saved the files and is checking them in your library folder."
MISSING = (
    "Bookadarr couldn’t find the saved book. Check that the library folder is mounted "
    "and readable, then check again."
)


def display_message(base_url, message):
    if not message or not is_local(base_url):
        return message
    if message.startswith("Published; waiting for Audiobookshelf"):
        return CHECKING
    if message.startswith("Audiobookshelf has not detected the expected item"):
        return MISSING
    if message == "Available in Audiobookshelf":
        return "Available in your library"
    return message.replace("Audiobookshelf", "Bookadarr")


def entry_message(entry):
    backend = (entry.configuration.get("destination") or {}).get("backend") or {}
    return display_message(backend.get("base_url"), entry.message)
