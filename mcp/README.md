# Gitroom MCP server

This is a small Model Context Protocol server. It talks over standard input and output, which is the usual way MCP clients start a local tool. It does not depend on Cursor, VS Code, or any other editor.

The server calls the Gitroom helper at `http://127.0.0.1:8787`. Start that first:

```bash
./scripts/dev.sh
```

Then point your MCP client at this file. Use the full path to `server.mjs` on your Mac.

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

Install the Node packages in this folder once, if they are not already there:

```bash
npm install
```

You can also start the process yourself with `npm start`. A client that launches the command above does not need that extra step.

## Tools

- `list_mac_repos` lists folders on this Mac
- `list_github_repos` lists repos for the signed-in GitHub account
- `github_status` says whether `gh` is signed in
- `bitbucket_status` shows the connected Bitbucket Cloud account and workspace slugs
- `list_bitbucket_repos` lists repositories in a Bitbucket `workspace`
- `check_repo` looks for new work (`git fetch`)
- `bring_in` downloads new work (`git pull --ff-only`)
- `send_changes` uploads saved work (`git push`)
- `copy_repo` copies a GitHub or Bitbucket Cloud repo onto this Mac. Use `provider: "bitbucket"` for a `workspace/repo` name or paste a credential-free Bitbucket clone URL.
- `make_github_repo` creates a GitHub repo
- `make_bitbucket_repo` creates a private or public `workspace/repo`, optionally in a `project` (key). Supply `folder` to add `origin` and push, or set `sendFolder: false` to skip the push.

Connect Bitbucket in Gitroom Settings, not through the MCP client. Bitbucket copies and new remotes default to `protocol: "ssh"`; use `"https"` for Git’s credential helper. Explicit URLs determine their own protocol.

Locked folders such as Trash are skipped.
