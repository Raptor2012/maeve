# Fork maintenance (Raptor2012/t3code)

This fork adds built-in local voice (dictation and spoken replies) to T3 Code. It is a short
series of commits on top of upstream's latest stable release, so it keeps getting upstream's
updates.

## Branches and remotes

- `upstream` is `https://github.com/pingdotgg/t3code.git`. `origin` is the fork.
- `voice` is the fork's default branch: upstream's latest stable tag plus the fork's commits.
- `main` mirrors upstream `main` and carries no fork commits.

Fork-only files are kept apart so they never conflict with upstream and are easy to leave out of
an upstream PR: `.github/workflows/fork-release.yml` and this page.

## Rebasing onto a new upstream release

Rebase only onto stable tags (`vX.Y.Z`), never nightlies or previews.

```sh
git fetch upstream --tags
git switch voice
git rebase --onto vX.Y.Z <previous stable tag> voice
```

Then:

1. Resolve conflicts, keeping upstream's behavior and re-applying the fork's change on top.
2. Run `vp run check:changed` and the voice tests and benchmark.
3. `git push --force-with-lease origin voice`.
4. Tag a release: `git tag vX.Y.Z-voice.1 && git push origin vX.Y.Z-voice.1`.

## Versions and releases

Fork versions are `<upstream version>-voice.<n>`, for example `0.1.7-voice.1`. Bump `<n>` for
fork-only releases and reset it to 1 after each rebase.

Pushing a `v*-voice.*` tag runs [fork-release.yml](../../.github/workflows/fork-release.yml).
It builds Windows x64, macOS arm64 and x64, and Linux x64 on GitHub-hosted runners, then
publishes a GitHub release with the updater manifests. Builds use upstream's public T3 Connect
configuration from `.env.example`. Their update feed is this repository
(`T3CODE_DESKTOP_UPDATE_REPOSITORY`), so installs update from the fork's releases, never
upstream's.

To try a change on Windows first, tag a test build, `vX.Y.Z-voice.<n>.<m>`, for example
`v0.1.7-voice.7.1`. It builds and publishes Windows only and sorts before `voice.<n+1>`. It
becomes the latest release, so macOS and Linux installs see no update until the next full release.

Upstream's own workflows are disabled in the fork's Actions settings. They only run in
`pingdotgg/t3code` and on Blacksmith runners.

## Signing

Windows and Linux builds are unsigned. macOS builds are not signed by Apple. Users open the app
the first time from System Settings, Privacy & Security, Open Anyway.

## Live voice

The orb's **Live** pill starts a hands-free conversation with LFM3-Audio-2B through llama-server's
`/v1/realtime` endpoint. Each turn is also transcribed by Parakeet and classified by the cleanup
model: chat is answered by LFM3-Audio, while anything about T3 Code or the project goes to the
pinned **Maeve** thread (a `maeve-brain-*` id, Claude Opus 5.5, full access). That thread runs T3
Code through its MCP tools, hands grunt work to GPT 6.2 Sol and Gemini 4 with `delegate_task`, and
its finished replies come back as short spoken updates. While Live is on, threads that finish or
start waiting for approval or an answer are announced. The mobile app's Maeve screen talks to the
same thread. "Set up voice" does not download LFM3-Audio yet.
The pill appears only when these files exist, at the default paths under `~/.t3/voice/models` or
as `liveModel`, `liveProjector` and `liveServer` in `~/.t3/voice/models.json`:

- `lfm3-audio-2b/LFM3-Audio-2B-Q8_0.gguf` and `lfm3-audio-2b/mmproj-LFM3-Audio-2B-Q8_0.gguf` from
  [LiquidAI/LFM3-Audio-2B-GGUF](https://huggingface.co/LiquidAI/LFM3-Audio-2B-GGUF).
- `llama-live/llama-server(.exe)` from a llama.cpp release with LFM3-Audio realtime support
  (tested with b12843). The cleanup model keeps its own, older llama-server.

LFM3-Audio holds about 2.4 GB of VRAM while Live is on and is unloaded when it is turned off.

## Android build

`.github/workflows/fork-android-apk.yml` builds a standalone Maeve APK (`dev.raptor2012.maeve`,
no OTA updates) for every `v*-voice.*` tag and attaches it to that tag's release once the desktop
workflow has created it. It is signed with React Native's template debug keystore, so each build
installs over the last but none can go to the Play Store. There is no iOS build: it needs an Apple
developer account and EAS or a Mac.
