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
- `check_repo` looks for new work (`git fetch`)
- `bring_in` downloads new work (`git pull --ff-only`)
- `send_changes` uploads saved work (`git push`)
- `copy_repo` copies a GitHub repo onto this Mac
- `make_github_repo` creates a GitHub repo

Locked folders such as Trash are skipped.
