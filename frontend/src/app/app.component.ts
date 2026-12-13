import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { AfterViewInit, Component, ElementRef, HostListener, OnDestroy, ViewChild, inject } from '@angular/core';
import { AuthStatus, RemoteRepo, RepoSummary, RepositoryService } from './repository.service';
import { SignalField } from './signal-field';
import { SOUND_THEMES, SoundTheme, UiSoundName, UiSoundsService } from './ui-sounds.service';
import { ToastService } from './toast.service';
import { ToastStackComponent } from './toast-stack.component';
import { RepoDetailComponent } from './repo-detail.component';
import { TooltipLayerComponent } from './tooltip-layer.component';
import { errorMessage } from './errors';

@Component({
  selector: 'grm-root',
  standalone: true,
  imports: [CommonModule, FormsModule, ToastStackComponent, RepoDetailComponent, TooltipLayerComponent],
  templateUrl: './app.component.html',
})
export class AppComponent implements AfterViewInit, OnDestroy {
  private readonly repositories = inject(RepositoryService);
  private readonly sounds = inject(UiSoundsService);
  private readonly toasts = inject(ToastService);

  @ViewChild('planet') private planetCanvas?: ElementRef<HTMLCanvasElement>;
  @ViewChild('stage', { static: true }) private stagePane?: ElementRef<HTMLElement>;
  @ViewChild('folderInput') private folderInput?: ElementRef<HTMLInputElement>;
  private planet: SignalField | null = null;

  roots: string[] = [];
  selectedRoot = '';
  localRepos: RepoSummary[] = [];
  remoteRepos: RemoteRepo[] = [];
  auth: AuthStatus | null = null;
  loading = true;
  busy = '';

  cloneUrl = '';
  cloneDestination = '';
  remoteName = '';
  remoteVisibility: 'public' | 'private' | 'internal' = 'private';
  remoteDescription = '';
  remoteSource = '';
  remotePush = true;
  settingsOpen = false;
  settingsSection: 'github' | 'workspaces' | 'sound' | 'start' | 'buttons' | 'ai' | 'about' = 'github';
  parkingLotOpen = true;
  private parkedPaths = new Set<string>();
  loginCode = '';
  loginUrl = '';
  loginMessage = '';
  private loginTimer: number | null = null;
  maximized = false;
  showMore = false;
  workspaceQuery = '';
  selectedRepo = '';
  /** Scroll position of the repo list, restored when leaving a repo's view. */
  private listScroll = 0;
  railHidden = readRailHidden();
  /** Workspace hidden, globe takes the pointer. */
  globeMode = false;

  async ngOnInit(): Promise<void> {
    this.parkedPaths = this.loadParking();
    await this.refresh();
  }

  ngAfterViewInit(): void {
    const canvas = this.planetCanvas?.nativeElement;
    if (!canvas) return;
    this.planet = new SignalField(canvas);
    this.planet.start();
    this.planet.setScrollElement(this.stagePane?.nativeElement ?? null);
  }

  ngOnDestroy(): void {
    this.stopLoginWatch();
    this.planet?.stop();
    this.planet = null;
  }

  @HostListener('document:keydown.escape', ['$event'])
  onEscape(event: KeyboardEvent): void {
    if (this.settingsOpen) {
      this.closeSettings();
      return;
    }
    // Escape inside a field belongs to the field (clearing a search, leaving a message box), not to navigation.
    if (event.target instanceof Element && event.target.closest('input, textarea, select')) return;
    if (this.globeMode) {
      this.toggleGlobe(false);
      return;
    }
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

  toggleGlobe(on = !this.globeMode): void {
    if (on === this.globeMode) return;
    this.globeMode = on;
    this.sounds.play(on ? 'open' : 'back');
    this.planet?.setPlayMode(on);
  }

  closeSettings(): void {
    this.sounds.play('back');
    this.settingsOpen = false;
  }

  openSettings(section: typeof this.settingsSection = 'github'): void {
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
      this.auth = await this.repositories.logout(this.auth?.account ?? null);
      this.loginCode = '';
      this.loginUrl = '';
      this.loginMessage = '';
      this.remoteRepos = [];
      this.toasts.success('Signed out of GitHub.');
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
    this.loading = true;
    try {
      const config = await this.repositories.getConfig();
      this.roots = config.roots;
      if (!this.selectedRoot) {
        this.selectedRoot = this.savedFolder() || this.roots[0] || '';
      }
      if (!this.cloneDestination && this.selectedRoot) {
        this.cloneDestination = `${this.selectedRoot}/new-repository`;
      }
      const [healthResult, authResult, localResult, remoteResult] = await Promise.allSettled([
        this.repositories.getHealth(),
        this.repositories.getAuth(),
        this.selectedRoot ? this.repositories.getLocalRepos(this.selectedRoot) : Promise.resolve([] as RepoSummary[]),
        this.repositories.getRemoteRepos(),
      ]);
      const errors: string[] = [];
      // Another Gitroom (or an old dev helper) can hold the port; its missing endpoints would otherwise fail one by one.
      if (healthResult.status === 'fulfilled' && healthResult.value.api !== this.repositories.apiVersion) {
        errors.push('The Gitroom helper on 127.0.0.1:8787 is an older build, so file previews and newer features will fail. Quit other Gitroom copies or restart scripts/dev.sh.');
      }
      if (authResult.status === 'fulfilled') this.auth = authResult.value;
      else errors.push(errorMessage(authResult.reason));
      if (localResult.status === 'fulfilled') this.localRepos = localResult.value;
      else errors.push(errorMessage(localResult.reason));
      if (remoteResult.status === 'fulfilled') this.remoteRepos = remoteResult.value;
      else errors.push(errorMessage(remoteResult.reason));
      for (const message of new Set(errors)) this.toasts.error(message);
    } catch (error: unknown) {
      this.toasts.error(errorMessage(error));
    } finally {
      this.loading = false;
    }
  }

  async changeRoot(): Promise<void> {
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
      this.toasts.error(errorMessage(error));
    }
  }

  async chooseFolder(): Promise<void> {
    const picked = await this.invoke<string | null>('pick_folder');
    if (!picked) {
      this.folderInput?.nativeElement.focus();
      return;
    }
    this.selectedRoot = picked;
    await this.changeRoot();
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

  async copyHere(nameWithOwner: string): Promise<void> {
    this.cloneUrl = nameWithOwner;
    this.cloneDestination = '';
    await this.cloneRepository();
  }

  async cloneRepository(): Promise<void> {
    if (!this.cloneUrl) return;
    if (!this.cloneDestination) {
      if (!this.selectedRoot) {
        this.toasts.error('Pick a folder first.');
        return;
      }
      const folder = this.cloneUrl.split('/').pop()?.replace(/\.git$/, '') || 'repository';
      this.cloneDestination = `${this.selectedRoot}/${folder}`;
    }
    this.busy = 'clone';
    try {
      const result = await this.repositories.clone(this.cloneUrl, this.cloneDestination);
      if (result.repo) this.localRepos = [...this.localRepos, result.repo].sort((a, b) => a.path.localeCompare(b.path));
      this.cloneUrl = '';
      this.cloneDestination = '';
      this.toasts.success('Copied onto this Mac.');
      this.sounds.play('success');
    } catch (error: unknown) {
      this.toasts.error(errorMessage(error));
      this.sounds.play('error');
    } finally {
      this.busy = '';
    }
  }

  async createRepository(): Promise<void> {
    if (!this.remoteName) return;
    this.busy = 'create-remote';
    try {
      await this.repositories.createRemote({
        name: this.remoteName,
        visibility: this.remoteVisibility,
        description: this.remoteDescription,
        source: this.remoteSource || undefined,
        push: this.remotePush,
      });
      this.remoteName = '';
      this.remoteDescription = '';
      this.toasts.success('Made the GitHub repo.');
      this.remoteRepos = await this.repositories.getRemoteRepos();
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
    return this.localRepos.filter((repo) => !this.parkedPaths.has(repo.path));
  }

  get parkedRepos(): RepoSummary[] {
    return this.localRepos.filter((repo) => this.parkedPaths.has(repo.path));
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
    if (action === 'pull') return 'Brought the new work onto this Mac.';
    return 'Sent your work to GitHub.';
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
      const auth = await this.repositories.getAuth();
      this.auth = auth;
      if (auth.authenticated) {
        this.loginCode = '';
        this.loginUrl = '';
        this.loginMessage = '';
        this.toasts.success('Signed in to GitHub.');
        this.stopLoginWatch();
        try {
          this.remoteRepos = await this.repositories.getRemoteRepos();
        } catch {
          this.remoteRepos = [];
        }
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

const RAIL_KEY = 'gitroom.rail';

function readRailHidden(): boolean {
  try {
    return localStorage.getItem(RAIL_KEY) === 'hidden';
  } catch {
    return false;
  }
}
