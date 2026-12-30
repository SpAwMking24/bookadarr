# Bookadarr updates

Open **Settings → Updates** on desktop or mobile. On desktop, select the version
beside the logo (below it in the narrow sidebar). The first number is the version;
the second is the installed development build. A highlighted badge with an upward
arrow means an update is available. Selecting it only opens the Updates page.
Numbered builds check successful main-branch container publications;
stable versions check stable releases. The app checks hourly while open. **Check now**
shares a 30-second cooldown across sessions. Neither action installs anything.

From build 118, **Check now** shows a spinner, then leaves the result on screen. If you check again within 30 seconds, the previous result may be reused. The last check time stays unchanged in that case. **Try again** repeats a failed check without initiating an installation.

## Optional TrueNAS host updater for main builds

In **Settings → Updates**, open **Connect TrueNAS for in-app updates** to download the helper that ships with the running image. Complete the host setup once, then select **Check connection**. If a job already exists, check that job rather than adding another.
Back up the database and configuration before enabling updates. This helper is for
the amd64 TrueNAS Docker installation named `ix-bookadarr-bookadarr-1` running
`ghcr.io/spawmking24/bookadarr:main`. Do not run another auto-updater against this
container. Stable tags and other deployments use their existing container manager.

1. Review [the host script](../deploy/bookadarr-update.sh) from the installed
   revision. Save it outside all app mounts, in a root-owned directory not writable
   by other users, for example `/root/bookadarr-update.sh` if that path is private and outside every container mount. Set owner
   root and mode 0700. The host needs Docker, Bash, flock and a locally reviewed
   `nickfedor/watchtower` image. Only the one-shot updater uses the Docker socket.
2. In TrueNAS System Settings → Advanced → Cron Jobs, add a root job running
   `/bin/bash /root/bookadarr-update.sh` every minute. Run once, then
   check again in Bookadarr. Disable the cron job to disconnect the updater.
3. When a newer build is available, an administrator can select **Install Build N**
   and **Install and restart**. The helper accepts only a recent numeric request,
   checks the build and revision labels, retains the previous image as
   `rollback-N` (N is the old build number), and targets Bookadarr alone. Other
   sessions may be interrupted. Review the cron output if installation fails.

Leave Updates open during the restart. The page reconnects, compares the running build with the number you approved and refreshes when they match. An accepted request alone is not confirmation of an upgrade.

If a pre-118 helper never connects after a container restart, replace the helper at the existing job's path with the reviewed [fixed helper](../deploy/bookadarr-update.sh), retaining root ownership and mode 0700. Run the existing job once and check the connection. Do not schedule a second job.

The heartbeat expires after 150 seconds. Requests older than three minutes are
discarded before pulling. The host trusts the official registry and the app to
request an upgrade; no shell text is accepted. Protect access to the container.
Rollback images are not database backups. Check migration compatibility before
using a previous image. The helper does not revert database migrations.
