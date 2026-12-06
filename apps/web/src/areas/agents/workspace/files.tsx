import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { workingRevision, type Workspace } from "@veltic/shared";
import { body } from "../hooks.ts";
import { trpc, trpcClient } from "../../../lib/api.ts";
import { BinaryFileView } from "../../../lib/binary-file.tsx";
import { CodeLines, FileViewer } from "../../../lib/code.tsx";

function WorkspaceFile({ workspace, repo, path }: { workspace: Workspace; repo: string; path: string }) {
  const file = useQuery({
    queryKey: [
      ...trpc.agents.file.pathKey(),
      workspace.id,
      repo,
      path,
      body(workspace).fileManifest?.[repo]?.[path]?.hash,
    ],
    queryFn: () => trpcClient.agents.file.query({ workspaceId: workspace.id, repo, path }),
  });
  if (file.isPending) return <p role="status">Loading file…</p>;
  if (file.isError) return <p role="alert">{file.error.message}</p>;
  if (file.data.content !== undefined) return <CodeLines text={file.data.content} />;
  return (
    <>
      <BinaryFileView file={path} binary={{ size: file.data.size, mime: null, preview: file.data.src ?? null }} />
      {file.data.message && (
        <p className="meta" role="status">
          {file.data.message}
        </p>
      )}
    </>
  );
}

export function WorkspaceFiles({
  workspace,
  repo,
  repos,
  onRepo,
  modified,
}: {
  workspace: Workspace;
  repo: string;
  repos: string[];
  onRepo: (repo: string) => void;
  modified: (path: string) => boolean;
}) {
  const files = useInfiniteQuery({
    queryKey: [...trpc.agents.files.pathKey(), workspace.id, repo, workingRevision(body(workspace))],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      trpcClient.agents.files.query({
        workspaceId: workspace.id,
        repo,
        ...(pageParam ? { cursor: pageParam } : {}),
        limit: 100,
      }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled: Boolean(repo),
  });
  if (files.isPending) return <p role="status">Loading files…</p>;
  if (files.isError) return <p role="alert">{files.error.message}</p>;
  return (
    <FileViewer
      files={Object.fromEntries(files.data.pages.flatMap((page) => page.entries.map((file) => [file.path, ""])))}
      repo={repo}
      repos={repos}
      onRepo={onRepo}
      modified={modified}
      readOnlyLabel="Your workspace · read only"
      renderFile={(path) => <WorkspaceFile workspace={workspace} repo={repo} path={path} />}
      onLoadMore={
        files.hasNextPage
          ? () => {
              void files.fetchNextPage();
            }
          : undefined
      }
      loadingMore={files.isFetchingNextPage}
    />
  );
}
