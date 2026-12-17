use super::{
    bitbucket::valid_slug, root_snapshot, run_command, run_git, validate_existing_path, ApiError,
    AppState, CommandOutput, PathQuery, Provider,
};
use axum::{extract::{Query, State}, Json};
use serde::{Deserialize, Serialize};
use tokio::time::{timeout, Duration};

const LIMIT: usize = 50;

#[derive(Serialize)]
pub(super) struct PullRequests {
    provider: &'static str,
    repository: String,
    url: String,
    items: Vec<PullRequest>,
    truncated: bool,
}

#[derive(Serialize)]
struct PullRequest {
    number: u64,
    title: String,
    url: String,
    author: String,
    source: String,
    target: String,
    draft: bool,
    updated: String,
}

// Only carry the validated repository name forward. Never reuse the remote's
// authority (which may contain credentials) in a command, link or error.
fn parse_origin(input: &str) -> Option<(Provider, &str)> {
    if input.contains(['?', '#', '\\']) || input.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return None;
    }
    let (host, path) = if let Some(rest) = input.strip_prefix("https://") {
        let (authority, path) = rest.split_once('/')?;
        let host = authority.split_once('@').map_or(authority, |(_, host)| host);
        (host.strip_suffix(":443").unwrap_or(host), path)
    } else if let Some(rest) = input.strip_prefix("ssh://") {
        let (authority, path) = rest.split_once('/')?;
        let host = authority.strip_prefix("git@").unwrap_or(authority);
        (host.strip_suffix(":22").unwrap_or(host), path)
    } else {
        input.strip_prefix("git@").unwrap_or(input).split_once(':')?
    };
    let provider = if host.eq_ignore_ascii_case("github.com") {
        Provider::Github
    } else if host.eq_ignore_ascii_case("bitbucket.org") {
        Provider::Bitbucket
    } else {
        return None;
    };
    let path = path.strip_suffix('/').unwrap_or(path);
    let repository = path.strip_suffix(".git").unwrap_or(path);
    let (owner, name) = repository.split_once('/')?;
    (valid_slug(owner) && valid_slug(name)).then_some((provider, repository))
}

pub(super) async fn list(
    State(state): State<AppState>,
    Query(query): Query<PathQuery>,
) -> Result<Json<PullRequests>, ApiError> {
    let path = validate_existing_path(&query.path, &root_snapshot(&state.roots))?;
    let output = run_git(&path, &["remote", "get-url", "origin"]).await?;
    if !output.success || output.stdout.trim().is_empty() {
        return Err(ApiError::bad_request(
            "Choose a Git repository with an origin remote to see pull requests.",
        ));
    }
    let (provider, repository) = parse_origin(output.stdout.trim_end_matches(['\r', '\n']))
        .ok_or_else(|| ApiError::bad_request(
            "Pull requests require a GitHub.com or Bitbucket.org HTTPS or SSH origin.",
        ))?;
    match provider {
        Provider::Github => {
            // Pin the host even when GH_HOST points to an Enterprise instance.
            let repo = format!("github.com/{repository}");
            let limit = (LIMIT + 1).to_string();
            let args = [
                "pr", "list", "--repo", &repo, "--state", "open", "--limit", &limit,
                "--json", "number,title,author,headRefName,baseRefName,isDraft,updatedAt",
            ];
            let result = timeout(Duration::from_secs(25), run_command("gh", &args, None))
                .await
                .map_err(|_| ApiError::upstream("GitHub timed out while listing pull requests."))??;
            github_page(repository, &result).map(Json)
        }
        Provider::Bitbucket => {
            let (rows, more) = state.bitbucket.pull_requests(repository, LIMIT).await?;
            Ok(Json(bitbucket_page(repository, rows, more)))
        }
    }
}

#[derive(Deserialize)]
struct Author {
    #[serde(alias = "display_name")]
    login: Option<String>,
    nickname: Option<String>,
}

fn author_name(author: Option<Author>) -> String {
    author
        .and_then(|a| a.login.filter(|name| !name.is_empty()).or(a.nickname))
        .unwrap_or_else(|| "Unknown author".into())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GithubPullRequest {
    number: u64,
    title: String,
    author: Option<Author>,
    head_ref_name: String,
    base_ref_name: String,
    is_draft: bool,
    updated_at: String,
}

fn github_page(repository: &str, output: &CommandOutput) -> Result<PullRequests, ApiError> {
    if !output.success {
        // gh diagnostics may include sensitive configuration and request data.
        let message = if output.stderr.contains("gh auth login") || output.stderr.contains("HTTP 401") {
            "Sign in to GitHub in Settings to see pull requests."
        } else {
            "Could not list GitHub pull requests. Check your connection, GitHub sign-in and read access to this repository's pull requests."
        };
        return Err(ApiError::upstream(message));
    }
    let rows: Vec<GithubPullRequest> = serde_json::from_str(&output.stdout)
        .map_err(|_| ApiError::upstream("Unexpected pull request response from GitHub CLI."))?;
    let truncated = rows.len() > LIMIT;
    let items = rows.into_iter().take(LIMIT).map(|pr| PullRequest {
        number: pr.number,
        title: pr.title,
        url: format!("https://github.com/{repository}/pull/{}", pr.number),
        author: author_name(pr.author),
        source: pr.head_ref_name,
        target: pr.base_ref_name,
        draft: pr.is_draft,
        updated: pr.updated_at,
    }).collect();
    Ok(PullRequests {
        provider: "github",
        repository: repository.into(),
        url: format!("https://github.com/{repository}/pulls"),
        items,
        truncated,
    })
}

#[derive(Deserialize)]
pub(super) struct BitbucketPullRequest {
    id: u64,
    title: String,
    author: Option<Author>,
    source: Option<Endpoint>,
    destination: Option<Endpoint>,
    #[serde(default)]
    draft: bool,
    updated_on: String,
}

#[derive(Deserialize)]
struct Endpoint {
    branch: Option<Branch>,
}

#[derive(Deserialize)]
struct Branch {
    name: String,
}

fn branch_name(endpoint: Option<Endpoint>) -> String {
    endpoint.and_then(|e| e.branch).map(|b| b.name).unwrap_or_default()
}

fn bitbucket_page(repository: &str, rows: Vec<BitbucketPullRequest>, more: bool) -> PullRequests {
    let url = format!("https://bitbucket.org/{repository}/pull-requests");
    let truncated = more || rows.len() > LIMIT;
    let items = rows.into_iter().take(LIMIT).map(|pr| PullRequest {
        number: pr.id,
        title: pr.title,
        url: format!("{url}/{}", pr.id),
        author: author_name(pr.author),
        source: branch_name(pr.source),
        target: branch_name(pr.destination),
        draft: pr.draft,
        updated: pr.updated_on,
    }).collect();
    PullRequests { provider: "bitbucket", repository: repository.into(), url, items, truncated }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn origin_extracts_only_the_provider_and_repository() {
        for remote in [
            "git@github.com:Org/app.git",
            "https://user:private@GitHub.com:443/Org/app/",
            "ssh://git@github.com:22/Org/app.git",
        ] {
            assert_eq!(parse_origin(remote), Some((Provider::Github, "Org/app")));
        }
        for remote in [
            "git@bitbucket.org:my-team/a_b.v2.git",
            "https://user@bitbucket.org/my-team/a_b.v2.git/",
            "ssh://git@bitbucket.org/my-team/a_b.v2",
        ] {
            assert_eq!(parse_origin(remote), Some((Provider::Bitbucket, "my-team/a_b.v2")));
        }
    }

    #[test]
    fn origin_rejects_ambiguous_authorities_and_non_repository_paths() {
        for remote in [
            "https://github.com@evil.test/team/app",
            "https://evil.test#@github.com/team/app",
            "https://evil.test\\@github.com/team/app",
            "git@bitbucket.org.example:team/app",
            "http://github.com/team/app",
            "https://github.com/team/../app",
            "https://github.com/team/%2e%2e",
            "git@github.com:team/app.git\nother",
            "ssh://git@bitbucket.org/team/app?secret",
            "https://github.com/../app",
            "https://github.com/team/app/pulls",
        ] {
            assert!(parse_origin(remote).is_none(), "{remote}");
        }
    }

    #[test]
    fn github_caps_results_and_uses_the_base_repository_for_links() {
        let row = json!({
            "number": 12, "title": "Update", "author": null, "headRefName": "fix/bug",
            "baseRefName": "trunk", "isDraft": true, "updatedAt": "2026-01-01T00:00:00Z",
            "url": "https://evil.test/"
        });
        for count in [LIMIT, LIMIT + 1] {
            let output = CommandOutput {
                success: true,
                stdout: serde_json::to_string(&vec![&row; count]).unwrap(),
                stderr: String::new(),
            };
            let page = github_page("org/app", &output).unwrap();
            assert_eq!(page.truncated, count > LIMIT);
            assert_eq!(page.items.len(), LIMIT);
            let item = &page.items[0];
            assert_eq!(item.url, "https://github.com/org/app/pull/12");
            assert_eq!(item.author, "Unknown author");
            assert_eq!(item.source, "fix/bug");
            assert_eq!(item.target, "trunk");
            assert!(item.draft);
        }
    }

    #[test]
    fn github_login_failure_does_not_echo_diagnostics() {
        let output = CommandOutput {
            success: false,
            stdout: String::new(),
            stderr: "HTTP 401: secret".into(),
        };
        let error = github_page("org/app", &output).err().unwrap();
        assert!(error.message.contains("Sign in"));
        assert!(!error.message.contains("secret"));
    }

    #[test]
    fn bitbucket_maps_branch_names_and_keeps_the_next_page_signal() {
        let rows = serde_json::from_value(json!([{
            "id": 8, "title": "Update", "author": { "display_name": "Sam" },
            "source": { "branch": { "name": "fix/bug" } },
            "destination": { "branch": { "name": "main" } },
            "draft": true, "updated_on": "2026-01-01T00:00:00+00:00"
        }])).unwrap();
        let page = bitbucket_page("team/app", rows, true);
        assert!(page.truncated);
        let item = &page.items[0];
        assert_eq!(item.url, "https://bitbucket.org/team/app/pull-requests/8");
        assert_eq!(item.author, "Sam");
        assert_eq!(item.source, "fix/bug");
        assert_eq!(item.target, "main");
        assert!(item.draft);
    }
}
