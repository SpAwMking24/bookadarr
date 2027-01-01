/** Only offer settings that address the reported blocker. */
export function downloadSettingsAction(message: string) {
  if (/replacement approval/i.test(message))
    return {
      settings: "/settings#downloaders",
      label: "Download clients",
      next: "Open Replacement approvals in Download recovery. Approve the replacement if you want Bookadarr to look for another copy.",
    };
  if (/request(?:er)? access|permission|account access/i.test(message))
    return {
      settings: "/settings#accounts",
      label: "Users & access",
      next: "Check that the requester can download this format and use the destination library.",
    };
  if (
    /source access|source connection|source unavailable|access denied|indexer/i.test(
      message,
    )
  )
    return {
      settings: "/settings#sources",
      label: "Download sources",
      next: "Check that the source is connected and the account has access.",
    };
  if (
    /download client|download route|download connection|save path|automatic recovery is disabled|path mapping/i.test(
      message,
    )
  )
    return {
      settings: "/settings#downloaders",
      label: "Download clients",
      next: "Check the download connection and the folder where completed files are saved.",
    };
  if (
    /destination|library folder|library access|import route|import policy|writable|storage|free space/i.test(
      message,
    )
  )
    return {
      settings: "/settings#libraries",
      label: "Libraries",
      next: "Check that the destination folder is available and Bookadarr can write to it.",
    };
}
