use super::{
    command_error, current_branch, has_head, root_snapshot, run_git, validate_existing_path,
    ApiError, AppState, CloneRequest, CommandResponse, Provider, RemoteCreateRequest, RemoteRepo,
    Visibility,
};
use axum::{extract::State, Json};
use reqwest::{redirect, RequestBuilder, Response, StatusCode};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::{path::PathBuf, sync::Mutex, time::Duration};

#[derive(Clone)]
pub(super) struct Client {
    http: reqwest::Client,
    api: String,
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Credentials {
    email: String,
    token: String,
}

#[cfg(all(target_os = "macos", not(test)))]
mod store {
    use super::{ApiError, Credentials};
    use security_framework::passwords::{
        delete_generic_password, get_generic_password, set_generic_password,
    };

    const SERVICE: &str = "com.northeasternsoftware.gitroom.bitbucket";
    const ACCOUNT: &str = "Bitbucket Cloud";
    const NOT_FOUND: i32 = -25300; // errSecItemNotFound

    // Keychain can block on a user prompt. Never put credentials in command arguments.
    pub async fn read() -> Result<Option<Credentials>, ApiError> {
        tokio::task::spawn_blocking(|| match get_generic_password(SERVICE, ACCOUNT) {
            Ok(bytes) => serde_json::from_slice(&bytes).map(Some).map_err(|_| {
                ApiError::internal("Cannot read the saved Bitbucket account. Connect again.")
            }),
            Err(e) if e.code() == NOT_FOUND => Ok(None),
            Err(e) => Err(ApiError::internal(format!(
                "Cannot read Bitbucket from Keychain: {e}"
            ))),
        })
        .await
        .map_err(|_| ApiError::internal("Keychain read interrupted"))?
    }

    pub async fn write(credentials: Option<Credentials>) -> Result<(), ApiError> {
        tokio::task::spawn_blocking(move || {
            let result = match credentials {
                Some(value) => {
                    set_generic_password(SERVICE, ACCOUNT, &serde_json::to_vec(&value).unwrap())
                }
                None => match delete_generic_password(SERVICE, ACCOUNT) {
                    Err(e) if e.code() == NOT_FOUND => Ok(()),
                    result => result,
                },
            };
            result.map_err(|e| {
                ApiError::internal(format!("Cannot update Bitbucket in Keychain: {e}"))
            })
        })
        .await
        .map_err(|_| ApiError::internal("Keychain update interrupted"))?
    }
}

#[cfg(any(not(target_os = "macos"), test))]
mod store {
    use super::{ApiError, Credentials, Mutex};
    static SESSION: Mutex<Option<Credentials>> = Mutex::new(None);

    pub async fn read() -> Result<Option<Credentials>, ApiError> {
        Ok(SESSION.lock().unwrap().clone())
    }

    pub async fn write(credentials: Option<Credentials>) -> Result<(), ApiError> {
        *SESSION.lock().unwrap() = credentials;
        Ok(())
    }
}

#[derive(Serialize, Default)]
pub(super) struct Account {
    authenticated: bool,
    account: Option<String>,
    workspaces: Vec<String>,
    message: String,
}

#[derive(Deserialize)]
struct Page<T> {
    values: Vec<T>,
    next: Option<String>,
}

#[derive(Deserialize)]
struct Access {
    workspace: Workspace,
}

#[derive(Deserialize)]
struct Workspace {
    slug: String,
}

#[derive(Deserialize)]
struct Repository {
    full_name: String,
    description: Option<String>,
    is_private: bool,
    updated_on: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Protocol {
    #[default]
    Ssh,
    Https,
}

impl Protocol {
    fn url(&self, name: &str) -> String {
        match self {
            Self::Ssh => format!("git@bitbucket.org:{name}.git"),
            Self::Https => format!("https://bitbucket.org/{name}.git"),
        }
    }
}

pub(super) fn valid_slug(s: &str) -> bool {
    s.bytes().any(|b| b.is_ascii_alphanumeric())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
}

fn check_name(name: &str) -> Result<(), ApiError> {
    if !name
        .split_once('/')
        .is_some_and(|(owner, repo)| valid_slug(owner) && valid_slug(repo))
    {
        return Err(ApiError::bad_request(
            "Use a Bitbucket workspace/repository slug, for example acme/my-app.",
        ));
    }
    Ok(())
}

pub(super) fn clone_url(request: &CloneRequest) -> Result<Option<String>, ApiError> {
    let input = request.url.trim().trim_end_matches('/');
    let ssh = input
        .strip_prefix("git@bitbucket.org:")
        .or_else(|| input.strip_prefix("ssh://git@bitbucket.org/"));
    let https = input
        .strip_prefix("https://")
        .and_then(|s| s.split_once('/'))
        .filter(|(host, _)| host.rsplit('@').next() == Some("bitbucket.org"));
    let (name, protocol) = if let Some(name) = ssh {
        (name, &Protocol::Ssh)
    } else if let Some((host, name)) = https {
        if host.contains(':') {
            return Err(ApiError::bad_request(
                "Remove credentials from the Bitbucket URL. Use a Git credential helper.",
            ));
        }
        (name, &Protocol::Https)
    } else if request.provider == Provider::Bitbucket {
        check_name(input)?;
        return Ok(Some(request.protocol.url(input)));
    } else {
        return Ok(None);
    };
    let name = name.strip_suffix(".git").unwrap_or(name);
    check_name(name)?;
    Ok(Some(protocol.url(name)))
}

pub(super) async fn status(State(state): State<AppState>) -> Result<Json<Account>, ApiError> {
    let Some(credentials) = store::read().await? else {
        return Ok(Json(Account::default()));
    };
    state.bitbucket.account(&credentials).await.map(Json)
}

pub(super) async fn login(
    State(state): State<AppState>,
    Json(mut credentials): Json<Credentials>,
) -> Result<Json<Account>, ApiError> {
    credentials.email = credentials.email.trim().to_owned();
    credentials.token = credentials.token.trim().to_owned();
    if !credentials.email.contains('@')
        || credentials.email.contains(':')
        || credentials.token.is_empty()
    {
        return Err(ApiError::bad_request(
            "Enter your Atlassian email and Bitbucket API token.",
        ));
    }
    let account = state.bitbucket.account(&credentials).await?;
    store::write(Some(credentials)).await?;
    Ok(Json(account))
}

pub(super) async fn logout(Json(_): Json<serde_json::Value>) -> Result<Json<Account>, ApiError> {
    store::write(None).await?;
    Ok(Json(Account::default()))
}

async fn credentials() -> Result<Credentials, ApiError> {
    store::read()
        .await?
        .ok_or_else(|| ApiError::bad_request("Connect Bitbucket Cloud in Settings first."))
}

async fn send(request: RequestBuilder, credentials: &Credentials) -> Result<Response, ApiError> {
    let response = request
        .basic_auth(&credentials.email, Some(&credentials.token))
        .send()
        .await
        .map_err(|_| {
            ApiError::upstream("Could not reach Bitbucket Cloud. Check your connection.")
        })?;
    if response.status().is_success() {
        return Ok(response);
    }
    let message = match response.status() {
        StatusCode::UNAUTHORIZED => {
            "Bitbucket returned 401. Use your Atlassian account email and a current API token scoped to Bitbucket."
        }
        StatusCode::FORBIDDEN if response.url().path().ends_with("/user/workspaces") => {
            "Bitbucket returned 403 when listing workspaces. Check that the token has read:workspace:bitbucket and your organization allows API tokens."
        }
        StatusCode::FORBIDDEN if response.url().path().ends_with("/pullrequests") => {
            "Bitbucket returned 403 when listing pull requests. Check repository access and grant read:pullrequest:bitbucket to your API token."
        }
        StatusCode::FORBIDDEN => {
            "Bitbucket returned 403. Check workspace permissions and grant read:repository:bitbucket for browsing or admin:repository:bitbucket for creation."
        }
        StatusCode::NOT_FOUND => "Bitbucket workspace, project or repository not found.",
        StatusCode::CONFLICT => "A repository with this name already exists in Bitbucket.",
        StatusCode::TOO_MANY_REQUESTS => "Bitbucket rate limit reached. Try again later.",
        status => {
            return Err(ApiError::upstream(format!(
                "Bitbucket Cloud returned {status} for {}.", response.url().path()
            )))
        }
    };
    Err(ApiError::upstream(message))
}

impl Client {
    pub(super) fn new() -> Result<Self, reqwest::Error> {
        Ok(Self {
            http: reqwest::Client::builder()
                .redirect(redirect::Policy::none())
                .timeout(Duration::from_secs(25))
                .build()?,
            api: "https://api.bitbucket.org/2.0/".into(),
        })
    }

    async fn page<T: DeserializeOwned>(
        &self,
        credentials: &Credentials,
        url: &str,
    ) -> Result<Page<T>, ApiError> {
        send(self.http.get(url), credentials)
            .await?
            .json()
            .await
            .map_err(|_| ApiError::upstream("Unexpected Bitbucket Cloud response."))
    }

    async fn list<T: DeserializeOwned>(
        &self,
        credentials: &Credentials,
        path: &str,
    ) -> Result<Vec<T>, ApiError> {
        let mut url = format!("{}{path}", self.api);
        let mut items = Vec::new();
        loop {
            let page = self.page::<T>(credentials, &url).await?;
            items.extend(page.values);
            let Some(next) = page.next else {
                return Ok(items);
            };
            // Pagination links are absolute. Never forward the token to another origin.
            if !next.starts_with(&self.api) || next == url {
                return Err(ApiError::upstream("Invalid Bitbucket pagination link."));
            }
            url = next;
        }
    }

    async fn account(&self, credentials: &Credentials) -> Result<Account, ApiError> {
        let access = self
            .list::<Access>(
                credentials,
                "user/workspaces?pagelen=100&fields=next,values.workspace.slug",
            )
            .await?;
        let mut workspaces: Vec<_> = access.into_iter().map(|a| a.workspace.slug).collect();
        workspaces.sort_unstable();
        Ok(Account {
            authenticated: true,
            account: Some(credentials.email.clone()),
            workspaces,
            message: if cfg!(target_os = "macos") {
                "Token saved in Keychain."
            } else {
                "Connected until the helper stops."
            }
            .into(),
        })
    }

    pub(super) async fn repositories(&self, workspace: &str) -> Result<Vec<RemoteRepo>, ApiError> {
        if !valid_slug(workspace) {
            return Err(ApiError::bad_request("Choose a Bitbucket workspace."));
        }
        let path = format!("repositories/{workspace}?pagelen=100&sort=-updated_on&fields=next,values.full_name,values.description,values.is_private,values.updated_on");
        let repos = self
            .list::<Repository>(&credentials().await?, &path)
            .await?;
        repos
            .into_iter()
            .map(|repo| {
                check_name(&repo.full_name)?;
                Ok(RemoteRepo {
                    url: format!("https://bitbucket.org/{}", repo.full_name),
                    ssh_url: Some(Protocol::Ssh.url(&repo.full_name)),
                    name_with_owner: repo.full_name,
                    description: repo.description,
                    is_private: repo.is_private,
                    updated_at: repo.updated_on,
                })
            })
            .collect()
    }

    pub(super) async fn pull_requests(
        &self,
        repository: &str,
        limit: usize,
    ) -> Result<(Vec<super::pull_requests::BitbucketPullRequest>, bool), ApiError> {
        check_name(repository)?;
        let url = format!(
            "{}repositories/{repository}/pullrequests?state=OPEN&sort=-updated_on&pagelen={limit}\
             &fields=next,values.id,values.title,values.author.display_name,values.author.nickname,\
             values.source.branch.name,values.destination.branch.name,values.draft,values.updated_on",
            self.api
        );
        let page = self.page(&credentials().await?, &url).await?;
        Ok((page.values, page.next.is_some()))
    }

    pub(super) async fn create(
        &self,
        request: RemoteCreateRequest,
        roots: &Mutex<Vec<PathBuf>>,
    ) -> Result<CommandResponse, ApiError> {
        check_name(&request.name)?;
        let private = match request.visibility {
            Visibility::Private => true,
            Visibility::Public => false,
            Visibility::Internal => {
                return Err(ApiError::bad_request(
                    "Bitbucket supports private or public repositories only.",
                ))
            }
        };
        let push = request.push.unwrap_or(true);
        let source = if let Some(value) = request.source.filter(|s| !s.trim().is_empty()) {
            let path = validate_existing_path(&value, &root_snapshot(roots))?;
            let root = run_git(&path, &["rev-parse", "--show-toplevel"]).await?;
            if !root.success || std::path::Path::new(root.stdout.trim_end()) != path {
                return Err(ApiError::bad_request(
                    "Choose the top folder of an existing Git repository.",
                ));
            }
            let remotes = run_git(&path, &["remote"]).await?;
            if !remotes.success || remotes.stdout.lines().any(|r| r == "origin") {
                return Err(ApiError::bad_request(
                    "Cannot add origin. Choose a repository without an existing origin.",
                ));
            }
            if push && (!has_head(&path).await? || current_branch(&path).await?.is_none()) {
                return Err(ApiError::bad_request(
                    "Check out a branch with a commit before sending it.",
                ));
            }
            Some(path)
        } else {
            None
        };
        let mut body = serde_json::json!({"scm": "git", "is_private": private, "description": request.description.unwrap_or_default()});
        if let Some(key) = request.project.filter(|s| !s.trim().is_empty()) {
            body["project"] = serde_json::json!({ "key": key.trim() });
        }
        let url = format!("{}repositories/{}", self.api, request.name);
        send(self.http.post(url).json(&body), &credentials().await?).await?;
        let message = format!("Created {} on Bitbucket.", request.name);
        if let Some(path) = source {
            let remote = request.protocol.url(&request.name);
            let run = |action: &str, result: Result<super::CommandOutput, ApiError>| match result {
                Ok(output) if output.success => Ok(()),
                Ok(output) => Err(ApiError::upstream(format!(
                    "{message} {}",
                    command_error(action, &output)
                ))),
                Err(e) => Err(ApiError::upstream(format!("{message} {}", e.message))),
            };
            run(
                "git remote add",
                run_git(&path, &["remote", "add", "origin", &remote]).await,
            )?;
            if push {
                run(
                    "git push",
                    run_git(&path, &["push", "-u", "origin", "HEAD"]).await,
                )?;
            }
        }
        Ok(CommandResponse {
            ok: true,
            message,
            repo: None,
        })
    }
}

#[cfg(test)]
mod tests;
