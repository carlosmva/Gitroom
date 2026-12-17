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

> Gitroom shows every Git repo on your machine: what changed, what's ahead, what's behind. Stage, commit, pull and push with the mouse, see image and PDF diffs, and browse history as a graph. Works with GitHub and Bitbucket Cloud. For macOS and Windows.

**Link:** https://github.com/carlosmva/Gitroom
**Download:** https://github.com/carlosmva/Gitroom/releases/latest
**Suggested topics:** Developer Tools, GitHub, Mac (confirm against Product Hunt's own list)
**Pricing:** Free (confirm)

## Maker comment

Replace the bracketed line with your own story before posting.

> Hi Product Hunt, I'm Carlos, and I made Gitroom.
>
> [One or two sentences: what was annoying you about juggling repos, and when you decided to build this.]
>
> Gitroom scans your project folders and lists every repo with its branch and what's waiting to be sent or brought in. Open one to stage files or whole folders, read diffs, commit, and look through history as a lane graph. Images and PDFs get a before-and-after preview.
>
> It looks like an old CRT terminal, but every command is a button you click. There are five phosphor colors.
>
> Git runs on your machine through a small Rust helper that listens on localhost by default. GitHub sign-in uses the GitHub CLI, and Bitbucket Cloud uses a scoped API token. Pulls are fast-forward only, so a pull never creates a surprise merge.
>
> There is also an MCP server in the repo, so an AI client can check, pull and push your repos. It needs Node and a manual setup step.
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
- [ ] Replace the v1.1.0 release notes, which currently say only "new theme".
- [ ] Install the Windows build on a clean PC and note any SmartScreen warning.
- [ ] Write the personal line in the maker comment.
- [ ] Connect Product Hunt and pick a date.

## Launch day

- Post the maker comment as soon as the launch is live.
- Share the link and ask for feedback. Don't ask for upvotes.
- Reply to every comment, and log bugs as GitHub issues.
