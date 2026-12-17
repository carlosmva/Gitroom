# Gitroom: Product Hunt launch kit

Draft. Nothing here has been submitted.

## Listing

**Name:** Gitroom (see the name question under "Before launch")

**Tagline** (60 characters max)

> A mouse-first Git terminal for your desktop

Alternatives:

- Local-first Git for GitHub and Bitbucket, in a CRT shell
- See every local Git repo at a glance, on a retro CRT

**Description** (under 260 characters)

> Gitroom brings your local repos into one retro terminal you control with a mouse. Review image and PDF diffs, resolve conflicts, and track open pull requests on GitHub and Bitbucket Cloud. Git runs locally on macOS and Windows.

**Link:** https://github.com/carlosmva/Gitroom
**Download:** https://github.com/carlosmva/Gitroom/releases/latest
**Suggested topics:** Developer Tools, GitHub, Mac (confirm against Product Hunt's own list)
**Pricing:** Free (confirm)

## Maker comment

> Hi Product Hunt, I'm Carlos, and I made Gitroom.
>
> When you switch projects, two questions come up: “What did I leave unfinished?” and “Which commits haven’t I pushed?” A clean working tree only answers the first one.
>
> Gitroom scans your project folders and lists every repo with its branch and what's waiting to be sent or brought in. Open one to stage files or whole folders, read diffs, commit, and look through history as a lane graph. Images and PDFs get a before-and-after preview.
>
> It looks like an old CRT terminal, but every command is a button you click. There are five phosphor colors.
>
> Git runs on your machine through a small Rust helper that listens on localhost by default. GitHub sign-in uses the GitHub CLI, and Bitbucket Cloud uses a scoped API token. Pulls are fast-forward only, so a pull never creates a surprise merge.
>
> I used Astra 6.3 as a coding assistant for the final polish, including the changed-file menu, conflict resolution and PR tracker. Gitroom itself doesn't require AI. If you want to ask an assistant which repos need attention, there’s an optional MCP server in the repo.
>
> I'd love to know: how many repos do you have on your machine, and what do you use to keep track of them?

## Likely questions

**Do I need anything installed?** Git. For GitHub features, also the GitHub CLI (`gh`).

**Which systems?** macOS 13 or later (universal, notarized) and 64-bit Windows.

**GitLab or self-hosted Bitbucket?** Not supported. Gitroom's remote features cover GitHub and Bitbucket Cloud.

**Is it open source?** The source is public, but the repo has no license yet. Don't say "open source" until one is added.

## Gallery, in order

Images are 1270 x 760, cut from the demo video.

1. `gallery-1-title.png`
2. `gallery-2-repos.png`
3. `gallery-3-staging.png`
4. `gallery-4-image-diff.png`
5. `gallery-5-history.png`
6. `gallery-6-colors.png`

Thumbnail: `thumbnail-240.png`. Video: upload `docs/video/gitroom-demo.mp4` to YouTube if the form asks for a video link.

## Before launch

- [ ] Decide on the name. The company behind Postiz used "Gitroom" for an earlier developer product, and still holds the `gitroomhq` GitHub organization.
- [ ] Replace the README screenshots that show private repo names.
- [ ] Choose a license, or decide to stay source-available.
- [ ] Add a GitHub repo description and topics.
- [ ] Publish v1.2.0 release notes covering file actions, conflict resolution, the PR tracker and monitor controls.
- [ ] Install the Windows build on a clean PC and note any SmartScreen warning.
- [ ] Review the maker comment and refresh the gallery for the new workflows.
- [ ] Connect Product Hunt and pick a date.

## Launch day

- Post the maker comment as soon as the launch is live.
- Share the link and ask for feedback. Don't ask for upvotes.
- Reply to every comment, and log bugs as GitHub issues.
