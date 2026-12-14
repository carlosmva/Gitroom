import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const api = (process.env.GITROOM_API ?? 'http://127.0.0.1:8787').replace(/\/$/, '');

async function call(path, options) {
  let response;
  try {
    response = await fetch(`${api}${path}`, options);
  } catch {
    throw new Error(`Gitroom is not running at ${api}. Start it with ./scripts/dev.sh`);
  }
  const text = await response.text();
  const body = text ? JSON.parse(text) : null;
  if (!response.ok) {
    const message = body && typeof body.error === 'string' ? body.error : text || response.statusText;
    throw new Error(message);
  }
  return body;
}

function text(value) {
  return { content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] };
}

const server = new McpServer({
  name: 'gitroom',
  version: '1.0.0',
});

server.registerTool('list_mac_repos', {
  description: 'List Git repositories on this Mac under a workspace folder. Words: folders on this Mac.',
  inputSchema: { root: z.string().describe('Absolute folder to look in. Omit to use the first configured folder.') },
}, async ({ root }) => {
  const query = root ? `?root=${encodeURIComponent(root)}` : '';
  return text(await call(`/api/local-repos${query}`));
});

server.registerTool('list_github_repos', {
  description: 'List the signed-in GitHub repositories.',
  inputSchema: {},
}, async () => text(await call('/api/remote-repos')));

server.registerTool('github_status', {
  description: 'Say whether GitHub (the gh command) is signed in, and which folders Gitroom looks in.',
  inputSchema: {},
}, async () => text({
  auth: await call('/api/auth'),
  folders: await call('/api/config'),
}));

server.registerTool('check_repo', {
  description: 'Check a repo on this Mac for new work. Same as the Check button (git fetch).',
  inputSchema: { path: z.string().describe('Absolute path of the repo on this Mac.') },
}, async ({ path }) => text(await call('/api/local-repos/action', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ path, action: 'fetch' }),
})));

server.registerTool('bring_in', {
  description: 'Download new work into a repo on this Mac. Same as the Bring in button (git pull --ff-only).',
  inputSchema: { path: z.string().describe('Absolute path of the repo on this Mac.') },
}, async ({ path }) => text(await call('/api/local-repos/action', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ path, action: 'pull' }),
})));

server.registerTool('send_changes', {
  description: 'Upload saved work from a repo on this Mac. Same as the Send button (git push).',
  inputSchema: { path: z.string().describe('Absolute path of the repo on this Mac.') },
}, async ({ path }) => text(await call('/api/local-repos/action', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ path, action: 'push' }),
})));

server.registerTool('copy_repo', {
  description: 'Copy a GitHub repo onto this Mac. Same as Copy here (gh repo clone).',
  inputSchema: {
    name: z.string().describe('GitHub name, like acme/platform, or a clone URL.'),
    folder: z.string().describe('Absolute destination folder, which must not exist yet.'),
  },
}, async ({ name, folder }) => text(await call('/api/local-repos/clone', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ url: name, destination: folder }),
})));

server.registerTool('make_github_repo', {
  description: 'Make a new GitHub repository. Same as Make it. It is private unless told otherwise.',
  inputSchema: {
    name: z.string().describe('Repository name, like acme/new-project.'),
    who: z.enum(['private', 'public', 'internal']).optional().describe('Who can see it. Defaults to private.'),
    note: z.string().optional().describe('Short description.'),
    folder: z.string().optional().describe('Optional existing folder on this Mac to send up.'),
    sendFolder: z.boolean().optional().describe('Send that folder to GitHub. Defaults to true when a folder is set.'),
  },
}, async ({ name, who, note, folder, sendFolder }) => text(await call('/api/remote-repos', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    name,
    visibility: who ?? 'private',
    description: note,
    source: folder,
    push: sendFolder ?? true,
  }),
})));

const transport = new StdioServerTransport();
await server.connect(transport);
