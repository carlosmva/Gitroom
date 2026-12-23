import { HttpErrorResponse } from '@angular/common/http';
import { Component, ElementRef, EventEmitter, HostListener, Input, OnChanges, OnDestroy, Output, SimpleChanges, ViewChild, inject } from '@angular/core';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { FormsModule } from '@angular/forms';
import { errorMessage } from './errors';
import { FileTreeNode, FileTreeRow, buildFileTree, flattenFileTree } from './file-tree';
import { GraphLayout, LaidCommit, ROW_HEIGHT, laneX, layoutHistory, rowY } from './history-graph';
import {
  BranchAction,
  ChangeSet,
  ChangedFile,
  CommitFile,
  ConflictChoice,
  DiffLine,
  DiffMode,
  HistoryAction,
  FileDiff,
  FileStatus,
  RepoSummary,
  RepositoryService,
  StashAction,
  StashEntry,
} from './repository.service';
import { PullRequestsComponent } from './pull-requests.component';
import { ToastService } from './toast.service';
import { UiSoundsService } from './ui-sounds.service';
import { PreviewKind, hasTextDiff, previewKind } from './preview';

interface PreviewSide {
  label: 'Before' | 'After' | 'Ours' | 'Theirs';
  url: string;
  /** Trusted iframe source; set for PDFs only. */
  frame: SafeResourceUrl | null;
  size: string;
  missing: boolean;
}

interface Preview {
  kind: PreviewKind;
  sides: PreviewSide[];
}

/** Unfinished commit messages per repo path, kept while the app runs so leaving a repo does not lose them. */
const drafts = new Map<string, string>();

type Tab = 'changes' | 'history' | 'pulls';
type StageState = 'all' | 'some' | 'none' | 'conflict';
type TreeKind = 'changes' | 'commit';

interface DiffTarget {
  file: string;
  mode: DiffMode;
  hash?: string;
  oldPath: string | null;
}

type MenuTarget = { row: LaidCommit; node?: never } | { node: FileTreeNode<ChangedFile>; row?: never };
type ContextMenu = MenuTarget & { x: number; y: number; trigger: HTMLElement };

interface Confirmation {
  title: string;
  explanation: string;
  label: string;
  apply: () => void;
  detail?: string;
}

/** Header lines every diff has; the file path is already in the pane header. */
const HIDDEN_META = /^(diff --git |index |--- |\+\+\+ )/;
const SUBJECT_LIMIT = 72;
const STATUS_LETTER: Record<string, string> = {
  added: 'A',
  modified: 'M',
  deleted: 'D',
  renamed: 'R',
  untracked: 'U',
  conflict: '!',
  typechange: 'T',
};

@Component({
  selector: 'grm-repo-detail',
  standalone: true,
  imports: [FormsModule, PullRequestsComponent],
  templateUrl: './repo-detail.component.html',
})
export class RepoDetailComponent implements OnChanges, OnDestroy {
  private readonly repositories = inject(RepositoryService);
  private readonly toasts = inject(ToastService);
  private readonly sounds = inject(UiSoundsService);

  @Input({ required: true }) repo!: RepoSummary;
  /** Fresh summary after this panel changed the repo; the parent swaps it into its list. */
  @Output() readonly repoChanged = new EventEmitter<RepoSummary>();

  readonly rowHeight = ROW_HEIGHT;
  readonly subjectLimit = SUBJECT_LIMIT;
  readonly laneX = laneX;
  readonly rowY = rowY;

  tab: Tab = 'changes';
  busy: '' | 'branch' | 'stage' | 'commit' | 'history' | 'stash' = '';
  branches: string[] = [];
  workingBranch = '';
  @ViewChild('toolsPanel') private toolsPanel!: ElementRef<HTMLDialogElement>;
  tools: 'branches' | 'stashes' = 'branches';
  toolsError = '';
  branchAction: BranchAction = 'create';
  branchName = '';
  branchTarget = '';
  stashMessage = '';
  stashes: StashEntry[] | null = null;
  stashesLoading = false;

  changes: ChangeSet | null = null;
  changesLoading = false;
  changeRows: FileTreeRow<ChangedFile>[] = [];
  stagedCount = 0;
  conflictCount = 0;
  message = '';
  private changeTree: FileTreeNode<ChangedFile>[] = [];
  private stageStates = new Map<string, StageState>();
  private readonly collapsedChanges = new Set<string>();

  graph: GraphLayout | null = null;
  historyLoading = false;
  selectedCommit: LaidCommit | null = null;
  commitRows: FileTreeRow<CommitFile>[] = [];
  commitFilesLoading = false;
  copiedHash = '';
  private commitTree: FileTreeNode<CommitFile>[] = [];
  private readonly collapsedCommit = new Set<string>();
  private copiedTimer: number | null = null;
  /** True once the user picked a commit; until then the selection follows the newest commit. */
  private commitPinned = false;
  contextMenu: ContextMenu | null = null;
  private readonly host = inject(ElementRef<HTMLElement>);
  @ViewChild('menuPanel') private menuPanel?: ElementRef<HTMLElement>;
  @ViewChild('confirmation') private confirmation!: ElementRef<HTMLDialogElement>;
  pending: Confirmation | null = null;
  /** Short-lived cue for tab, branch, and commit transitions. Cleared so a later change can restart it. */
  motionKind: '' | 'tab' | 'branch' | 'commit' = '';
  /** Paths that just staged or unstaged, used for a one-shot row flash. */
  flashPaths = new Set<string>();
  private motionGeneration = 0;
  private motionTimer: number | null = null;
  private stageGeneration = 0;
  private stageTimer: number | null = null;

  diffTarget: DiffTarget | null = null;
  diff: FileDiff | null = null;
  diffLines: DiffLine[] = [];
  diffLoading = false;
  preview: Preview | null = null;
  /** Which side a PDF shows; PDFs are too tall to sit side by side. */
  pdfSide = 0;
  /** SVGs can show the picture or the line diff. */
  diffView: 'preview' | 'text' = 'preview';
  private previewNonce = 0;
  private commitFiles: CommitFile[] = [];
  private readonly sanitizer = inject(DomSanitizer);
  private diffRequest = 0;
  private emitted: RepoSummary | null = null;

  ngOnChanges(changes: SimpleChanges): void {
    const change = changes['repo'];
    // Our own emitted summary coming back down needs no reload: the action that emitted it already did one.
    if (!change || this.repo === this.emitted) return;
    const previous: RepoSummary | undefined = change.previousValue;
    if (previous?.path === this.repo.path) {
      void this.reload(true);
      return;
    }
    if (previous) this.storeDraft(previous.path);
    this.reset();
    this.message = drafts.get(this.repo.path) ?? '';
    this.tab = this.repo.clean ? 'history' : 'changes';
    void this.loadBranches();
    void this.reload(false);
  }

  ngOnDestroy(): void {
    this.clearCopiedTimer();
    this.clearMotionTimers();
    this.storeDraft(this.repo.path);
    this.diffRequest += 1;
  }

  // ── Tabs and branch ──────────────────────────────────────────────

  setTab(tab: Tab): void {
    if (tab === this.tab) return;
    this.closeContextMenu();
    this.tab = tab;
    this.pulse('tab');
    if (tab === 'pulls') return;
    const wantsCommitDiff = tab === 'history';
    if (this.diffTarget && (this.diffTarget.mode === 'commit') !== wantsCommitDiff) this.clearDiff();
    if (wantsCommitDiff && !this.diffTarget) this.openFirstCommitFile();
  }

  selectBranch(select: HTMLSelectElement): void {
    const branch = select.value;
    select.value = this.workingBranch;
    if (branch && branch !== this.workingBranch) void this.changeBranch(branch, false);
  }

  private async changeBranch(branch: string, stash: boolean): Promise<void> {
    if (this.busy) return;
    const path = this.repo.path;
    this.busy = 'branch';
    try {
      const result = await this.repositories.switchBranch(path, branch, stash);
      if (this.repo.path !== path) return;
      this.workingBranch = result.repo?.branch ?? branch;
      this.emitRepo(result.repo);
      this.toasts.success(result.message);
      await this.reloadAfterBranchChange();
    } catch (error: unknown) {
      if (this.repo.path !== path) return;
      if (!stash && error instanceof HttpErrorResponse && error.status === 409) {
        this.ask({
          title: `Switch to ${branch}?`,
          detail: errorMessage(error),
          explanation: 'Git would overwrite local changes. Save staged, unstaged, and untracked changes in Stashes before switching. Nothing will be applied to the destination branch.',
          label: 'Stash and switch',
          apply: () => void this.changeBranch(branch, true),
        });
      } else {
        this.fail(error);
        if (stash) {
          await this.loadBranches();
          await this.reload(false);
        }
      }
    } finally {
      if (this.repo.path === path) this.busy = '';
    }
  }

  openTools(tools: 'branches' | 'stashes'): void {
    this.tools = tools;
    this.toolsError = '';
    this.toolsPanel.nativeElement.showModal();
    if (tools === 'branches') {
      this.branchName = '';
      this.branchTarget = '';
      this.branchAction = 'create';
      void this.loadBranches();
    } else {
      void this.loadStashes();
    }
  }

  submitBranchAction(): void {
    if (this.busy || this.changes?.operation || this.conflictCount) return;
    const action = this.branchAction;
    const branch = (action === 'create' || action === 'rename' ? this.branchName : this.branchTarget).trim();
    if (!branch) return;
    if (action === 'delete' || action === 'merge') {
      this.ask({
        title: action === 'delete' ? `Delete ${branch}?` : `Merge ${branch} into ${this.workingBranch}?`,
        explanation: action === 'delete'
          ? 'Git will refuse to delete a checked-out branch or one that has not been merged.'
          : 'This updates the current branch. If Git finds conflicts, resolve them in Changes before continuing.',
        label: action === 'delete' ? 'Delete branch' : 'Merge branch',
        apply: () => void this.runBranchAction(action, branch),
      });
    } else {
      void this.runBranchAction(action, branch);
    }
  }

  private async runBranchAction(action: BranchAction, branch: string): Promise<void> {
    const path = this.repo.path;
    this.toolsError = '';
    this.busy = 'branch';
    try {
      const result = await this.repositories.branchAction(path, action, branch);
      if (this.repo.path !== path) return;
      this.emitRepo(result.repo);
      this.toasts.success(result.message);
      this.toolsPanel.nativeElement.close();
      await this.loadBranches();
      if (action !== 'delete') await this.reloadAfterBranchChange();
    } catch (error: unknown) {
      if (this.repo.path !== path) return;
      if (action === 'merge') {
        await this.reload(false);
        if (this.conflictCount) {
          this.toolsPanel.nativeElement.close();
          this.setTab('changes');
          this.openConflict();
        }
      }
      this.failTool(error);
    } finally {
      if (this.repo.path === path) this.busy = '';
    }
  }

  private async reloadAfterBranchChange(): Promise<void> {
    this.pulse('branch');
    this.selectedCommit = null;
    this.commitPinned = false;
    this.clearDiff();
    await this.reload(false);
  }

  saveStash(): void {
    if (!this.busy && !this.changes?.operation && !this.conflictCount) {
      void this.runStash({ action: 'save', message: this.stashMessage.trim() });
    }
  }

  useStash(action: 'apply' | 'drop', entry: StashEntry): void {
    if (this.busy) return;
    this.ask({
      title: action === 'apply' ? `Apply ${entry.selector}?` : `Delete ${entry.selector}?`,
      explanation: action === 'apply'
        ? 'Restore these changes, including their staged state, on the current branch. The stash entry stays saved even if there are conflicts.'
        : 'Remove this saved entry permanently. Your working files will not change.',
      label: action === 'apply' ? 'Apply stash' : 'Delete stash',
      apply: () => void this.runStash({ action, selector: entry.selector, hash: entry.hash }),
    });
  }

  private async runStash(action: StashAction): Promise<void> {
    const path = this.repo.path;
    this.toolsError = '';
    this.busy = 'stash';
    try {
      const result = await this.repositories.stashAction(path, action);
      if (this.repo.path !== path) return;
      this.emitRepo(result.repo);
      this.toasts.success(result.message);
      if (action.action === 'save') this.stashMessage = '';
      if (action.action === 'apply') {
        this.toolsPanel.nativeElement.close();
        this.setTab('changes');
      }
    } catch (error: unknown) {
      if (this.repo.path === path) this.failTool(error);
    } finally {
      if (this.repo.path === path) {
        if (action.action !== 'drop') await this.loadChanges();
        if (action.action === 'apply' && this.conflictCount) {
          this.toolsPanel.nativeElement.close();
          this.setTab('changes');
          this.openConflict();
          if (this.toolsError) this.toasts.error(this.toolsError);
        }
        if (this.toolsPanel.nativeElement.open && this.tools === 'stashes') await this.loadStashes();
        this.busy = '';
      }
    }
  }

  private async loadStashes(): Promise<void> {
    if (this.stashesLoading) return;
    const path = this.repo.path;
    this.stashesLoading = true;
    try {
      const stashes = await this.repositories.getStashes(path);
      if (this.repo.path === path) this.stashes = stashes;
    } catch (error: unknown) {
      if (this.repo.path === path) {
        this.stashes = null;
        this.fail(error);
      }
    } finally {
      if (this.repo.path === path) this.stashesLoading = false;
    }
  }

  // ── Changes and staging ──────────────────────────────────────────

  stageState(path: string): StageState {
    return this.stageStates.get(path) ?? 'none';
  }

  get allStaged(): boolean {
    return this.stagedCount > 0 && !!this.changes?.files.every(file => file.conflict || !file.unstaged);
  }

  get subjectLength(): number {
    return this.message.split('\n', 1)[0].trim().length;
  }

  get canCommit(): boolean {
    return !this.busy && !this.changes?.operation && this.stagedCount > 0 && this.conflictCount === 0 && this.message.trim().length > 0;
  }

  toggleStage(node: FileTreeNode<ChangedFile>): void {
    if (this.busy) return;
    const files = node.files.filter(file => !file.conflict);
    if (this.stageState(node.path) === 'all') void this.unstageFiles(files);
    else void this.stageFiles(files.filter(file => !!file.unstaged));
  }

  stageAll(): void {
    if (this.changes) void this.stageFiles(this.changes.files.filter(file => !file.conflict && !!file.unstaged));
  }

  unstageAll(): void {
    if (this.changes) void this.unstageFiles(this.changes.files.filter((file) => file.staged));
  }

  openConflict(): void {
    const conflict = this.changes?.files.find(file => file.conflict);
    if (conflict) this.openChange(conflict);
  }

  openChange(file: ChangedFile, mode?: DiffMode): void {
    this.diffTarget = { file: file.path, mode: pickMode(file, mode), oldPath: file.old_path };
    void this.loadDiff();
  }

  switchDiffMode(mode: DiffMode): void {
    const file = this.changes?.files.find((entry) => entry.path === this.diffTarget?.file);
    if (file) this.openChange(file, mode);
  }

  changedFile(path: string): ChangedFile | undefined {
    return this.changes?.files.find((file) => file.path === path);
  }

  commitShortcut(event: KeyboardEvent): void {
    if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    void this.commit(false);
  }

  async commit(push: boolean): Promise<void> {
    if (!this.canCommit) return;
    const headBefore = this.graph?.rows[0]?.hash;
    this.busy = 'commit';
    try {
      const result = await this.repositories.commit(this.repo.path, this.message, push);
      this.toasts.success(result.message);
      this.sounds.play('success');
      this.emitRepo(result.repo);
    } catch (error: unknown) {
      this.fail(error);
      this.sounds.play('error');
    } finally {
      this.busy = '';
    }
    if (this.diffTarget?.mode !== 'commit') this.clearDiff();
    await this.reload(true);
    // A failed push still leaves a new commit; clear the draft whenever HEAD moved.
    if (this.graph?.rows[0]?.hash !== headBefore) {
      this.message = '';
      drafts.delete(this.repo.path);
      this.pulse('commit');
    }
  }

  // ── Context menus and file actions ────────────────────────────────

  openMenu(event: MouseEvent | KeyboardEvent, target: MenuTarget): void {
    if (!(event.currentTarget instanceof HTMLElement)) return;
    event.preventDefault();
    event.stopPropagation();
    const trigger = event.currentTarget;
    const box = this.host.nativeElement.getBoundingClientRect();
    const anchor = trigger.getBoundingClientRect();
    const pointer = event instanceof MouseEvent && event.button === 2;
    const x = (pointer ? event.clientX : anchor.left) - box.left;
    const y = (pointer ? event.clientY : anchor.bottom) - box.top;
    this.contextMenu = { ...target, trigger, x, y };
    if (target.row) void this.selectCommit(target.row);
    else if (target.node.entry) this.openChange(target.node.entry);
    requestAnimationFrame(() => {
      const panel = this.menuPanel?.nativeElement;
      if (!panel) return;
      panel.style.left = `${Math.max(0, Math.min(x, box.width - panel.offsetWidth))}px`;
      panel.style.top = `${Math.max(0, Math.min(y, box.height - panel.offsetHeight))}px`;
      panel.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true });
    });
  }

  menuKey(event: KeyboardEvent): void {
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.stopPropagation();
      this.contextMenu?.trigger.focus({ preventScroll: true });
      this.closeContextMenu();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const items = this.menuPanel!.nativeElement.querySelectorAll<HTMLButtonElement>('button:enabled');
    const current = Array.prototype.indexOf.call(items, event.target);
    items[(current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
  }

  async copyPath(path: string): Promise<void> {
    this.closeContextMenu();
    try {
      await navigator.clipboard.writeText(path);
      this.toasts.success('Copied relative path.');
    } catch {
      this.toasts.error('Could not copy that path.');
    }
  }

  stageFromMenu(file: ChangedFile, stage: boolean): void {
    this.closeContextMenu();
    if (this.busy || file.conflict) return;
    if (stage) void this.stageFiles([file]);
    else void this.unstageFiles([file]);
  }

  sideDeleted(file: ChangedFile, side: 'ours' | 'theirs'): boolean {
    const code = file.conflict;
    return code === 'DD' || (side === 'ours' ? code === 'DU' || code === 'UA' : code === 'UD' || code === 'AU');
  }

  containsConflict(node: FileTreeNode<ChangedFile>): boolean {
    return node.files.some((file) => !!file.conflict);
  }

  confirmIgnore(node: FileTreeNode<ChangedFile>): void {
    const path = this.repo.path;
    const target = node.dir ? 'folder' : 'file';
    this.ask({
      title: node.path,
      explanation: `Add this exact ${target} to the root .gitignore? This does not remove files or change staging. Git still shows changes to tracked files.`,
      label: 'Add to .gitignore',
      apply: () => void this.runStaging(() => this.repositories.ignore(path, node.path, node.dir), ['.gitignore'], true),
    });
  }

  confirmFile(file: ChangedFile, choice: ConflictChoice): void {
    const path = this.repo.path;
    const explanation = choice === 'edited'
      ? 'Stage the current working copy, or its deletion, as the resolution?'
      : this.sideDeleted(file, choice)
        ? `The ${choice} side deleted this file. Remove the working copy and stage the deletion?`
        : `Replace the entire file with ${choice} and stage it? Any manual edits to this file will be lost.`;
    this.ask({
      title: file.path,
      explanation,
      label: choice === 'edited' ? 'Mark resolved' : `Use ${choice}`,
      apply: () => void this.runStaging(() => this.repositories.resolve(path, file.path, choice), [file.path], true),
    });
  }

  private ask(confirmation: Confirmation): void {
    this.contextMenu?.trigger.focus({ preventScroll: true });
    this.closeContextMenu();
    this.pending = confirmation;
    this.confirmation.nativeElement.showModal();
  }

  applyConfirmed(): void {
    if (!this.pending || this.busy) return;
    const { apply } = this.pending;
    this.confirmation.nativeElement.close();
    apply();
  }

  async continueOperation(): Promise<void> {
    const operation = this.changes?.operation;
    if (!operation || this.busy || this.conflictCount) return;
    this.busy = 'history';
    try {
      const result = await this.repositories.continueOperation(this.repo.path, operation);
      this.emitRepo(result.repo);
      this.toasts.success(result.message);
    } catch (error: unknown) {
      this.fail(error);
    } finally {
      // A later commit in the sequence can stop on a new conflict.
      await this.loadBranches();
      await this.reload(false);
      this.busy = '';
    }
  }

  @HostListener('document:click')
  onDocumentClick(): void {
    this.closeContextMenu();
  }

  closeContextMenu(): void {
    this.contextMenu = null;
  }

  async historyAction(action: HistoryAction): Promise<void> {
    const menu = this.contextMenu;
    if (!menu?.row || this.busy) return;
    this.closeContextMenu();

    let name: string | undefined;
    if (action === 'create-branch') {
      const suggested = `from/${menu.row.short}`;
      const entered = window.prompt('New branch name', suggested);
      if (entered === null) return;
      name = entered.trim();
      if (!name) return;
    } else if (action === 'rebase' && !window.confirm(`Rebase ${this.workingBranch || 'the current branch'} onto ${menu.row.short}?`)) {
      return;
    }

    this.busy = 'history';
    try {
      const result = await this.repositories.historyAction(this.repo.path, menu.row.hash, action, name);
      this.emitRepo(result.repo);
      this.toasts.success(result.message);
      this.sounds.play('success');
      await this.loadBranches();
      await this.reload(false);
    } catch (error: unknown) {
      this.fail(error);
      this.sounds.play('error');
      await this.loadBranches();
      await this.reload(false);
      if (this.conflictCount) this.setTab('changes');
    } finally {
      this.busy = '';
    }
  }

  async selectCommit(row: LaidCommit | null, fromUser = true): Promise<void> {
    if (row?.hash === this.selectedCommit?.hash) return;
    if (fromUser) {
      this.sounds.play('select');
      this.commitPinned = true;
    }
    this.selectedCommit = row;
    this.commitTree = [];
    this.commitRows = [];
    if (this.diffTarget?.mode === 'commit') this.clearDiff();
    if (!row) return;
    const path = this.repo.path;
    this.commitFilesLoading = true;
    try {
      const files = await this.repositories.getCommitFiles(path, row.hash);
      if (path !== this.repo.path || this.selectedCommit?.hash !== row.hash) return;
      this.commitFiles = files;
      this.commitTree = buildFileTree(files);
      this.commitRows = flattenFileTree(this.commitTree, this.collapsedCommit);
      if (this.tab === 'history' && !this.diffTarget) this.openFirstCommitFile();
    } catch (error: unknown) {
      this.fail(error);
    } finally {
      this.commitFilesLoading = false;
    }
  }

  openCommitFile(file: CommitFile): void {
    if (!this.selectedCommit) return;
    this.diffTarget = { file: file.path, mode: 'commit', hash: this.selectedCommit.hash, oldPath: null };
    void this.loadDiff();
  }

  async copyHash(hash: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(hash);
      this.copiedHash = hash;
      this.toasts.success('Copied to clipboard');
      this.sounds.play('select');
      this.clearCopiedTimer();
      this.copiedTimer = window.setTimeout(() => {
        this.copiedHash = '';
        this.copiedTimer = null;
      }, 1800);
    } catch {
      this.toasts.error('Could not copy that hash.');
      this.sounds.play('error');
    }
  }

  // ── Trees ────────────────────────────────────────────────────────

  isCollapsed(kind: TreeKind, path: string): boolean {
    return (kind === 'changes' ? this.collapsedChanges : this.collapsedCommit).has(path);
  }

  toggleFolder(kind: TreeKind, path: string): void {
    const collapsed = kind === 'changes' ? this.collapsedChanges : this.collapsedCommit;
    if (!collapsed.delete(path)) collapsed.add(path);
    if (kind === 'changes') this.changeRows = flattenFileTree(this.changeTree, collapsed);
    else this.commitRows = flattenFileTree(this.commitTree, collapsed);
  }

  statusOf(file: ChangedFile): FileStatus {
    return file.unstaged ?? file.staged ?? 'modified';
  }

  letter(status: string): string {
    return STATUS_LETTER[status] ?? 'M';
  }

  marker(kind: DiffLine['kind']): string {
    return kind === 'add' ? '+' : kind === 'del' ? '-' : kind === 'ctx' ? ' ' : '';
  }

  basename(path: string): string {
    return path.slice(path.lastIndexOf('/') + 1);
  }

  get canToggleText(): boolean {
    return !!this.preview && !!this.diffTarget && hasTextDiff(this.diffTarget.file);
  }

  get showPreview(): boolean {
    return !!this.preview && (this.diffView === 'preview' || !this.canToggleText);
  }

  imageLoaded(side: PreviewSide, event: Event): void {
    if (event.target instanceof HTMLImageElement) side.size = `${event.target.naturalWidth} × ${event.target.naturalHeight}`;
  }

  markMissing(side: PreviewSide): void {
    side.missing = true;
  }

  /** Arrow keys move through the tree (opening files as focus lands), ←/→ fold folders, Space stages. */
  treeKey(event: KeyboardEvent, kind: TreeKind, index: number): void {
    const rows: readonly FileTreeRow<ChangedFile | CommitFile>[] = kind === 'changes' ? this.changeRows : this.commitRows;
    const row = rows[index];
    const element = event.currentTarget;
    if (!row || !(element instanceof HTMLElement)) return;
    const focusRow = (target: number): void => {
      const next = element.parentElement?.children.item(target);
      if (!(next instanceof HTMLElement)) return;
      next.focus();
      if (!rows[target].node.dir) this.openRow(kind, target);
    };
    if (kind === 'changes' && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
      this.openMenu(event, { node: this.changeRows[index].node });
      return;
    }
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        focusRow(index + 1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        focusRow(index - 1);
        break;
      case 'ArrowRight':
        if (row.node.dir && this.isCollapsed(kind, row.node.path)) {
          event.preventDefault();
          this.toggleFolder(kind, row.node.path);
        }
        break;
      case 'ArrowLeft': {
        event.preventDefault();
        if (row.node.dir && !this.isCollapsed(kind, row.node.path)) {
          this.toggleFolder(kind, row.node.path);
          break;
        }
        for (let up = index - 1; up >= 0; up -= 1) {
          if (rows[up].depth < row.depth) {
            focusRow(up);
            break;
          }
        }
        break;
      }
      case 'Enter':
        event.preventDefault();
        if (row.node.dir) this.toggleFolder(kind, row.node.path);
        else this.openRow(kind, index);
        break;
      case ' ':
        if (kind === 'changes') {
          event.preventDefault();
          this.toggleStage(this.changeRows[index].node);
        }
        break;
    }
  }

  openRow(kind: TreeKind, index: number): void {
    if (kind === 'changes') {
      const entry = this.changeRows[index]?.node.entry;
      if (entry) this.openChange(entry);
    } else {
      const entry = this.commitRows[index]?.node.entry;
      if (entry) this.openCommitFile(entry);
    }
  }

  // ── Loading ──────────────────────────────────────────────────────

  private reset(): void {
    this.toolsPanel?.nativeElement.close();
    this.confirmation?.nativeElement.close();
    this.busy = '';
    this.branches = [];
    this.workingBranch = '';
    this.stashes = null;
    this.stashesLoading = false;
    this.stashMessage = '';
    this.changes = null;
    this.changeTree = [];
    this.changeRows = [];
    this.stageStates = new Map();
    this.stagedCount = 0;
    this.conflictCount = 0;
    this.collapsedChanges.clear();
    this.message = '';
    this.graph = null;
    this.selectedCommit = null;
    this.commitPinned = false;
    this.contextMenu = null;
    this.commitTree = [];
    this.commitRows = [];
    this.commitFiles = [];
    this.collapsedCommit.clear();
    this.clearDiff();
  }

  private async reload(keepSelection: boolean): Promise<void> {
    await Promise.all([this.loadChanges(), this.loadHistory(keepSelection)]);
  }

  private async loadBranches(): Promise<void> {
    const path = this.repo.path;
    try {
      const listed = await this.repositories.getBranches(path);
      if (path !== this.repo.path) return;
      this.branches = listed.branches;
      this.workingBranch = listed.current ?? '';
    } catch (error: unknown) {
      this.fail(error);
    }
  }

  private async loadChanges(): Promise<void> {
    const path = this.repo.path;
    this.changesLoading = !this.changes;
    try {
      const changes = await this.repositories.getChanges(path);
      if (path !== this.repo.path) return;
      if (this.contextMenu?.node) this.closeContextMenu();
      this.changes = changes;
      this.changeTree = buildFileTree(changes.files);
      this.changeRows = flattenFileTree(this.changeTree, this.collapsedChanges);
      this.stageStates = collectStageStates(this.changeTree);
      this.stagedCount = 0;
      this.conflictCount = 0;
      for (const file of changes.files) {
        if (file.conflict) this.conflictCount++;
        else if (file.staged) this.stagedCount++;
      }
      this.syncSummary(changes);
      await this.refreshWorkingDiff();
    } catch (error: unknown) {
      this.fail(error);
    } finally {
      this.changesLoading = false;
    }
  }

  private async loadHistory(keepSelection: boolean): Promise<void> {
    const path = this.repo.path;
    const keep = keepSelection && this.commitPinned ? this.selectedCommit?.hash : undefined;
    this.historyLoading = !this.graph;
    try {
      const commits = await this.repositories.getHistory(path, this.workingBranch || undefined);
      if (path !== this.repo.path) return;
      this.graph = layoutHistory(commits);
      const next = this.graph.rows.find((row) => row.hash === keep) ?? this.graph.rows[0] ?? null;
      if (next?.hash === this.selectedCommit?.hash) {
        // Same commit, but the row object was rebuilt; keep the files and diff already shown.
        this.selectedCommit = next;
      } else {
        await this.selectCommit(next, false);
      }
    } catch (error: unknown) {
      this.fail(error);
    } finally {
      this.historyLoading = false;
    }
  }

  private async stageFiles(files: ChangedFile[]): Promise<void> {
    if (!files.length) return;
    const paths = files.map((file) => file.path);
    await this.runStaging(() => this.repositories.stage(this.repo.path, paths), paths);
  }

  private async unstageFiles(files: ChangedFile[]): Promise<void> {
    if (!files.length) return;
    // A staged rename is two index entries; restoring only the new path would leave the old one staged as deleted.
    const paths = files.flatMap((file) => (file.staged === 'renamed' && file.old_path ? [file.path, file.old_path] : [file.path]));
    await this.runStaging(() => this.repositories.unstage(this.repo.path, paths), files.map((file) => file.path));
  }

  private async runStaging(action: () => Promise<{ repo: RepoSummary | null; message: string }>, paths: string[], notify = false): Promise<void> {
    const generation = ++this.stageGeneration;
    this.busy = 'stage';
    try {
      const result = await action();
      this.emitRepo(result.repo);
      if (notify) this.toasts.success(result.message);
      if (generation === this.stageGeneration) this.flashStage(paths);
    } catch (error: unknown) {
      this.fail(error);
    } finally {
      await this.loadChanges();
      this.busy = '';
    }
  }

  /** Drops the class for a frame so a repeat of the same cue restarts its animation. */
  private pulse(kind: 'tab' | 'branch' | 'commit'): void {
    const generation = ++this.motionGeneration;
    this.motionKind = '';
    if (this.motionTimer) window.clearTimeout(this.motionTimer);
    requestAnimationFrame(() => {
      if (generation !== this.motionGeneration) return;
      this.motionKind = kind;
      this.motionTimer = window.setTimeout(() => {
        if (generation === this.motionGeneration) this.motionKind = '';
      }, 420);
    });
  }

  private flashStage(paths: string[]): void {
    const generation = this.stageGeneration;
    this.flashPaths = new Set();
    if (this.stageTimer) window.clearTimeout(this.stageTimer);
    requestAnimationFrame(() => {
      if (generation !== this.stageGeneration) return;
      this.flashPaths = new Set(paths);
      this.stageTimer = window.setTimeout(() => {
        if (generation === this.stageGeneration) this.flashPaths = new Set();
      }, 280);
    });
  }

  private clearMotionTimers(): void {
    this.motionGeneration += 1;
    this.stageGeneration += 1;
    if (this.motionTimer) window.clearTimeout(this.motionTimer);
    if (this.stageTimer) window.clearTimeout(this.stageTimer);
  }

  /** Keeps a working-tree diff pointed at the right side after staging, or drops it when the file is clean. */
  private async refreshWorkingDiff(): Promise<void> {
    const target = this.diffTarget;
    if (!target || target.mode === 'commit') return;
    const file = this.changedFile(target.file);
    if (!file) {
      this.clearDiff();
      return;
    }
    this.diffTarget = { file: file.path, mode: pickMode(file, target.mode), oldPath: file.old_path };
    await this.loadDiff();
  }

  private async loadDiff(): Promise<void> {
    const target = this.diffTarget;
    if (!target) return;
    const request = ++this.diffRequest;
    this.preview = this.buildPreview(target);
    this.pdfSide = this.preview ? this.preview.sides.length - 1 : 0;
    if (!hasTextDiff(target.file)) {
      // Pictures and PDFs have no line diff; the preview is the whole view.
      this.diff = null;
      this.diffLines = [];
      this.diffLoading = false;
      return;
    }
    this.diffLoading = true;
    try {
      const diff = await this.repositories.getDiff(this.repo.path, target.file, target.mode, {
        hash: target.hash,
        oldPath: target.oldPath,
      });
      if (request !== this.diffRequest) return;
      this.diff = diff;
      this.diffLines = diff.lines.filter((line) => line.kind !== 'meta' || !HIDDEN_META.test(line.text));
    } catch (error: unknown) {
      if (request !== this.diffRequest) return;
      this.diff = null;
      this.diffLines = [];
      this.fail(error);
    } finally {
      if (request === this.diffRequest) this.diffLoading = false;
    }
  }

  private buildPreview(target: DiffTarget): Preview | null {
    const kind = previewKind(target.file);
    const revisions = kind ? this.previewRevisions(target) : null;
    if (!kind || !revisions) return null;
    const nonce = ++this.previewNonce;
    const side = (label: PreviewSide['label'], rev: string | null, file: string): PreviewSide[] => {
      if (!rev) return [];
      const url = this.repositories.blobUrl(this.repo.path, file, rev, nonce);
      // The URL points at our own helper with encoded query values, so it is safe to frame.
      const frame = kind === 'pdf' ? this.sanitizer.bypassSecurityTrustResourceUrl(url) : null;
      return [{ label, url, frame, size: '', missing: false }];
    };
    const sides = [
      ...side(revisions.before === 'ours' ? 'Ours' : 'Before', revisions.before, revisions.beforeFile),
      ...side(revisions.after === 'theirs' ? 'Theirs' : 'After', revisions.after, target.file),
    ];
    return sides.length ? { kind, sides } : null;
  }

  /** Which two versions a diff compares: commit vs its first parent, index vs HEAD, or disk vs index. */
  private previewRevisions(target: DiffTarget): { before: string | null; beforeFile: string; after: string | null } | null {
    if (target.mode === 'commit') {
      const commit = this.selectedCommit;
      const file = this.commitFiles.find((entry) => entry.path === target.file);
      if (!commit || !file) return null;
      return {
        before: file.status === 'added' || !commit.parents.length ? null : `${commit.hash}^`,
        beforeFile: target.file,
        after: file.status === 'deleted' ? null : commit.hash,
      };
    }
    const file = this.changedFile(target.file);
    if (!file) return null;
    if (file.conflict) {
      return {
        before: this.sideDeleted(file, 'ours') ? null : 'ours',
        beforeFile: file.path,
        after: this.sideDeleted(file, 'theirs') ? null : 'theirs',
      };
    }
    if (target.mode === 'staged') {
      return {
        before: file.staged === 'added' || !this.changes?.has_commits ? null : 'HEAD',
        beforeFile: file.old_path ?? file.path,
        after: file.staged === 'deleted' ? null : 'index',
      };
    }
    return {
      before: file.unstaged === 'untracked' ? null : 'index',
      beforeFile: file.path,
      after: file.unstaged === 'deleted' ? null : 'worktree',
    };
  }

  private openFirstCommitFile(): void {
    const first = this.commitRows.find((row) => !row.node.dir)?.node.entry;
    if (first) this.openCommitFile(first);
  }

  private clearDiff(): void {
    this.diffRequest += 1;
    this.diffTarget = null;
    this.diff = null;
    this.diffLines = [];
    this.diffLoading = false;
    this.preview = null;
  }

  private storeDraft(path: string): void {
    if (this.message.trim()) drafts.set(path, this.message);
    else drafts.delete(path);
  }

  private syncSummary(changes: ChangeSet): void {
    const count = changes.files.length;
    if (this.repo.changed_files === count && this.repo.clean === (count === 0)) return;
    this.emitRepo({ ...this.repo, changed_files: count, clean: count === 0 });
  }

  private emitRepo(repo: RepoSummary | null): void {
    if (!repo) return;
    this.emitted = repo;
    this.repoChanged.emit(repo);
  }

  private clearCopiedTimer(): void {
    if (this.copiedTimer !== null) {
      window.clearTimeout(this.copiedTimer);
      this.copiedTimer = null;
    }
  }

  private failTool(error: unknown): void {
    if (this.toolsPanel.nativeElement.open) this.toolsError = errorMessage(error);
    else this.fail(error);
  }

  private fail(error: unknown): void {
    this.toasts.error(errorMessage(error));
  }
}

function fileStageState(file: ChangedFile): StageState {
  if (file.conflict) return 'conflict';
  if (!file.staged) return 'none';
  return file.unstaged ? 'some' : 'all';
}

function pickMode(file: ChangedFile, preferred?: DiffMode): DiffMode {
  if (preferred === 'staged' && file.staged) return 'staged';
  if (preferred === 'unstaged' && file.unstaged) return 'unstaged';
  return file.unstaged ? 'unstaged' : 'staged';
}

/** Checkbox state for every file and folder, computed once per load instead of per render. */
function collectStageStates(nodes: readonly FileTreeNode<ChangedFile>[], states = new Map<string, StageState>()): Map<string, StageState> {
  for (const node of nodes) {
    if (node.entry) {
      states.set(node.path, fileStageState(node.entry));
      continue;
    }
    collectStageStates(node.children, states);
    let state: StageState = 'conflict';
    for (const child of node.children) {
      const next = states.get(child.path)!;
      if (next === 'conflict') continue;
      if (state === 'conflict') state = next;
      else if (state !== next) { state = 'some'; break; }
    }
    states.set(node.path, state);
  }
  return states;
}
