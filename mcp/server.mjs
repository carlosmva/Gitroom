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

server.registerTool('bitbucket_status', {
  description: 'Show the connected Bitbucket Cloud account and available workspace slugs. Connect in Gitroom Settings.',
  inputSchema: {},
}, async () => text(await call('/api/auth/bitbucket')));

server.registerTool('list_bitbucket_repos', {
  description: 'List Bitbucket Cloud repositories in a workspace from bitbucket_status.',
  inputSchema: { workspace: z.string().min(1) },
}, async ({ workspace }) => text(await call(`/api/remote-repos?provider=bitbucket&workspace=${encodeURIComponent(workspace)}`)));

const protocol = z.enum(['ssh', 'https']).optional().describe('Bitbucket Git protocol for a new remote. Defaults to SSH.');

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
  description: 'Copy a GitHub or Bitbucket Cloud repository onto this Mac.',
  inputSchema: {
    provider: z.enum(['github', 'bitbucket']).optional().describe('Provider for shorthand names. Defaults to GitHub.'),
    name: z.string().describe('owner/repo, workspace/repo or a clone URL without credentials.'),
    protocol,
    folder: z.string().describe('Absolute destination folder, which must not exist yet.'),
  },
}, async ({ provider, name, folder, protocol }) => text(await call('/api/local-repos/clone', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ provider, url: name, destination: folder, protocol }),
})));

server.registerTool('make_bitbucket_repo', {
  description: 'Create a Bitbucket Cloud repository, optionally adding origin to a local Git repo and pushing its current branch.',
  inputSchema: {
    name: z.string().describe('Workspace and repository slug, like acme/new-project.'),
    project: z.string().optional().describe('Bitbucket project key.'),
    who: z.enum(['private', 'public']).optional(),
    note: z.string().optional(),
    folder: z.string().optional().describe('Absolute path of a Git repo without origin.'),
    sendFolder: z.boolean().optional().describe('Push the branch when a folder is set. Defaults to true.'),
    protocol,
  },
}, async ({ name, project, who, note, folder, sendFolder, protocol }) => text(await call('/api/remote-repos', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    provider: 'bitbucket', name, project, protocol, visibility: who ?? 'private',
    description: note, source: folder, push: sendFolder ?? true,
  }),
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
