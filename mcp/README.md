# Gitroom MCP server

This is a small Model Context Protocol server. It talks over standard input and output, which is the usual way MCP clients start a local tool. It does not depend on Cursor, VS Code, or any other editor.

Keep the Gitroom desktop app running, or [start the development server](../README.md#run-in-development). The MCP server calls the local helper at `http://127.0.0.1:8787`.

From a source checkout, run `npm ci --prefix mcp` once. Configure your MCP client with the absolute path to `server.mjs`. On Windows, use forward slashes in JSON paths, for example `C:/Projects/Gitroom/mcp/server.mjs`.

```json
{
  "mcpServers": {
    "gitroom": {
      "command": "node",
      "args": ["/full/path/to/gitroom/mcp/server.mjs"],
      "env": {
        "GITROOM_API": "http://127.0.0.1:8787"
      }
    }
  }
}
```

## Example: review a workspace with Astra 6.3

Select Astra 6.3 in a client that offers it and enable only `list_mac_repos` for this check. The client launches the Node process; Gitroom doesn't need a model API key.

> Use only Gitroom’s `list_mac_repos` on the first configured workspace. List repos with uncommitted changes, then list branches reported ahead or behind. Don’t fetch or change anything.

The tool returns local paths, branch summaries and change counts, not file contents. Ahead/behind reflects the last fetch. The client may forward results to its model provider. Use client permissions, not just the prompt, to restrict tools: fetching updates Git refs, pulling changes files, and pushing or creating repos can publish work. Keep credentials in Gitroom or Git’s credential manager, never in the prompt.

## Tools

- `list_mac_repos` lists local repos on all platforms. Pass an absolute `root` or omit it to use the first configured workspace.
- `list_github_repos` lists repos for the signed-in GitHub account
- `github_status` says whether `gh` is signed in
- `bitbucket_status` shows the connected Bitbucket Cloud account and workspace slugs
- `list_bitbucket_repos` lists repositories in a Bitbucket `workspace`
- `check_repo` looks for new work (`git fetch`)
- `bring_in` downloads new work (`git pull --ff-only`)
- `send_changes` pushes commits, not uncommitted edits (`git push`)
- `copy_repo` clones a GitHub or Bitbucket Cloud repo locally. Use `provider: "bitbucket"` for a `workspace/repo` name or paste a credential-free Bitbucket clone URL.
- `make_github_repo` creates a GitHub repo
- `make_bitbucket_repo` creates a private or public `workspace/repo`, optionally in a `project` (key). Supply `folder` to add `origin` and push, or set `sendFolder: false` to skip the push.

Connect Bitbucket in Gitroom Settings, not through the MCP client. Bitbucket copies and new remotes default to `protocol: "ssh"`; use `"https"` for Git’s credential helper. Explicit URLs determine their own protocol.

Locked folders such as Trash are skipped.
