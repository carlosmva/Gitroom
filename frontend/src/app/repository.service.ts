import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';

function apiBase(): string {
  if (typeof window === 'undefined') return '';
  const local = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1' || window.location.hostname === 'tauri.localhost' || window.location.protocol === 'tauri:';
  return local ? 'http://127.0.0.1:8787' : '';
}

export interface RepoSummary {
  path: string;
  name: string;
  branch: string | null;
  clean: boolean;
  changed_files: number;
}

export interface TreeNode {
  name: string;
  path: string;
  kind: 'dir' | 'file';
  status: string | null;
  children: TreeNode[];
}

export interface WorkTree {
  files: TreeNode[];
  truncated: boolean;
}

export interface BranchList {
  current: string | null;
  branches: string[];
}

export type BranchAction = 'create' | 'rename' | 'merge' | 'delete';

export interface StashEntry {
  selector: string;
  hash: string;
  message: string;
}

export type StashAction = { action: 'save'; message: string } |
  { action: 'apply' | 'drop'; selector: string; hash: string };

export interface HistoryCommit {
  hash: string;
  short: string;
  parents: string[];
  subject: string;
  author: string;
  when: string;
  refs: string[];
}

export interface CommitFile {
  status: string;
  path: string;
}

export type FileStatus = 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked' | 'conflict' | 'typechange';

export interface ChangedFile {
  path: string;
  conflict?: string;
  old_path: string | null;
  staged: FileStatus | null;
  unstaged: FileStatus | null;
}

export interface ChangeSet {
  files: ChangedFile[];
  operation: GitOperation | null;
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  has_commits: boolean;
  truncated: boolean;
}

export type DiffMode = 'unstaged' | 'staged' | 'commit';

export type ConflictChoice = 'ours' | 'theirs' | 'edited';
export type GitOperation = 'merge' | 'rebase' | 'cherry-pick';

export interface PullRequests {
  provider: Provider;
  repository: string;
  url: string;
  truncated: boolean;
  items: {
    number: number;
    title: string;
    url: string;
    author: string;
    source: string;
    target: string;
    draft: boolean;
    updated: string;
  }[];
}

export type HistoryAction = 'create-branch' | 'rebase' | 'cherry-pick';

export interface DiffLine {
  kind: 'meta' | 'hunk' | 'add' | 'del' | 'ctx';
  text: string;
  old: number | null;
  new: number | null;
}

export interface FileDiff {
  file: string;
  binary: boolean;
  truncated: boolean;
  lines: DiffLine[];
}

export type Provider = 'github' | 'bitbucket';
export type GitProtocol = 'ssh' | 'https';

export interface RemoteRepo {
  nameWithOwner: string;
  description: string | null;
  isPrivate: boolean;
  url: string;
  sshUrl: string | null;
  updatedAt: string | null;
}

export interface AuthStatus {
  authenticated: boolean;
  account: string | null;
  message: string;
  workspaces?: string[];
  pending?: boolean;
  login_error?: string | null;
}

export interface LoginStart {
  started: boolean;
  code: string | null;
  url: string | null;
  message: string;
}

interface ConfigResponse { roots: string[]; platform: string; }
interface CommandResponse { ok: boolean; message: string; repo: RepoSummary | null; }

@Injectable({ providedIn: 'root' })
export class RepositoryService {
  private readonly http = inject(HttpClient);
  private readonly baseUrl = apiBase();

  private endpoint(path: string): string {
    return `${this.baseUrl}${path}`;
  }

  /** Version of the backend API; matches `API_VERSION` in backend/src/main.rs. */
  readonly apiVersion = 7;

  getHealth(): Promise<{ ok: boolean; service: string; api?: number }> {
    return firstValueFrom(this.http.get<{ ok: boolean; service: string; api?: number }>(this.endpoint('/api/health')));
  }

  getConfig(): Promise<ConfigResponse> {
    return firstValueFrom(this.http.get<ConfigResponse>(this.endpoint('/api/config')));
  }

  getAuth(provider: Provider): Promise<AuthStatus> {
    const path = provider === 'bitbucket' ? '/api/auth/bitbucket' : '/api/auth';
    return firstValueFrom(this.http.get<AuthStatus>(this.endpoint(path)));
  }

  connectBitbucket(email: string, token: string): Promise<AuthStatus> {
    return firstValueFrom(this.http.post<AuthStatus>(this.endpoint('/api/auth/bitbucket'), { email, token }));
  }

  login(): Promise<LoginStart> {
    return firstValueFrom(this.http.post<LoginStart>(this.endpoint('/api/auth/login'), {}));
  }

  openLogin(): Promise<{ ok: boolean; url: string }> {
    return firstValueFrom(this.http.post<{ ok: boolean; url: string }>(this.endpoint('/api/auth/open'), {}));
  }

  logout(provider: Provider, user: string | null): Promise<AuthStatus> {
    const path = provider === 'bitbucket' ? '/api/auth/bitbucket/logout' : '/api/auth/logout';
    return firstValueFrom(this.http.post<AuthStatus>(this.endpoint(path), { user }));
  }

  getLocalRepos(root: string): Promise<RepoSummary[]> {
    return firstValueFrom(this.http.get<RepoSummary[]>(this.endpoint('/api/local-repos'), { params: { root } }));
  }

  getBranches(path: string): Promise<BranchList> {
    return firstValueFrom(this.http.get<BranchList>(this.endpoint('/api/local-repos/branches'), { params: { path } }));
  }

  switchBranch(path: string, branch: string, stash: boolean): Promise<CommandResponse> {
    return firstValueFrom(this.http.post<CommandResponse>(this.endpoint('/api/local-repos/branch'), { path, branch, stash }));
  }

  branchAction(path: string, action: BranchAction, branch: string): Promise<CommandResponse> {
    return firstValueFrom(this.http.post<CommandResponse>(this.endpoint('/api/local-repos/branch-action'), { path, action, branch }));
  }

  getStashes(path: string): Promise<StashEntry[]> {
    return firstValueFrom(this.http.get<StashEntry[]>(this.endpoint('/api/local-repos/stashes'), { params: { path } }));
  }

  stashAction(path: string, action: StashAction): Promise<CommandResponse> {
    return firstValueFrom(this.http.post<CommandResponse>(this.endpoint('/api/local-repos/stashes'), { path, ...action }));
  }

  getHistory(path: string, branch?: string): Promise<HistoryCommit[]> {
    const params: Record<string, string> = { path };
    if (branch) params['branch'] = branch;
    return firstValueFrom(this.http.get<{ commits: HistoryCommit[] }>(this.endpoint('/api/local-repos/history'), { params }))
      .then((history) => history.commits);
  }

  getCommitFiles(path: string, hash: string): Promise<CommitFile[]> {
    return firstValueFrom(this.http.get<{ files: CommitFile[] }>(this.endpoint('/api/local-repos/commit'), { params: { path, hash } }))
      .then((detail) => detail.files);
  }

  getWorkTree(path: string, branch?: string): Promise<WorkTree> {
    const params: Record<string, string> = { path };
    if (branch) params['branch'] = branch;
    return firstValueFrom(this.http.get<WorkTree>(this.endpoint('/api/local-repos/tree'), { params }));
  }

  getChanges(path: string): Promise<ChangeSet> {
    return firstValueFrom(this.http.get<ChangeSet>(this.endpoint('/api/local-repos/changes'), { params: { path } }));
  }

  getPullRequests(path: string): Promise<PullRequests> {
    return firstValueFrom(this.http.get<PullRequests>(this.endpoint('/api/local-repos/pull-requests'), { params: { path } }));
  }

  ignore(path: string, file: string, directory: boolean): Promise<CommandResponse> {
    return firstValueFrom(this.http.post<CommandResponse>(this.endpoint('/api/local-repos/ignore'), { path, file, directory }));
  }

  resolve(path: string, file: string, choice: ConflictChoice): Promise<CommandResponse> {
    return firstValueFrom(this.http.post<CommandResponse>(this.endpoint('/api/local-repos/resolve'), { path, file, choice }));
  }

  continueOperation(path: string, operation: GitOperation): Promise<CommandResponse> {
    return firstValueFrom(this.http.post<CommandResponse>(this.endpoint('/api/local-repos/continue'), { path, operation }));
  }

  stage(path: string, files: string[]): Promise<CommandResponse> {
    return firstValueFrom(this.http.post<CommandResponse>(this.endpoint('/api/local-repos/stage'), { path, files }));
  }

  unstage(path: string, files: string[]): Promise<CommandResponse> {
    return firstValueFrom(this.http.post<CommandResponse>(this.endpoint('/api/local-repos/unstage'), { path, files }));
  }

  commit(path: string, message: string, push: boolean): Promise<CommandResponse> {
    return firstValueFrom(this.http.post<CommandResponse>(this.endpoint('/api/local-repos/commit'), { path, message, push }));
  }

  getDiff(path: string, file: string, mode: DiffMode, options: { hash?: string; oldPath?: string | null } = {}): Promise<FileDiff> {
    const params: Record<string, string> = { path, file, mode };
    if (options.hash) params['hash'] = options.hash;
    if (options.oldPath) params['old_path'] = options.oldPath;
    return firstValueFrom(this.http.get<FileDiff>(this.endpoint('/api/local-repos/diff'), { params }));
  }

  /** Preview the working file, index, conflict stage, HEAD or a commit revision. */
  blobUrl(path: string, file: string, rev: string, nonce: number): string {
    const query = new URLSearchParams({ path, file, rev, v: String(nonce) });
    return this.endpoint(`/api/local-repos/blob?${query}`);
  }

  getRemoteRepos(provider: Provider, workspace: string): Promise<RemoteRepo[]> {
    return firstValueFrom(this.http.get<RemoteRepo[]>(this.endpoint('/api/remote-repos'), { params: { provider, workspace } }));
  }

  clone(provider: Provider, url: string, destination: string, protocol: GitProtocol): Promise<CommandResponse> {
    return firstValueFrom(this.http.post<CommandResponse>(this.endpoint('/api/local-repos/clone'), { provider, url, destination, protocol }));
  }

  localAction(path: string, action: 'fetch' | 'pull' | 'push'): Promise<CommandResponse> {
    return firstValueFrom(this.http.post<CommandResponse>(this.endpoint('/api/local-repos/action'), { path, action }));
  }

  historyAction(path: string, hash: string, action: HistoryAction, name?: string): Promise<CommandResponse> {
    return firstValueFrom(this.http.post<CommandResponse>(this.endpoint('/api/local-repos/history-action'), { path, hash, action, name }));
  }

  createRemote(request: {
    provider: Provider;
    protocol: GitProtocol;
    project?: string;
    name: string;
    visibility: 'public' | 'private' | 'internal';
    description?: string;
    source?: string;
    push: boolean;
  }): Promise<CommandResponse> {
    return firstValueFrom(this.http.post<CommandResponse>(this.endpoint('/api/remote-repos'), request));
  }
}
