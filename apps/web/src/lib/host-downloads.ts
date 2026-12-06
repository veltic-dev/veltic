/* Where Veltic Host builds are downloaded from. The release workflow
   (.github/workflows/host-release.yml) uploads them to a draft GitHub
   Release tagged host-v<version>; set HOST_DOWNLOADS_PUBLISHED to true once
   the first one is published. Until then the app says plainly that
   downloads are not published and points at building from source. */
export const VELTIC_REPOSITORY_URL = "https://github.com/veltic-dev/veltic";

export const HOST_DOWNLOADS_PUBLISHED = false;

export const HOST_RELEASES_URL = `${VELTIC_REPOSITORY_URL}/releases?q=host-v&expanded=true`;

export const HOST_README_URL = `${VELTIC_REPOSITORY_URL}/blob/main/apps/host/README.md`;

export const hostDownloadsUrl = (published = HOST_DOWNLOADS_PUBLISHED) => (published ? HOST_RELEASES_URL : null);
