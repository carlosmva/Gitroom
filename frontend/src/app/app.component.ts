import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { AfterViewInit, Component, ElementRef, HostListener, OnDestroy, ViewChild, inject } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { open } from '@tauri-apps/plugin-dialog';
import { AuthStatus, GitProtocol, Provider, RemoteRepo, RepoSummary, RepositoryService } from './repository.service';
import { SOUND_THEMES, SoundTheme, UiSoundName, UiSoundsService } from './ui-sounds.service';
import { ToastService } from './toast.service';
import { ToastStackComponent } from './toast-stack.component';
import { RepoDetailComponent } from './repo-detail.component';
import { TooltipLayerComponent } from './tooltip-layer.component';
import { errorMessage } from './errors';
import { DisplayPathPipe } from './display-path.pipe';
import { ACCENTS, Accent, readAccent, saveAccent } from './accent';

const HELPER_MISMATCH = 'The running Gitroom helper does not match this app. Quit all Gitroom copies and restart the updated app or scripts/dev.sh.';

/** A light rim bow. Same curve as Lenses Magnifier, well under the low preset. */
const EDGE_WARP = 8;
const EDGE_WARP_MAX_K = 0.0875;

function edgeWarpK(strength: number): number {
  const s = Math.max(0, Math.min(100, strength));
  const fraction = s === 0 ? 0 : s <= 50 ? s / 75 : 2 / 3 + (s - 50) / 150;
  return fraction * EDGE_WARP_MAX_K;
}

@Component({
  selector: 'grm-root',
  standalone: true,
  imports: [CommonModule, FormsModule, DisplayPathPipe, ToastStackComponent, RepoDetailComponent, TooltipLayerComponent],
  templateUrl: './app.component.html',
})
export class AppComponent implements AfterViewInit, OnDestroy {
  private readonly repositories = inject(RepositoryService);
  private readonly sounds = inject(UiSoundsService);
  private readonly toasts = inject(ToastService);

  @ViewChild('stage', { static: true }) private stagePane?: ElementRef<HTMLElement>;
  @ViewChild('folderInput') private folderInput?: ElementRef<HTMLInputElement>;

  roots: string[] = [];
  platform = '';
  selectedRoot = '';
  localRepos: RepoSummary[] = [];
  remoteRepos: RemoteRepo[] = [];
  auth: AuthStatus | null = null;
  loading = true;
  localError = '';
  busy = '';

  provider: Provider = readPreference('provider') === 'bitbucket' ? 'bitbucket' : 'github';
  protocol: GitProtocol = readPreference('protocol') === 'https' ? 'https' : 'ssh';
  workspace = readPreference('workspace');
  remoteLoading = false;
  remoteError = '';
  connectionError = '';
  private remoteRequest = 0;
  projectKey = '';
  remoteName = '';
  remoteVisibility: 'public' | 'private' | 'internal' = 'private';
  remoteDescription = '';
  remoteSource = '';
  remotePush = true;
  settingsOpen = false;
  settingsSection: Provider | 'workspaces' | 'appearance' | 'sound' | 'start' | 'buttons' | 'ai' | 'about' = this.provider;
  parkingLotOpen = true;
  private parkedPaths = new Set<string>();
  private repoLastUsed = this.loadLastUsed();
  loginCode = '';
  loginUrl = '';
  loginMessage = '';
  private loginTimer: number | null = null;
  maximized = false;
  showMore = false;
  workspaceQuery = '';
  remoteQuery = '';
  selectedRepo = '';
  /** Scroll position of the repo list, restored when leaving a repo's view. */
  private listScroll = 0;
  railHidden = readRailHidden();
  /** One-shot edge flash after a user refresh. The first load does not set this. */
  refreshPulse = false;
  private refreshGeneration = 0;
  private refreshTimer: number | null = null;
  private warpObserver?: ResizeObserver;
  private warpSize = '';
  async ngOnInit(): Promise<void> {
    this.parkedPaths = this.loadParking();
    await this.refresh();
  }

  ngAfterViewInit(): void {
    this.mountEdgeWarp();
  }

  ngOnDestroy(): void {
    this.stopLoginWatch();
    this.warpObserver?.disconnect();
    this.refreshGeneration += 1;
    if (this.refreshTimer) window.clearTimeout(this.refreshTimer);
  }

  /** Barrel map for the rim only, rebuilt when the glass changes size. */
  private mountEdgeWarp(): void {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const screen = document.querySelector('.crt-bezel');
    if (!screen) return;
    const paint = () => this.paintEdgeWarp(screen);
    this.warpObserver = new ResizeObserver(paint);
    this.warpObserver.observe(screen);
    paint();
  }

  private paintEdgeWarp(screen: Element): void {
    const glass = screen as HTMLElement;
    const w = Math.max(2, Math.round(glass.clientWidth));
    const h = Math.max(2, Math.round(glass.clientHeight));
    const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
    const size = `${w}x${h}@${dpr}`;
    if (size === this.warpSize) return;
    this.warpSize = size;
    const k = edgeWarpK(EDGE_WARP);
    const halfX = w / 2;
    const halfY = h / 2;
    const reach = k * 2 * Math.max(halfX, halfY);
    const scale = 2 * reach + 4;
    // Stay inside the screen padding so panels, type, and rules are never sampled.
    const band = 18;
    const solid = 7;
    const mw = Math.max(2, Math.round(w * dpr));
    const mh = Math.max(2, Math.round(h * dpr));
    const canvas = document.createElement('canvas');
    canvas.width = mw;
    canvas.height = mh;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const image = ctx.createImageData(mw, mh);
    const data = image.data;
    for (let y = 0; y < mh; y++) {
      const py = (y + 0.5) / dpr;
      const uy = py - halfY;
      for (let x = 0; x < mw; x++) {
        const px = (x + 0.5) / dpr;
        const ux = px - halfX;
        const dist = Math.min(px, py, w - px, h - py);
        let edge = 0;
        if (dist <= solid) edge = 1;
        else if (dist < band) {
          const t = (band - dist) / (band - solid);
          edge = t * t * (3 - 2 * t);
        }
        const r2 = Math.min(2, (ux / halfX) ** 2 + (uy / halfY) ** 2);
        const dx = ux * k * r2 * edge;
        const dy = uy * k * r2 * edge;
        const o = (y * mw + x) * 4;
        data[o] = Math.round((0.5 + dx / scale) * 255);
        data[o + 1] = Math.round((0.5 + dy / scale) * 255);
        data[o + 2] = 128;
        data[o + 3] = 255;
      }
    }
    ctx.putImageData(image, 0, 0);
    const map = document.getElementById('crt-map');
    const disp = document.getElementById('crt-disp');
    if (!map || !disp) return;
    map.setAttribute('href', canvas.toDataURL('image/png'));
    map.setAttribute('x', '0');
    map.setAttribute('y', '0');
    map.setAttribute('width', String(w));
    map.setAttribute('height', String(h));
    disp.setAttribute('scale', scale.toFixed(2));
  }

  @HostListener('document:keydown.escape', ['$event'])
  onEscape(event: KeyboardEvent): void {
    if (this.settingsOpen) {
      this.closeSettings();
      return;
    }
    // Escape inside a field belongs to the field (clearing a search, leaving a message box), not to navigation.
    if (event.target instanceof Element && event.target.closest('input, textarea, select')) return;
    if (this.selectedRepo) this.closeRepo();
  }

  toggleRail(): void {
    this.railHidden = !this.railHidden;
    this.sounds.play('toggle');
    try {
      localStorage.setItem(RAIL_KEY, this.railHidden ? 'hidden' : 'shown');
    } catch {
      // The choice still applies for this visit.
    }
  }

  closeSettings(): void {
    this.sounds.play('back');
    this.settingsOpen = false;
  }

  get providerName(): string {
    return this.provider === 'github' ? 'GitHub' : 'Bitbucket';
  }

  get platformName(): string {
    switch (this.platform) {
      case 'macos': return 'Mac';
      case 'windows': return 'Windows';
      case 'linux': return 'Linux';
      default: return 'computer';
    }
  }

  selectProvider(provider: Provider): void {
    this.settingsSection = provider;
    if (provider === this.provider) return;
    this.provider = provider;
    savePreference('provider', provider);
    this.stopLoginWatch();
    this.auth = null;
    this.connectionError = '';
    this.remoteName = this.remoteDescription = this.remoteSource = this.projectKey = '';
    this.remoteQuery = '';
    this.remoteVisibility = 'private';
    this.remotePush = true;
    this.showMore = false;
    void this.loadRemote();
    if (provider === 'github' && this.loginCode) this.watchLogin();
  }

  selectWorkspace(workspace: string): void {
    this.workspace = workspace;
    savePreference('workspace', workspace);
    void this.loadRemote(this.auth);
  }

  selectProtocol(protocol: GitProtocol): void {
    this.protocol = protocol;
    savePreference('protocol', protocol);
  }

  private async loadRemote(knownAuth: AuthStatus | null = null): Promise<void> {
    // A slow provider or workspace must not overwrite a newer selection.
    const request = ++this.remoteRequest;
    this.remoteLoading = true;
    this.remoteError = '';
    this.connectionError = '';
    this.remoteRepos = [];
    try {
      if (!knownAuth) this.auth = null;
      const auth = knownAuth ?? await this.repositories.getAuth(this.provider);
      if (request !== this.remoteRequest) return;
      this.auth = auth;
      if (!auth.authenticated) return;
      if (this.provider === 'bitbucket') {
        const workspaces = auth.workspaces ?? [];
        if (!workspaces.includes(this.workspace)) this.workspace = workspaces[0] ?? '';
        if (!this.workspace) return;
      }
      const repos = await this.repositories.getRemoteRepos(this.provider, this.workspace);
      if (request === this.remoteRequest) this.remoteRepos = repos;
    } catch (error: unknown) {
      if (request !== this.remoteRequest) return;
      this.remoteError = this.provider === 'bitbucket' && error instanceof HttpErrorResponse && error.status === 404
        ? HELPER_MISMATCH : errorMessage(error);
    } finally {
      if (request === this.remoteRequest) this.remoteLoading = false;
    }
  }

  openSettings(section: typeof this.settingsSection = this.provider): void {
    this.sounds.play('open');
    this.settingsSection = section;
    this.settingsOpen = true;
  }

  get soundsOn(): boolean {
    return this.sounds.soundsOn;
  }

  set soundsOn(value: boolean) {
    const wasOn = this.sounds.soundsOn;
    this.sounds.soundsOn = value;
    if (value && !wasOn) this.sounds.play('toggle');
  }

  readonly accents = ACCENTS;
  accent: Accent = readAccent();

  pickAccent(accent: Accent): void {
    this.accent = accent;
    saveAccent(accent);
    this.sounds.play('select');
  }

  readonly soundThemes = SOUND_THEMES;
  readonly soundSamples: readonly { name: UiSoundName; label: string }[] = [
    { name: 'click', label: 'Click' },
    { name: 'select', label: 'Select' },
    { name: 'toggle', label: 'Toggle' },
    { name: 'open', label: 'Open' },
    { name: 'back', label: 'Back' },
    { name: 'success', label: 'Done' },
    { name: 'error', label: 'Problem' },
    { name: 'park', label: 'Park' },
  ];

  get soundTheme(): SoundTheme {
    return this.sounds.theme;
  }

  /** Shown as a whole percentage in Settings. */
  get soundVolume(): number {
    return Math.round(this.sounds.volume * 100);
  }

  pickSoundTheme(theme: SoundTheme): void {
    this.sounds.theme = theme;
    this.sounds.play('success');
  }

  setSoundVolume(event: Event): void {
    if (event.target instanceof HTMLInputElement) this.sounds.volume = Number(event.target.value) / 100;
  }

  previewSound(name: UiSoundName): void {
    this.sounds.play(name);
  }

  async connectBitbucket(email: string, token: HTMLInputElement): Promise<void> {
    if (this.busy) return;
    this.connectionError = '';
    this.busy = 'login';
    try {
      // Never send a credential to an old helper left on the app's port.
      const health = await this.repositories.getHealth();
      if (!health.ok || health.service !== 'git-repo-manager' || health.api !== this.repositories.apiVersion) {
        this.connectionError = HELPER_MISMATCH;
      } else {
        const auth = await this.repositories.connectBitbucket(email.trim(), token.value.trim());
        if (auth?.authenticated) {
          token.value = '';
          this.toasts.success('Connected to Bitbucket Cloud.');
          void this.loadRemote(auth);
          return;
        }
        this.connectionError = auth?.message || 'Gitroom could not verify the Bitbucket account. Try connecting again.';
      }
    } catch (error: unknown) {
      this.connectionError = errorMessage(error);
    } finally {
      this.busy = '';
      if (this.connectionError) this.toasts.error(this.connectionError);
    }
  }

  async signIn(): Promise<void> {
    this.busy = 'login';
    this.loginMessage = '';
    try {
      const start = await this.repositories.login();
      this.loginCode = start.code ?? '';
      this.loginUrl = start.url ?? (start.code ? 'https://github.com/login/device' : '');
      this.loginMessage = start.message;
      this.watchLogin();
    } catch (error: unknown) {
      const message = errorMessage(error);
      this.toasts.error(message);
      this.loginMessage = message;
    } finally {
      this.busy = '';
    }
  }

  async signOut(): Promise<void> {
    this.busy = 'logout';
    try {
      ++this.remoteRequest;
      this.remoteLoading = false;
      this.auth = await this.repositories.logout(this.provider, this.auth?.account ?? null);
      if (this.provider === 'github') {
        this.loginCode = '';
        this.loginUrl = '';
        this.loginMessage = '';
      }
      this.remoteError = '';
      this.connectionError = '';
      this.remoteRepos = [];
      this.toasts.success(`Signed out of ${this.providerName}.`);
      this.stopLoginWatch();
    } catch (error: unknown) {
      this.toasts.error(errorMessage(error));
    } finally {
      this.busy = '';
    }
  }

  async openGitHub(): Promise<void> {
    if (!this.loginUrl) return;
    try {
      await this.repositories.openLogin();
    } catch {
      window.open(this.loginUrl, '_blank', 'noopener');
    }
  }

  async copyLoginCode(): Promise<void> {
    if (!this.loginCode) return;
    await navigator.clipboard.writeText(this.loginCode);
    this.loginMessage = 'Copied the sign-in code.';
  }

  async minimizeWindow(): Promise<void> {
    await this.invokeWindow('window_minimize');
  }

  async closeWindow(): Promise<void> {
    await this.invokeWindow('window_close');
  }

  async toggleMaximize(): Promise<void> {
    const changed = await this.invokeWindow('window_toggle_maximize');
    if (changed) this.maximized = !this.maximized;
  }

  async refresh(): Promise<void> {
    const userRefresh = !this.loading || this.localRepos.length > 0;
    this.loading = true;
    this.localError = '';
    try {
      const config = await this.repositories.getConfig();
      this.roots = config.roots;
      this.platform = config.platform;
      if (!this.selectedRoot) {
        this.selectedRoot = this.savedFolder() || this.roots[0] || '';
      }
      void this.loadRemote();
      const [healthResult, localResult] = await Promise.allSettled([
        this.repositories.getHealth(),
        this.selectedRoot ? this.repositories.getLocalRepos(this.selectedRoot) : Promise.resolve([] as RepoSummary[]),
      ]);
      const errors: string[] = [];
      // Another Gitroom (or an old dev helper) can hold the port; its missing endpoints would otherwise fail one by one.
      if (healthResult.status === 'fulfilled' && healthResult.value.api !== this.repositories.apiVersion) {
        errors.push(HELPER_MISMATCH);
      }
      if (localResult.status === 'fulfilled') this.localRepos = localResult.value;
      else this.localError = errorMessage(localResult.reason);
      for (const message of new Set(errors)) this.toasts.error(message);
    } catch (error: unknown) {
      this.localError = errorMessage(error);
    } finally {
      this.loading = false;
      if (userRefresh) this.pulseRefresh();
    }
  }

  private pulseRefresh(): void {
    const generation = ++this.refreshGeneration;
    this.refreshPulse = false;
    if (this.refreshTimer) window.clearTimeout(this.refreshTimer);
    requestAnimationFrame(() => {
      if (generation !== this.refreshGeneration) return;
      this.refreshPulse = true;
      this.refreshTimer = window.setTimeout(() => {
        if (generation === this.refreshGeneration) this.refreshPulse = false;
      }, 420);
    });
  }

  async changeRoot(): Promise<void> {
    this.localError = '';
    this.selectedRoot = this.selectedRoot.trim();
    if (!this.selectedRoot) {
      this.toasts.error('Type a folder path, or press Choose.');
      this.localRepos = [];
      return;
    }
    this.rememberFolder(this.selectedRoot);
    try {
      this.localRepos = await this.repositories.getLocalRepos(this.selectedRoot);
      if (!this.roots.includes(this.selectedRoot)) {
        this.roots = [...this.roots, this.selectedRoot];
      }
    } catch (error: unknown) {
      this.localError = errorMessage(error);
    }
  }

  async chooseFolder(): Promise<void> {
    try {
      const picked = await open({
        directory: true,
        multiple: false,
        title: `Choose a folder on this ${this.platformName}`,
      });
      const path = Array.isArray(picked) ? picked[0] : picked;
      if (!path) {
        this.folderInput?.nativeElement.focus();
        return;
      }
      this.selectedRoot = path;
      await this.changeRoot();
    } catch (error: unknown) {
      this.toasts.error(errorMessage(error));
    }
  }

  uiClick(): void {
    this.sounds.play('click');
  }

  async runAction(repo: RepoSummary, action: 'fetch' | 'pull' | 'push'): Promise<void> {
    this.sounds.play('click');
    const key = `${repo.path}:${action}`;
    this.busy = key;
    try {
      const result = await this.repositories.localAction(repo.path, action);
      if (result.repo) this.replaceRepo(result.repo);
      this.toasts.success(this.actionLabel(action));
      this.sounds.play('success');
    } catch (error: unknown) {
      this.toasts.error(errorMessage(error));
      this.sounds.play('error');
    } finally {
      this.busy = '';
    }
  }

  async copyHere(name: string): Promise<void> {
    const url = name.trim().replace(/\/+$/, '');
    if (!url || this.busy) return;
    if (!this.selectedRoot) {
      this.toasts.error('Pick a folder first.');
      return;
    }
    const folder = url.split('/').pop()?.replace(/\.git$/, '');
    if (!folder || folder === '.' || folder === '..') {
      this.toasts.error('Enter a repository name or clone URL.');
      return;
    }
    const root = this.selectedRoot;
    this.busy = 'clone';
    try {
      const result = await this.repositories.clone(this.provider, url, `${root}/${folder}`, this.protocol);
      if (result.repo && root === this.selectedRoot) {
        this.localRepos = [...this.localRepos, result.repo].sort((a, b) => a.path.localeCompare(b.path));
      }
      this.toasts.success(`Copied onto this ${this.platformName}.`);
      this.sounds.play('success');
    } catch (error: unknown) {
      this.toasts.error(errorMessage(error));
      this.sounds.play('error');
    } finally {
      this.busy = '';
    }
  }

  async createRepository(): Promise<void> {
    if (!this.remoteName.trim() || !this.auth?.authenticated || this.busy || this.remoteLoading) return;
    const bitbucket = this.provider === 'bitbucket';
    if (bitbucket && !this.workspace) return;
    this.busy = 'create-remote';
    try {
      await this.repositories.createRemote({
        provider: this.provider,
        protocol: this.protocol,
        project: bitbucket ? this.projectKey.trim() || undefined : undefined,
        name: bitbucket ? `${this.workspace}/${this.remoteName.trim()}` : this.remoteName.trim(),
        visibility: this.remoteVisibility,
        description: this.remoteDescription,
        source: this.remoteSource || undefined,
        push: this.remotePush,
      });
      this.remoteName = '';
      this.remoteDescription = '';
      this.remoteSource = '';
      this.remoteVisibility = 'private';
      this.remotePush = true;
      this.toasts.success(`Made the ${this.providerName} repo.`);
      void this.loadRemote(this.auth);
    } catch (error: unknown) {
      this.toasts.error(errorMessage(error));
    } finally {
      this.busy = '';
    }
  }

  get openRepo(): RepoSummary | undefined {
    return this.selectedRepo ? this.localRepos.find((repo) => repo.path === this.selectedRepo) : undefined;
  }

  selectRepo(repo: RepoSummary): void {
    if (this.selectedRepo === repo.path) return;
    this.rememberRepoUse(repo.path);
    this.sounds.play('select');
    this.listScroll = this.stagePane?.nativeElement.scrollTop ?? 0;
    this.selectedRepo = repo.path;
  }

  closeRepo(): void {
    this.sounds.play('back');
    this.selectedRepo = '';
    // The list was display:none while the repo was open; put it back where the user left it.
    requestAnimationFrame(() => {
      if (this.stagePane) this.stagePane.nativeElement.scrollTop = this.listScroll;
    });
  }

  get activeLocalRepos(): RepoSummary[] {
    const active = this.localRepos.filter((repo) => !this.parkedPaths.has(repo.path));
    return active
      .map((repo, index) => ({ repo, index }))
      .sort((a, b) => (this.repoLastUsed[b.repo.path] ?? 0) - (this.repoLastUsed[a.repo.path] ?? 0) || a.index - b.index)
      .map(({ repo }) => repo);
  }

  get parkedRepos(): RepoSummary[] {
    return this.localRepos.filter((repo) => this.parkedPaths.has(repo.path));
  }

  get visibleRemoteRepos(): RemoteRepo[] {
    const query = this.remoteQuery.trim().toLowerCase();
    if (!query) return this.remoteRepos;
    return this.remoteRepos.filter((repo) =>
      `${repo.nameWithOwner} ${repo.description ?? ''}`.toLowerCase().includes(query),
    );
  }

  get visibleLocalRepos(): RepoSummary[] {
    const query = this.workspaceQuery.trim().toLowerCase();
    const active = this.activeLocalRepos;
    if (!query) return active;
    return active.filter((repo) =>
      repo.name.toLowerCase().includes(query) || repo.path.toLowerCase().includes(query),
    );
  }

  get visibleParkedRepos(): RepoSummary[] {
    const query = this.workspaceQuery.trim().toLowerCase();
    const parked = this.parkedRepos;
    if (!query) return parked;
    return parked.filter((repo) =>
      repo.name.toLowerCase().includes(query) || repo.path.toLowerCase().includes(query),
    );
  }

  isParked(path: string): boolean {
    return this.parkedPaths.has(path);
  }

  parkRepo(repo: RepoSummary): void {
    if (this.isParked(repo.path)) return;
    this.parkedPaths.add(repo.path);
    this.saveParking();
    if (this.selectedRepo === repo.path) this.selectedRepo = '';
    this.sounds.play('park');
    this.toasts.success(`Parked ${repo.name}.`);
  }

  unparkRepo(repo: RepoSummary): void {
    if (!this.isParked(repo.path)) return;
    this.parkedPaths.delete(repo.path);
    this.saveParking();
    this.sounds.play('select');
    this.toasts.success(`Brought ${repo.name} back.`);
  }

  private loadParking(): Set<string> {
    try {
      const raw = localStorage.getItem('gitroom.parking');
      if (!raw) return new Set();
      const paths = JSON.parse(raw) as unknown;
      if (!Array.isArray(paths)) return new Set();
      return new Set(paths.filter((path): path is string => typeof path === 'string'));
    } catch {
      return new Set();
    }
  }

  private loadLastUsed(): Record<string, number> {
    try {
      const raw = localStorage.getItem('gitroom.repo-last-used');
      if (!raw) return {};
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      return Object.fromEntries(
        Object.entries(parsed).filter((entry): entry is [string, number] =>
          typeof entry[0] === 'string' && typeof entry[1] === 'number' && Number.isFinite(entry[1]),
        ),
      );
    } catch {
      return {};
    }
  }

  private rememberRepoUse(path: string): void {
    const newest = Object.values(this.repoLastUsed).reduce((max, value) => Math.max(max, value), 0);
    this.repoLastUsed[path] = Math.max(Date.now(), newest + 1);
    try {
      localStorage.setItem('gitroom.repo-last-used', JSON.stringify(this.repoLastUsed));
    } catch {
      // Recency still applies for this visit.
    }
  }

  private saveParking(): void {
    try {
      localStorage.setItem('gitroom.parking', JSON.stringify([...this.parkedPaths]));
    } catch {
      // Parking still applies for this visit.
    }
  }

  actionBusy(repo: RepoSummary, action: string): boolean {
    return this.busy === `${repo.path}:${action}`;
  }

  actionLabel(action: 'fetch' | 'pull' | 'push'): string {
    if (action === 'fetch') return 'Checked for new work.';
    if (action === 'pull') return `Brought the new work onto this ${this.platformName}.`;
    return 'Sent your work to the remote.';
  }

  replaceRepo(updated: RepoSummary): void {
    this.localRepos = this.localRepos.map((repo) => repo.path === updated.path ? updated : repo);
  }

  private watchLogin(): void {
    this.stopLoginWatch();
    this.loginTimer = window.setInterval(() => {
      void this.pollLogin();
    }, 2000);
  }

  private async pollLogin(): Promise<void> {
    if (!this.loginCode) {
      this.stopLoginWatch();
      return;
    }
    try {
      const auth = await this.repositories.getAuth('github');
      if (this.provider !== 'github' || !this.loginCode) return;
      this.auth = auth;
      if (auth.authenticated) {
        this.loginCode = '';
        this.loginUrl = '';
        this.loginMessage = '';
        this.toasts.success('Signed in to GitHub.');
        this.stopLoginWatch();
        void this.loadRemote(auth);
        return;
      }
      if (!auth.pending && auth.login_error) {
        this.loginMessage = auth.login_error;
        this.stopLoginWatch();
      }
    } catch {
      // Keep the code on screen until GitHub answers.
    }
  }

  private stopLoginWatch(): void {
    if (this.loginTimer !== null) {
      window.clearInterval(this.loginTimer);
      this.loginTimer = null;
    }
  }

  private savedFolder(): string {
    try {
      return localStorage.getItem('gitroom.folder') ?? '';
    } catch {
      return '';
    }
  }

  private rememberFolder(folder: string): void {
    try {
      localStorage.setItem('gitroom.folder', folder);
    } catch {
      // The folder still applies for this visit.
    }
  }

  private async invokeWindow(command: 'window_minimize' | 'window_close' | 'window_toggle_maximize'): Promise<boolean> {
    const result = await this.invoke<void>(command);
    return result !== null;
  }

  private async invoke<T>(command: string): Promise<T | null> {
    const tauri = (globalThis as { __TAURI_INTERNALS__?: { invoke: (cmd: string) => Promise<T> } }).__TAURI_INTERNALS__;
    if (!tauri) return null;
    try {
      return await tauri.invoke(command);
    } catch (error: unknown) {
      console.error(error);
      return null;
    }
  }
}

function readPreference(key: string): string {
  try {
    return localStorage.getItem(`gitroom.${key}`) ?? '';
  } catch {
    return '';
  }
}

function savePreference(key: string, value: string): void {
  try {
    localStorage.setItem(`gitroom.${key}`, value);
  } catch {
    // The selection still applies for this visit.
  }
}

const RAIL_KEY = 'gitroom.rail';

function readRailHidden(): boolean {
  try {
    return localStorage.getItem(RAIL_KEY) === 'hidden';
  } catch {
    return false;
  }
}
