use super::*;
use axum::{
    http::HeaderMap,
    routing::{get, post},
    Router,
};
use serde_json::{json, Value};
use std::{path::Path, sync::Arc};

#[test]
fn clone_targets_are_unambiguous_and_credential_free() {
    let target = |url: &str, provider| {
        clone_url(&CloneRequest {
            url: url.into(),
            provider,
            destination: String::new(),
            protocol: Protocol::Ssh,
        })
    };
    assert_eq!(target("team/app", Provider::Github).unwrap(), None);
    for url in [
        "team/app",
        "ssh://git@bitbucket.org/team/app.git",
        "git@bitbucket.org:team/app.git",
    ] {
        assert_eq!(
            target(url, Provider::Bitbucket).unwrap().unwrap(),
            "git@bitbucket.org:team/app.git"
        );
    }
    assert_eq!(
        target("https://user@bitbucket.org/team/app.git", Provider::Github)
            .unwrap()
            .unwrap(),
        "https://bitbucket.org/team/app.git"
    );
    for bad in [
        "../app",
        "team/a/b",
        "team/app?x",
        "https://user:secret@bitbucket.org/team/app",
        "https://bitbucket.org.example/team/app",
    ] {
        assert!(target(bad, Provider::Bitbucket).is_err());
    }
}

async fn git(path: &Path, args: &[&str]) -> String {
    let out = run_git(path, args).await.unwrap();
    assert!(out.success, "{}", out.stderr);
    out.stdout.trim().into()
}

#[tokio::test]
async fn cloud_session_pagination_and_initial_push() {
    let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let api = format!("http://{}/2.0/", socket.local_addr().unwrap());
    let next = format!("{api}repositories/team?page=2");
    let server = Router::new()
        .route("/2.0/user/workspaces", get(|headers: HeaderMap| async move {
            if headers["authorization"] == "Basic YUBiOnI=" { return Err(StatusCode::FORBIDDEN); }
            if headers["authorization"] != "Basic YUBiOnQ=" { return Err(StatusCode::UNAUTHORIZED); }
            Ok(Json(json!({"values":[{"workspace":{"slug":"team"}}]})))
        }))
        .route("/2.0/repositories/team", get(move |uri: axum::http::Uri| async move {
            if uri.query() == Some("page=2") {
                Json(json!({"values":[{"full_name":"team/second", "is_private":false}]}))
            } else {
                Json(json!({"next":next,"values":[{"full_name":"team/first", "is_private":true}]}))
            }
        }))
        .route("/2.0/repositories/other", get(|| async {
            Json(json!({"next":"https://example.invalid/", "values":[]}))
        }))
        .route("/2.0/repositories/team/new", post(|Json(body): Json<Value>| async move {
            assert_eq!(body, json!({"scm":"git","is_private":true,"project":{"key":"APP"},"description":"New"}));
            StatusCode::CREATED
        }));
    let task = tokio::spawn(async move { axum::serve(socket, server).await.unwrap() });
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let state = AppState {
        roots: Arc::new(Mutex::new(vec![root.clone()])),
        bitbucket: Client {
            api,
            http: reqwest::Client::builder().no_proxy().build().unwrap(),
        },
    };
    let connect = |token: &str| {
        login(
            State(state.clone()),
            Json(Credentials {
                email: "a@b".into(),
                token: token.into(),
            }),
        )
    };
    let rejected = connect("bad").await.err().unwrap();
    assert!(rejected.message.contains("401"));
    let denied = connect("r").await.err().unwrap();
    assert!(denied.message.contains("read:workspace:bitbucket"));
    assert!(!status(State(state.clone())).await.unwrap().authenticated);
    let account = connect("t").await.unwrap();
    assert_eq!(account.workspaces, ["team"]);
    let client = &state.bitbucket;
    assert!(client
        .repositories("other")
        .await
        .unwrap_err()
        .message
        .contains("pagination"));
    let repos = client.repositories("team").await.unwrap();
    assert!(repos[0].is_private);
    assert_eq!(repos[1].url, "https://bitbucket.org/team/second");
    assert_eq!(
        repos[1].ssh_url.as_deref(),
        Some("git@bitbucket.org:team/second.git")
    );

    // Redirect only this test repository's remote to a local bare repository.
    git(&root, &["init", "--bare", "remote.git"]).await;
    git(&root, &["init", "-b", "trunk", "source"]).await;
    let source = root.join("source");
    git(
        &source,
        &[
            "config",
            &format!("url.{}.insteadOf", root.join("remote.git").display()),
            "git@bitbucket.org:team/new.git",
        ],
    )
    .await;
    let request = |visibility| RemoteCreateRequest {
        name: "team/new".into(),
        provider: Provider::Bitbucket,
        protocol: Protocol::Ssh,
        project: Some("APP".into()),
        visibility,
        description: Some("New".into()),
        source: Some(source.display().to_string()),
        push: Some(true),
    };
    assert!(client
        .create(request(Visibility::Internal), &state.roots)
        .await
        .unwrap_err()
        .message
        .contains("private or public"));
    assert!(client
        .create(request(Visibility::Private), &state.roots)
        .await
        .unwrap_err()
        .message
        .contains("commit"));
    git(
        &source,
        &[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "--allow-empty",
            "-m",
            "initial",
        ],
    )
    .await;
    client
        .create(request(Visibility::Private), &state.roots)
        .await
        .unwrap();
    assert_eq!(
        git(&source, &["rev-parse", "--abbrev-ref", "@{u}"]).await,
        "origin/trunk"
    );
    assert_eq!(
        git(&root.join("remote.git"), &["rev-parse", "trunk"]).await,
        git(&source, &["rev-parse", "HEAD"]).await
    );
    assert!(client
        .create(request(Visibility::Private), &state.roots)
        .await
        .unwrap_err()
        .message
        .contains("existing origin"));
    assert!(!logout(Json(json!({}))).await.unwrap().authenticated);
    assert!(client.repositories("team").await.is_err());
    task.abort();
}
