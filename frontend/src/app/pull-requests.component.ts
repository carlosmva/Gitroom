import { DatePipe } from '@angular/common';
import { Component, Input, OnChanges, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { errorMessage } from './errors';
import { PullRequests, RepoSummary, RepositoryService } from './repository.service';

@Component({
  selector: 'grm-pull-requests',
  standalone: true,
  imports: [DatePipe, FormsModule],
  templateUrl: './pull-requests.component.html',
})
export class PullRequestsComponent implements OnChanges {
  private readonly repositories = inject(RepositoryService);
  @Input({ required: true }) repo!: RepoSummary;
  private request = 0;
  loading = false;
  error = '';
  result: PullRequests | null = null;
  query = '';

  ngOnChanges(): void {
    void this.refresh();
  }

  async refresh(): Promise<void> {
    const request = ++this.request;
    this.loading = true;
    this.error = '';
    this.result = null;
    try {
      const result = await this.repositories.getPullRequests(this.repo.path);
      if (request === this.request) this.result = result;
    } catch (error: unknown) {
      if (request === this.request) this.error = errorMessage(error);
    } finally {
      if (request === this.request) this.loading = false;
    }
  }

  get visible(): PullRequests['items'] {
    const items = this.result?.items ?? [];
    const query = this.query.trim().toLowerCase();
    return query ? items.filter(pr =>
      `#${pr.number} ${pr.title} ${pr.author} ${pr.source} ${pr.target}`.toLowerCase().includes(query),
    ) : items;
  }
}
