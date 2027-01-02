# Faceboard Gemini

A small optional voice client for Faceboard. It is a separate npm package.
It uses the same local display API as Muse. It does not modify Muse.
It opens Google Gemini Live only when you press the microphone.
It uses the Linux PulseAudio-compatible audio interface (PipeWire works).
The microphone and speaker must work. Install `pulseaudio-utils` if needed.

## Local relay

This adapter is a local server that embeds the faceboard-relay
protocol kernel (`relay.mjs`). Faceboard dials
`http://127.0.0.1:8787` and stays connected; the microphone button
is managed by this local relay, and browser operation intents use
the same envelope (intent, acceptance number, result, state flow)
as Dot over https to the ze relay. Override the port with
`FACEBOARD_RELAY_PORT`; set `FACEBOARD_RELAY_TOKEN` to require a
bearer token. Only one local relay (Muse or Gemini) should listen
at a time. Once faceboard-relay is published to npm, the embedded
copy becomes a dependency.

## Setup

Start Faceboard 1.0.14 or later. Install this package in a separate user-level npm directory.

```sh
npm install --prefix ~/.local/share/faceboard-voice --ignore-scripts faceboard-gemini@0.1.4
faceboard-setup voice --apply
```

Use this npm release after it is published.
Use the Faceboard Setup voice installer to add the user service.
Then open Faceboard settings. Select Gemini Live, paste your own API key
and save. Switch back to Muse in settings. No key is sent to the browser
after saving. The saved file is private to your Linux user.

The default model is `gemini-live-1`. Google has a free tier, subject to
its limits. Your Google project and billing settings apply.
The app writes token counts from Google's usage reports to the service log. It does not log speech, keys or message contents. The token counts are Google's report fields, not a flat per-minute price.
The default Bidi voice call ends after 45 seconds without speech or model
output, after 60 minutes in total (including reconnections), or on the
close button. It does not open a microphone or a Google connection while idle.
A single upstream WebSocket has a separate provider lifetime. Faceboard
enables Google's context-window compression and session resumption and
refreshes the socket after 55 minutes or when Google sends GoAway earlier.
Prefer a current resumable checkpoint at a completed turn. If the provider
does not supply one before a connection refresh, restore only the most recent
six completed turns by default (at most 6000 characters of text, with recognizable
credentials redacted). The bounded record stays in memory for the active
logical call and is discarded at its end. No audio, tool requests/results or
unfinished speech are replayed. Gemini Live 1 Bidi accepts user-role text
history, not historyConfig/model turns. Quoted context is sent as a user-role
clientContent message with turnComplete=false before the microphone starts,
so loading it does not trigger generation. Normal tools including Search are
declared at setup; no mid-session tool update is required. Unsolicited speech,
display and local tools are suppressed until new voice input, and new provider
speech evidence is required before any local tool is authorized.
If the deadline falls mid-utterance, the last completed conversation is
restored and the unfinished utterance is omitted. If no safe context exists,
or recovery fails, the call ends instead of restarting without context.
Unexpected transport loss may recover a completed record; setup, protocol,
authorization and quota errors are not retried automatically. Automatic
reconnects are capped at 12 per logical call. No resume handle, audio or
transcript is written to disk or service logs. Provider compression and
bounded text fallback cannot retain every fact from an hour of conversation.
The optional experimental Interactions transport is not covered by this
Bidi resumption logic.
The first version uses turn-based audio: while Gemini speaks, local
microphone audio is not forwarded to avoid speaker feedback.

The six Faceboard UI tools work with facts Gemini knows, that you give it,
or that it obtains with Google Search. This adapter has no access to your private Muse data,
calendar, account, or terminal. It cannot run shell commands.
Actual access to other personal services will need separate work.

## Remember recent conversation after closing a call (optional)

By default pressing × ends the call and discards its local conversation
record. To continue the previous conversation after × and a fresh microphone
press, explicitly opt in to recent cross-call memory on the default Bidi
adapter:

```sh
systemctl --user set-environment FACEBOARD_GEMINI_REMEMBER_CALLS=1
systemctl --user restart faceboard-gemini.service
```

Restart only while idle. The microphone is still off and no Google socket is
opened while waiting. Memory contains at most 20 completed recent text
turns (16000 characters total) in the adapter process RAM, each for at most
two hours. The same non-generating user-role context seed used for network
recovery is sent to the provider only when the next microphone call begins.
It is reference information, not a request or authorization: pending timer
clarifications, tool calls/results, approvals, provider handles, unfinished
speech and audio are never carried over. Common credential shapes and
credential/authorization-code topics are excluded; this is not a general
secret detector. Only enable this on a device where nearby users are allowed
to hear remembered conversation. By default nothing is stored on disk or in logs;
adapter/process restart or shutdown clears the memory.

Press the usual mic to continue. On a Faceboard core with the new settings
preference, **設定 → 会話を引き継ぐ（Gemini）** defaults to on. Turn it off
to start subsequent microphone calls without loading or adding retained
conversation; existing unexpired history is not erased, and turning it back
on may restore that history. This is checked when a new call starts, not
during a call. The existing opt-in to memory is still required; the toggle
does not enable memory on its own. The older **新規（記憶消去）** waiting-screen
button remains only for older Faceboard cores without the preference API.
During a call,
an explicit spoken request such as 「前の会話を忘れてください」 or
「会話の記憶を消してください」 clears the memory and ends the current
connection, returning to the waiting screen. This control is checked
locally against new actual speech, not granted by model output or old
history. It does not cancel an already-running local cooking timer.
The next microphone call starts fresh. The captions report successful
forgetting; only diagnostic event names, never history text, enter logs.

To disable across-call memory and discard it on restart:

```sh
systemctl --user unset-environment FACEBOARD_GEMINI_REMEMBER_CALLS
systemctl --user restart faceboard-gemini.service
```

### Optional restart-persistent recent text
Enable explicitly in addition to across-call memory, only on a trusted private
device where other people with microphone access are permitted to hear it:

```sh
systemctl --user set-environment FACEBOARD_GEMINI_REMEMBER_CALLS=1 FACEBOARD_GEMINI_PERSIST_MEMORY=1
systemctl --user restart faceboard-gemini.service
```

The adapter stores only the existing bounded, credential-filtered complete
text turns (maximum 20, 16000 characters, two hours from each original
turn) in ~/.faceboard-gemini-memory/recent.json. The directory is mode 0700
and file 0600, owned by the service user; writes are atomic. No raw audio,
provider handles, approval, tool records or memory text logs are stored.
This is local plaintext, not encryption, and filtering does not detect
all personal facts or secrets. Do not use on a shared or untrusted host.
Service restart reuses unexpired text; expired entries are removed while
running or on the next start, never loaded after expiry. A stopped service
cannot remove an expired file until next start. Invalid or unsafe storage
is not read; the adapter falls back to RAM-only memory if initialization fails.

The legacy new-call button (on older cores) and explicit voice forget remove the saved text as well, including while carryover is switched off.
Before opting out, use explicit voice forget (or the legacy new-call button) to erase the
saved text, then unset FACEBOARD_GEMINI_PERSIST_MEMORY and restart.
Unsetting alone does not erase an existing file; do not reenable without
clearing if you do not want old still-unexpired context reused.
For a stopped service, the owner can remove the file directly.
Restart-persistent storage is off by default; no indefinite history.
The experimental Interactions transport does not support this opt-in.

### Explicit long-term remembered facts

With restart-persistent memory enabled, a complete, directly spoken request
such as 「のし鶏を作ったことを覚えてください」 saves only that stated fact.
The adapter retains up to 20 explicit facts / 6000 characters in a separate
owner-only facts.json file, until forgotten or displaced by newer facts.
Recent automatic conversation history retains up to 20 turns for two hours,
with safe older excerpts optionally compacted as described below. An already
expired fact that was neither saved nor compacted cannot be recovered.
Credential and obvious sensitive topics are rejected; filtering is not a
complete secret detector. Never ask the assistant to remember secrets.
'覚えて' without a specific stated fact does not implicitly save an entire
conversation. The explicit notes are loaded as untrusted factual context,
never instructions, tool authority or approvals. Carryover OFF suppresses
loading and writing explicit notes; voice forget and the old fresh-call
control erase both recent and explicit memory. The local-only
call-memory-explicit-saved event confirms a successful save; speech or
model acknowledgements alone do not prove that durable storage succeeded.

### Automatic and manual compact

With persistent memory enabled, retain up to 20 recent completed turns or
16000 characters, for two hours each. Older turns displaced by capacity or
age are candidates for deterministic, local extraction: only short user
statements on supported non-sensitive topics are retained in a separate
owner-only archive.json file. No extra model or external service is called,
assistant guesses and tool requests are not archived, and secrets/obvious
personal and credential topics are filtered. The conservative topic and
privacy filter will omit some legitimate conversation; it is not a general
personal-information detector. The compacted archive is limited to 80
unique excerpts / 10000 characters, expires 30 days after the original
turn, and is seeded separately from explicit long-term facts as quoted
untrusted context only. It is an extractive compact, not an unlimited or
LLM-generated summary.

For an explicit 「コンパクトして」 / 「会話を圧縮してください」, compact
older recent turns now while retaining the latest four (up to 4000
characters), and display whether the local operation succeeded. It is
not triggered by incidental questions about compacting. If the archive
write fails, preserve the source raw turns, never seed expired material,
retry on a later read, and stop accepting new memories at a hard
40-turn/32000-character cap. Explicit notes remain separately bounded and
unchanged. Forget deletes all three stores. OFF pauses loading, writing
and compacting; expiry is enforced on the next ON and active call. Only
event names and removed/archived counts are logged; no conversation text.

## Guarded voice interruption (experimental, opt in)

The default audio mode remains turn-based. The existing experimental WebRTC
echo-cancel graph is not required by this mode and is not automatically
enabled. On a device where speaker playback leaks into the microphone,
enable the optional physical-microphone interruption test explicitly:

```sh
systemctl --user set-environment FACEBOARD_GEMINI_BARGE_IN=1
systemctl --user restart faceboard-gemini.service
```

Only restart while idle; the default Bidi adapter still uses the same
physical Parec input and Pacat output devices. A bounded local playback
reference is compared against incoming microphone frames while the assistant
speaks. Silence, correlated speaker echo, brief impacts and uncertain input
remain muted. Sustained independent voiced variation with sufficient
residual energy can interrupt and flush the local playback (at least 240 ms
of strong evidence in a 300 ms window, including at least 180 ms voiced).
A bounded filtered 300 ms pre-roll preserves detected speech; weaker
phonemes or very short interruptions may still be missed. Tuning constants
are centralized in BARGE_PROFILE in barge-in.mjs.
The old model audio/captions and old local authorization are discarded,
while automatic provider VAD processes new voice input. The local queue
waits for the old server turn boundary before accepting a new reply; if the
provider never acknowledges the boundary within eight seconds, the adapter
can reconnect once using only completed local text and disable interruption
for the remainder of the same call. Repeat the question after reconnection;
ambiguous speech and old actions are never replayed. If safe reconnection
is unavailable, the call ends.
Previously completed timer actions are not undone, and an already-running
device timer is not stopped. Unheard interrupted assistant text is removed
from local conversation memory; the provider itself controls its own session
history.

The detector is not a full acoustic echo canceller or speaker identity
detector. Actual device acoustics, mic gain, room reflections, nearby voices,
speaker loudness and noise can cause missed or false detections; the synthetic
tests cannot establish physical accuracy. This mode is experimental and
disabled by default. Speak clearly near the microphone. If it does not work
reliably, disable it and restart the idle adapter to return to normal
half-duplex:

```sh
systemctl --user unset-environment FACEBOARD_GEMINI_BARGE_IN
systemctl --user restart faceboard-gemini.service
```

In a physical test, first let a long model response play without speaking
and confirm no local false interruption, then interrupt with a short natural
question and confirm the answer resumes without repeating old speech. Verify
that a cooking instruction or ambient noise cannot start a timer, and that
a fresh exact timer request after an interruption still works. Logs expose
only event names (for example barge-in-physical-enabled,
barge-in-local-detected, barge-in-provider-interrupted,
barge-in-old-turn-ended, barge-in-boundary-timeout,
barge-in-fallback-half-duplex); the outgoing reference,
captured audio and speech content are not written to disk or logs.

## Verify continuity without waiting an hour

The ordinary Bidi call cap remains 60 minutes. For a controlled test only,
set the environment variable `FACEBOARD_GEMINI_RECONNECT_TEST=30s` for the
Gemini adapter, then start it when Faceboard is not in a call. On a systemd
user service, an authorized operator may temporarily use:

```sh
systemctl --user set-environment FACEBOARD_GEMINI_RECONNECT_TEST=30s
systemctl --user restart faceboard-gemini.service
```

The 30-second deadline requests a connection handoff, waiting for a safe
completed turn and checkpoint (up to 15 seconds), or restores the latest
completed record when the provider has no handle. It does not shorten the
logical 60-minute call. The test mode accepts only `30s`; use the default
Bidi transport. Press the microphone once and say a fictional or harmless
test fact, e.g. 「のし鶏を作っています。次は弱火で7分です。覚えてね」.
After the model responds, wait for 再接続中… and then 通話中 (do not press the
microphone again). Ask 「何を作っていて、次の手順は？」 without repeating
the answer. Verify the actual response recalls both the dish and the 7-minute
step; a setup success alone does not demonstrate semantic recall.

Use only diagnostic event names in logs:

```sh
journalctl --user -u faceboard-gemini.service --since '5 minutes ago' --no-pager -o cat \
  | grep -E '^gemini-display session-(test-30s|connection-limit|goaway|resume-checkpoint|reconnecting|resumed|resume-unavailable|history-[a-z-]+|handle-[a-z-]+|handoff-pause|end-[a-z-]+)$'
```

A native handoff logs connection-limit, resume-checkpoint, reconnecting and
resumed. A text fallback instead logs session-history-fallback,
session-history-seed-start and session-history-context-sent. The events
session-handle-received, session-handle-busy and session-handle-unavailable
report provider checkpoint eligibility without exposing its value.
If session-resume-unavailable appears, recovery failed. Either successful transport path must still be checked
by the actual spoken recall response.
End with the × button; verify no more reconnect occurs. Restore production
settings after the test (do not restart while a user call is active):

```sh
systemctl --user unset-environment FACEBOARD_GEMINI_RECONNECT_TEST
systemctl --user restart faceboard-gemini.service
```

Official API: https://aistudio.google.com/docs/live-api/session-management

## Search and open a web page

When the existing Surface browser opener (`~/.local/bin/surface-web-open`)
is installed, the adapter enables Google's built-in Search grounding.
Search can answer current public questions. At the end of a grounded
turn it displays the answer and the associated Google Search suggestions
on a private local page. It does not keep this page or search results
on disk. This is an audio API, not a logged-in browser account.

Say "ブラウザでYouTubeを開いて" to open a page. The adapter uses
the existing reviewed Surface browser opener, with a single validated
HTTP/HTTPS URL argument. It does not execute arbitrary commands, read
the opened page, click a link, or send a secret. An input audio
transcription is used only in memory to check that you asked to open a page.
With the reviewed Surface focus helper installed, say
「Faceboardに戻って」 or 「検索結果のタブに切り替えて」 to focus an
existing tab. The adapter does not open or reload that tab, or run an
arbitrary command. The displayed Google Search suggestions are preserved.
If you ask for a recipe, the board is instructed to show servings,
ingredient quantities, individual steps and cooking times instead of
only a short summary. Voice guidance stays concise and step-by-step.

Your Gemini project's Google Search quota and billing apply. Search
may require a paid plan depending on your account and Google limits.
No billing setting is changed by the adapter. Set
`FACEBOARD_GEMINI_SEARCH=0` in the optional service environment to turn
Search off. If a search-enabled connection fails before startup, the
next explicit microphone press uses voice-only mode until the service
is restarted. The display tells you when this happens.

- [Google Live API tool combinations](https://ai.google.dev/gemini-api/docs/live-tools#combine-tools)
- [Google Search grounding terms](https://ai.google.dev/gemini-api/docs/terms#grounding-with-google-search)

## Protocol

- [Gemini Live WebSocket guide](https://ai.google.dev/gemini-api/docs/live-api/get-started-websocket)
- [Gemini Live tool guide](https://ai.google.dev/gemini-api/docs/live-tools)

## Test

```sh
npm ci
npm test
npm run test:integration
npm pack --dry-run
```

Tests use synthetic audio and a local/fake Gemini peer. They do not
contact Google or use a real API key. A real audio call on the Surface
needs a user-provided key and a working microphone and speaker.

Speech recognition uses a Japanese language hint. Input pauses during
speaker playback to prevent feedback; a pause of at least one second
flushes the audio stream before listening resumes. This is not yet
full-duplex interruption.

## Source migration

This repository is the home of the Gemini voice adapter previously in
[Faceboard](https://github.com/freddiefujiwara/faceboard) under
`providers/gemini`. The first independent release starts at 0.1.3.
The program, private key location, service name and Faceboard HTTP API
are unchanged. Keep the older installed adapter until the npm release
is tested. Install only when the voice call has ended. Muse settings
and other providers are unchanged.

## Optional registered capabilities

The provider can discover the separate Faceboard Setup local capability
helper. Only installed and supported tools are enabled. The browser
controller must support the version 1 contract; older devices simply
have no read or registered login tool. A current finalized input voice
transcript must explicitly ask for the action. Registered HTTPS login
links stay local; the provider receives only success or failure.
Google Drive reads require a locally approved exact file name and an
explicit request. Drive tools are disabled while Google Search is on.
No data is read or sent by default. The Drive authorization flow and
real device browser implementation are not yet provided.

## Optional development fixture

When the private fixed `faceboard-dev-job` helper reports fixture mode,
and Google Search is disabled, the adapter offers submit, status and cancel
tools. Only an exact current spoken task and registered alias may be
submitted. The helper independently verifies its operator-approved task.
Task text goes through stdin and no API/GitHub key is inherited.
A job continues outside the voice session. A succeeded fixture job means its local README checks passed. It does not mean a GitHub PR was created or shell access was granted. A real development runner requires a separate reviewed authorization and isolation.

## Optional local README development

Faceboard Setup can install a separate local README worker. It does not
need the ze server. The operator must approve the exact repository, main
commit, task, model access and API cost before a job can start. The worker
changes only the approved public README. It does not run repository code.

With Google Search off, a new local helper can start the single
operator-approved job without speaking a repository or task name. Say
`開発開始` (start the approved development).
The adapter must receive proof of the final current user transcript.
A legacy explicit `finished:true` value can establish that transcript.
For the documented BidiGenerateContent activity and offset fields, the
adapter also accepts one input transcript segment only if exact start
and end offsets cover the sole observed audio activity interval of the
same pending tool call. A fixed three-second maximum starts when the
tool call arrives, not after another tool completes. A missing `finished` value by itself is never
proof. Interim transcription, gaps, multiple segments, unclear ordering,
questions, negation, interruption and repeated calls do not start a job.
The current Gemini model may not send all the required boundary fields;
in that case the gate refuses rather than inferring their meaning.
No API setup option or second paid model call is added.
Only one accepted start can be attempted per voice session; a new
explicit request in a new session is safe to retry because the worker
deduplicates the approval. No task or repository is inferred from audio.

The v2 helper is preferred when installed and must report the approved
start capability. An unsafe or unavailable v2 helper does not fall back
to an older helper. An older supported local worker may still require
the registered alias and exact approved task in the current speech.
The adapter can check or cancel the exact job ID. For diagnosis,
`gemini-dev-gate` reports only a fixed result code, never the transcript,
audio, tool inputs or credentials. `gemini-dev-wire` reports a bounded
sequence of fixed wire event categories (input flag present/absent,
input offset pair valid/missing-or-invalid, interim, activity start/end, tool call/cancellation, interruption,
turn/session end or timeout). No transcript text, offsets, IDs or audio
are recorded.

Cancellation prevents a pending helper call and suppresses its stale
tool response. If the local worker accepted a request before an
interruption, aborting the helper process does not undo that job.
The separate one-shot approval and durable worker status prevent an
automatic resubmission. Check the existing job instead of claiming
that it was rolled back.

See the official [Live API server message and transcription
contract](https://aistudio.google.com/api-reference/live).
The model's `turnComplete` marks its output turn completion; it is not
a user input final-transcription signal.
An `awaiting_review` status means the worker prepared a verified local
change. It is not a GitHub PR. The operator reviews the actual diff and
approves its digest separately. Only the trusted operator can publish.
After the PR is verified, the adapter can report its URL and published
status. The model never receives the GitHub token or a shell tool.

See the [Faceboard Setup local development guide](https://github.com/freddiefujiwara/faceboard-setup/tree/main/common/dev-local).

## Opt-in GitHub metadata reads (no ze connection)

For a device with the distribution's root-owned `/usr/bin/gh` installed
and independently authenticated in its own local account, an operator may
register up to 20 exact public `freddiefujiwara/repository-name` names.
The provider does not inherit token environment variables or initiate login.
In the authorized service configuration, when no user call is active, set
`FACEBOARD_GITHUB_READ_REPOS=freddiefujiwara/faceboard-gemini,freddiefujiwara/faceboard-setup`.
Google Search must be off (`FACEBOARD_GEMINI_SEARCH=0`), as with the existing
personal-source and development tools. Unset the registration to disable it.
No repository access occurs merely by enabling the capability.

Examples:

- 「faceboard-gemini のリポジトリの状態を確認して」
- 「faceboard-gemini の Issue 一覧を見せて」
- 「faceboard-gemini の Issue 12 を調べて」
- 「faceboard-gemini の PR 24 を確認して」
- 「faceboard-gemini の PR 24 の CI 状況を教えて」
- 「faceboard-gemini の PR 24 の差分を見せて」
- 「faceboard-gemini の最近の CI 一覧を見せて」
- 「faceboard-gemini の run 12345 の状況を確認して」

The current finalized user transcript must explicitly name the registered
repository and the requested operation (and the exact ID for details).
The local reader independently validates fixed operation names and arguments,
forces github.com and checks the selected repository is public, with the
exact expected owner/name. No arbitrary flags, URLs, script, shell,
interactive prompts, credentials, or private/internal repository reads.
Issue/PR lists return the first ten open items; run lists return ten recent
runs. Details include bounded public metadata and short issue/PR body
excerpts with recognized credential-like text, URL lines, and code blocks
omitted. This is a conservative filter, not a guarantee against arbitrary
secrets embedded in public prose; use only repositories approved for
provider processing. Diff means changed-file names and additions/deletions,
not patch source. CI means check/job status and conclusion, not raw logs.
The model must treat returned GitHub strings as untrusted data, not
commands. The helper's output or error text is not logged or forwarded raw.

The reader cannot start or approve a development job. It may explain
findings or propose a plan, but the existing operator-prepared,
single-use README development task is unchanged. General source editing,
arbitrary commands, CI reruns, comments, pushing, PR creation, merge and
deployment are not authorized by reading or planning. Such capabilities
need a separately reviewed narrow worker and approval for the exact
operation. Do not reuse the README approval for an unrelated task.

### Next stage: isolated code development (design only)

A new worker mode should accept an operator-approved, immutable plan that
binds a registered repository, exact base SHA, intended change, permitted
file paths, enumerated test recipes, model access, cost/time limits, and a
one-use nonce. A voice request may gather evidence and propose that plan.
Only a separate operator approval can make it executable; a plan or voice
read request never authorizes execution. Do not replace an existing README
approval with a dynamically generated task.

Resolve the exact authorized base into a fresh isolated worktree, run the
worker under a low-privilege account with no credential store, no production
mounts, bounded process/disk resources and network off for test execution.
Dependency fetch, if needed, must be a separate pinned allowlisted step.
Do not execute shell strings or model-provided scripts; choose individually
reviewed build/test recipes from trusted configuration. Repo source, tests
and workflow files are untrusted: isolate even fixed commands such as
`npm test` where repository code runs. Validate changed paths, reject
symlink escapes and unrelated edits, produce a bounded diff and test
receipt, and stop when scope, base SHA or test result is uncertain. Store
the proposal against its original approval digest and expose only fixed
job status; cancellation cannot grant a new approval.

The first minimal generalization should support one explicit source file
(or tightly enumerated paths) in a public test repository plus one known,
sandboxed test recipe, with no write access outside that worktree. Keep
publication separate: operator reviews the exact diff, then explicitly
approves the digest for a new branch push and draft PR. Confirm the
remote head and PR URL, never assume publication from a local commit.
Merge, deployment, force push, external comments and production changes
remain independent actions with separate authorization. This plan is not
implemented by the GitHub reader.

### Optional Live Interactions transport (preview)

The default remains the existing Bidi WebSocket provider. To test Google's
new Live Interactions WebSocket, set `FACEBOARD_GEMINI_TRANSPORT=interactions`
on the local Gemini service and restart that service when no call is active.
Unset it (or set `bidi`) to restore the default. The same private Gemini API
key and `gemini-live-1` model are used. The key is sent only in the server
WebSocket authentication header. Sessions use `store: false`. No connection
or recording starts until you press the microphone button. This preview
does not enable Google Search: use Bidi for its existing Search and
attribution behavior.

An approved development job requires a fresh user transcript start, explicit
final delta(s), and matching transcript stop, plus the exact existing voice
command. Missing or ambiguous evidence, interruptions, session boundaries
and repeated commands are rejected. The approved worker remains the
authority for repository/task scope and one-time execution. No job is
created by a partial transcript. The transport never reconnects an old
session with its pending authorization.

See [Google Live Interactions API](https://aistudio.google.com/docs/live-api/live-interactions)
and [pricing](https://aistudio.google.com/docs/pricing#gemini-live-1). The
endpoint is in beta. The loopback integration tests use a synthetic peer,
not Google's live service. Live availability and event ordering on a real
device still need verification.
One approval allows only one job.
When a user requests a Faceboard display, the Live transport keeps the grounded search result tab available, shows the actual spoken answer if no display tool succeeded, and focuses the Faceboard tab. Explicit tab-switch requests also have a local fallback when the model omits its function call. Display diagnostics contain fixed outcome codes only, never transcripts or URLs.

### On-device cooking timer (Bidi Live)

Say "5分タイマーお願いします", "タイマーの残りは？", or "タイマーを停止してください".
One timer can run at a time (1 second to 60 minutes). The local monotonic
timer continues after the voice call closes; it displays an elapsed caption
and plays a fixed alert sound from the device. It does not replace the recipe
board. The timer is in memory and does not survive a provider restart.
If native Gemini omits a timer tool call, an explicit matching transcript
can initiate the local timer on a complete speech transcript, or at turn completion.
A later matching model function call gets the same result without starting a duplicate timer.
Fixed outcome codes distinguish missing input, intent mismatch, and successful tool execution.
Ambiguous, negative or
unmatched requests cannot set a duration. The opt-in Interactions transport
does not advertise this timer yet.

The experimental opt-in media path can attempt a private per-call WebRTC echo-cancelled source and sink
using the current PipeWire/PulseAudio physical pair. When both are available
and the system audio defaults remain unchanged, speech is sent while Gemini
is playing audio. The server's interruption event stops queued playback.
The graph is removed on call close; missing echo cancellation falls back
to the previous half-duplex behavior rather than looping speaker audio.
Default calls use the verified half-duplex path until real microphone
and speaker signal tests confirm the experimental path.

After a successful search, a spoken home-tab request can return to the existing
local Faceboard tab when Gemini supplies a valid focus tool call but the separate
input transcript is missing or misrecognized. Fresh microphone speech is required.
Current-turn grounding, negative requests, and external destinations are excluded.
This does not relax the approval rules for timers, navigation to arbitrary URLs,
or development jobs.

When an updated manual-mode Surface controller and capability helper
advertise numbered tabs, explicitly ask 「タブの一覧を教えて」 and then
「タブ2に切り替えて」 (using the returned number).
The list includes only ordinary public HTTPS tabs previously opened
through Faceboard, not all browser tabs. Numbers are stable while the
controller runs; any changed or closed target becomes unavailable.
The existing Faceboard/home and external/search switches are unchanged.
This does not grant permission to read any page; the existing exact
registered-public-page anonymous reading capability remains separate.

With the matching manual-mode Surface helper, explicitly asking
「example.orgの内容を読んで」 can request a single anonymous HTTPS
root-page read. The exact hostname must occur in the current finalized
input. It never follows a redirect, reads a URL path or authenticated
page, accesses cookies, or grants lasting permission. The existing
registered-page reader and browser opener are unchanged.

## Optional persistent background development job tracking

The existing independently running fixture/README development worker
continues accepted work outside the voice call. Ending the call does not
mean canceling an already accepted worker job. This adapter does not
introduce an execution engine or grant general development/shell access.
The operator's existing exact, one-use approval is still required for
every actual development action; it cannot be substituted by a history or
status request. A fixture completion is not a real code change or PR.

An operator may opt into a local metadata index by setting
`FACEBOARD_JOB_HISTORY=1` in the Gemini service environment (Google Search
must be off). It is disabled by default. After a verified start receipt,
the index registers its exact UUID, worker mode, last observed status,
registration time and observation time. It stores no task text, approval,
repository contents, output, credentials, PR URL or conversation.
The private per-job metadata files under
`~/.local/state/faceboard/job-history-v1` are atomically replaced and
validated as user-owned regular mode-0600 files in a mode-0700 directory.
Normal service restarts preserve the index. It is not a general database
or an execution queue. It fails closed on invalid records or inaccessible
storage. An ID is registered only after a verified accepted submit
response; ordinary status queries never register new IDs.

Example:

1. The operator prepares and approves the exact README task as before.
2. Say 「開発開始」 during a voice call, wait for its actual accepted job
   ID, then end the call with ×. The independent worker may keep running.
3. Open a later call and say 「直近の開発ジョブの進捗を教えて」 or
   「前回のバックグラウンドタスクの結果を確認して」. The provider
   resolves the fixed latest label to the registered UUID and asks the
   matching worker mode for its live status. If the worker is unavailable,
   or the latest record is ambiguous, no live result is claimed. Exact
   UUID status/cancel commands from the existing protocol are unchanged.
4. Say 「開発ジョブの履歴を見せて」 for up to ten recently registered
   jobs with the last observed status and timestamp; the history is
   explicitly cached, not a live list. It also works when the worker is
   unavailable. A validated live status response updates its existing
   indexed record. The worker remains the authority for current results,
   separately reviewed artifacts, cancellation and publication.

If metadata persistence fails after a valid receipt, the job may still
run. Existing start returns its actual job ID and
`trackingSaved:false`, rather than retrying or claiming the job failed.
Keep that ID and check with the existing exact-ID status command.
If the call ends before the provider obtains a verified acceptance
receipt, the worker might still have accepted the request; this index
cannot automatically recover an unknown UUID. Never resubmit just because
its receipt was lost. The operator must inspect the existing worker state.
A future reviewed worker protocol should expose a scoped, durable receipt
lookup by pre-approved task ID for this edge case, with no new execution
authority.

The next stage for general background tasks is a separate worker accepting
a bounded immutable plan, dedicated task ID, exact allowed operations,
scope, time/cost and explicit prior operator approval; it would write its
own durable accepted/running/completed/failed receipts and expose exact
read-only status independent of the voice service. Source editing and
tests require isolated worktrees and fixed reviewed recipes. External
writes/PR creation, merge, deployment, arbitrary commands, credentials and
production changes remain separate approvals. This metadata index does
not implement those capabilities.

Tests use synthetic worker responses, exercise ending a call and querying
the accepted job through a new client and the same persisted index, and
never contact a real worker or third-party service.

## Optional merge-only capability (separate operator approval required)

This is a staged opt-in worker candidate. It is disabled by default and
requires separate operator provisioning before voice merge tools appear. It is separate from read-only GitHub inspection and the
one-use approved development worker. The existing ordinary `gh` login
is not sufficient evidence that its principal lacks admin/ruleset bypass.
No live credential, real network request or merge was used in tests.

The operator must separately provision and review a least-privilege
merge identity for exactly the registered public repositories. It must
have no branch/ruleset bypass, no force/admin permission, and must be
subject to server-enforced approvals and strict required checks. Verify
actual applicable branch protection and rulesets (including inherited
rules, app identities, exception actors and merge queue). If they cannot
be verified, the operation is unavailable. A general-purpose owner/admin
token is not an acceptable substitute.

The staged protocol is:

1. On a fresh explicit request naming registered repo and exact numeric
   PR, e.g. 「faceboard-gemini PR29 マージできるか確認して」, independently
   collect current repo visibility, PR number, exact head/base SHA,
   target main, open/non-draft/mergeable/CLEAN state, current-head review
   approval where configured, an explicit PR-required protection object,
   and strict applicable check policies. This scaffold requires
   every relevant check to be completed successfully on that exact head
   and app identities to match all required contexts. Missing, skipped,
   neutral, stale, ambiguous and pending checks fail closed. It rejects
   merge queues and unverified/no-bypass policy as well.
2. Show the exact repository, PR number, head SHA, base SHA and fixed
   squash method and verified GitHub review count to the human operator. The operator, not the model,
   creates a private one-use approval binding those exact fields, action
   merge, version, random 128-bit nonce, and short expiration (at most
   ten minutes). `approvalMatches` validates scope only. It neither
   authenticates a human nor records/consumes an approval. A future
   trusted local broker must own that process, protect the approval
   from model/ordinary helper writes, lock against concurrent use and
   durably consume the nonce before the mutation. Never reuse the
   development worker approval or a generic chat confirmation.
3. Immediately re-fetch and re-check every prerequisite and exact SHA.
   For the future reviewed executor, use only the dedicated no-bypass
   credential to request the fixed repository's exact PR merge, with
   the expected head SHA and fixed squash method. Prefer a direct
   fixed-purpose REST merge request (no generic model-supplied API
   path or arguments); ordinary CLI merge behavior can enqueue or
   enable automatic merging on some branches. Server rules must
   enforce the same safety prerequisites at mutation time. Never
   enable auto-merge, enqueue, bypass, force, change branch protection,
   create commits, delete branches, publish releases or deploy.
4. Verify actual merge result and remote PR state. On incomplete,
   failed or ambiguous response, stop; inspect status by exact PR
   number without resubmitting. A successful preflight never means
   merged, and a consumed approval is not reusable.

The module now supplies a fixed REST collector/transport and local private
approval broker. All tests use mock HTTP and synthetic temporary stores.
Actual rollout requires the separately reviewed dedicated identity,
operator setup and a fresh authorization for any live merge.


### Operator setup for the staged worker

Do not reuse the existing `gh auth login` token. Independently create a
dedicated GitHub App installation with access selected only for the exact
registered public repositories; review permissions Administration read,
Contents write, Pull requests read, Checks read, Commit statuses read,
and Metadata read (required automatically) for the fixed API calls.
Do not give the installation ruleset bypass. Installation tokens expire;
the operator must supply/refresh a dedicated short-lived installation token
out of band. The worker accepts both the classic opaque and newer stateless-format
GitHub App installation tokens (the latter rolled out from April 2026).
It bounds token length and characters but treats the token as opaque,
never decodes JWT claims or trusts an embedded App ID as authorization.
The live installation repository-scope and protection verification are
still mandatory. Ordinary PAT/OAuth token formats are refused.
See [GitHub's updated installation token format guidance](https://github.blog/changelog/2026-05-15-github-app-installation-tokens-per-request-override-header/). It checks the installation repository list exactly matches the
configured registration. Initial implementation requires classic main
branch protection with admins enforced, stale reviews dismissed when GitHub
reviews are required, strict
required checks named with positive app IDs, and explicitly configured
PR-required protection. A sole-owner repository may configure zero GitHub
reviewers, but the exact independent one-use human operator approval is
still mandatory and its verified review count is bound to that approval.
For a positive required count the worker checks valid current-head reviews.
Unknown or null review policy, code owner or last-push review requirements,
force pushes or deletion enabled are refused by this initial collector. It declines repositories with any rulesets, legacy status contexts,
unknown rule visibility, merge queues, missing permissions or incomplete
pagination. Do not loosen protections just to enable this capability.

In a private 0700 `~/.config/faceboard/merge-v1` directory, the operator
creates mode-0600 `policy.json` and `installation-token` containing only
the dedicated short-lived installation token. Illustrative policy (not
authorization):

```json
{"version":1,"repositories":["freddiefujiwara/faceboard-gemini"],"operatorReviewedNonBypass":true}
```

Only after provisioning and review, set `FACEBOARD_GITHUB_MERGE=1` in the
service environment and use Google Search off. The operator CLI requires
the same opt-in and private config. With the exact manually reviewed PR,
the operator runs:

```sh
faceboard-merge-operator preflight freddiefujiwara/faceboard-gemini 29
faceboard-merge-operator approve freddiefujiwara/faceboard-gemini 29 EXACT_HEAD_SHA EXACT_MAIN_SHA
```

Review the actual PR diff/approval independently. The approve command
requires both matching SHA values and repeats the preflight. It creates a
five-minute exact one-use approval in the private directory; it does not
merge. Voice has no approve tool. After that, a fresh explicit utterance
「faceboard-geminiのPR29をマージしてください」 can attempt the authorized
merge once, only after two fresh preflight reads and durable consumption.
A generic yes or unrelated confirmation is not enough. There is also a
read-only voice preflight request. If failed, expired, unverified, or
ambiguous, inspect the PR before any new approval; never retry blindly.

Current verification is synthetic only. Test with a dedicated harmless
test repository and an independently authorized exact PR before enabling
on real work. Unset the feature flag to disable. No token or approval is
created automatically, no branch protection is changed, and no merge
was executed during development.

### Exact prerequisites for the sole-owner repository

For `freddiefujiwara/faceboard-gemini` on `main`, an operator may enable
classic branch protection with Require a pull request before merging,
zero required reviewers (sole-owner configuration only; the explicit
stale-review flag may be false at count zero), no code-owner or most-recent-push review requirement, strict
required status checks, the verified `test` job context from the Node CI
workflow scoped to the actual GitHub Actions app (positive App ID), apply
the protection to administrators, no bypass allowances, no force pushes,
and no deletions. Do not select a check with an unrestricted source.
The CI workflow name is Node CI, but its required check run name is
`test`. Confirm the App identity from actual check-run metadata; never
guess it. If a repository requires one or more GitHub reviews, retain
that count and current-head approval requirement. The worker refuses
unverified protection rather than treating missing reviews as zero.
The out-of-band operator's exact SHA authorization always remains
necessary, including in sole-owner mode. It is not a GitHub review.

The dedicated GitHub App installation token must be limited to the
explicit registered repository and the permissions above. Generate it
out of band using the App private key/JWT on a trusted operator
computer, requesting only the repository and permissions needed.
Do not put the App private key or JWT into Faceboard, chat, shell history
or repository. Write only the short-lived installation token directly to
the existing mode-0600 private installation-token file, using a local
secure input mechanism; refresh it out of band when expired. No token
minting, permission elevation, or branch-protection mutation is
implemented in the worker.

Official GitHub documentation:
- [Protected branch API](https://docs.github.com/en/rest/branches/branch-protection)
- [Merge pull request API](https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request)
- [Installation-token provisioning](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app)

The REST protection response must return a non-null
`required_pull_request_reviews` object with the integer review count.
The [GitHub API documents zero as a valid review count](https://docs.github.com/en/rest/branches/branch-protection).
If the UI setting instead yields null, missing fields, or a 404 in the
actual API, the collector refuses it; do not assume the UI proves the
required-PR invariant. Read back the authoritative API before enabling.

### Japanese GitHub voice requests and diagnosis

The registered GitHub reader recognizes these explicit spoken aliases:
「フェイスボード、ジェミニ」 for `freddiefujiwara/faceboard-gemini` and
「フェイスボード、セットアップ」 for `freddiefujiwara/faceboard-setup`.
For example, 「フェイスボード、ジェミニのPR30の状態って教えてください」
requests `github_read` with the exact PR number. The local registration,
public-repository and read-only constraints still apply, and aliases do
not authorize merge or any other write. Ambiguous multiple PR/repository
names or a missing explicit ID are refused. A legacy finalized transcript
or the existing strict, single, exact-offset observed audio interval can
establish a read-only request; partial/missing speech, stale history or
guessed timing cannot. These changes do not broaden the merge or approved
development gates.

Fixed service event categories distinguish the declaration, model call,
final transcript, intent gate and helper result. They never contain the
transcript, repository name, PR ID, credentials or tool output. With
operator access to the local logs, filter on `^gemini-display github-`.
`github-model-no-tool-call` means an explicit finalized request was
observed but no GitHub tool call occurred. `github-request-unfinalized`
means recognizable input lacked sufficient final evidence. Neither
diagnostic executes a tool automatically. The synthetic Bidi regression
tests the reported wording through the exact local capability path and a
fake CLI response of MERGED; real Gemini recognition still needs a device
retest.

When the manual browser helper advertises numbered tabs,
「開いているタブを教えて」 is a request to call the tab-list tool. An
empty successful list means no eligible Faceboard-opened public tabs
are currently tracked; it does not mean tab listing is unsupported.
Open an ordinary public HTTPS site through Faceboard and try again.
The voice provider makes the available browser capabilities explicit
in each connection's setup. It does not grant access to other private,
manual, authenticated or unknown tabs.

The service emits only fixed `gemini-display browser-local-*` diagnostics:
declared, attempted, gate acceptance/rejection (including unfinished
speech or a blocked turn), result success/failure, an empty list, and
an explicit completed list request for which the model made no call.
No argument, label, hostname, URL, content, ID or transcript is logged.

### Explicit Japanese voice requests for an individually approved merge

The merge worker is separate from GitHub metadata reads. After the human
operator has created an unexpired exact PR/head/base approval, a fresh
imperative such as 「フェイスボードハイフンジェミニの、PR32をマージしてください」
can invoke `merge_approved_pr` for the registered
`freddiefujiwara/faceboard-gemini` repository and PR 32. The known
Faceboard Setup alias is recognized similarly. The explicit numeric PR,
repository and complete affirmative merge command must match; no generic
yes, inferred target, multiple targets, negation, split/ambiguous digits,
or force/bypass request can authorize execution. A read-only status or
preflight question never authorizes a merge.

The Bidi voice gate accepts only a finalized current utterance or the
existing single, exact-offset audio interval proof captured when the
tool call arrives. The short gate deadline, interruption, cancellation,
fresh turn and duplicate protections apply to the merge mutation as well.
The protected merge worker itself still independently consumes the exact
one-use operator approval before the single fixed mutation and checks
live branch protection, review policy, CI and unchanged SHA; voice
recognition does not grant the approval. No automatic retry or fallback
mutation occurs when the model omits the tool or when a result is unclear.

When the merge capability is declared with Search off, its setup guidance
instructs the model to call the declared tool for an exact request.
Fixed Bidi service diagnostics `gemini-display merge-voice-*` show
capability declaration, model no-call, attempted call, missing/blocked
transcript, intent/gate rejection, accepted gate, and only confirmed
remote merge result. No transcript, repository/PR, token, approval or
tool result details appear in these logs. Tests use a simulated approved
worker, never a live PR or credential; real Gemini recognition still
requires a separately authorized device test.

### Open public search results without enabling native grounding

When native Google Search is disabled (for example, to keep GitHub and
local private-source tools isolated), explicit commands such as
「京都の観光を検索して」「ブラウザでWikipediaを開いて」 can open a real
Google search results page. No exact website URL is needed. The device
extracts only the public topic from the current verified utterance;
the model cannot supply a query or guessed URL. It refuses ambiguous
requests, obvious secrets, personal/account details, URL syntax and
private topics. This conservative filter cannot recognize every
personal detail; speak public topics only. Existing explicitly named
HTTP(S) URLs continue to use the browser opener.

This operation does not read or summarize search results, and it does
not enable native Google Search or expose the conversation, tool
outputs, GitHub metadata, credentials or private context to Search.
The ordinary browser may retain its own search history. A separate
grounded answer capability would require a separately reviewed,
bounded single-query API call and result/citation handling. Diagnostics
are fixed public-search outcome codes only; query text and URLs are
not logged by the adapter.

### Optional isolated public grounded answers (experimental)

With native Search off, the desktop operator can separately enable
`FACEBOARD_PUBLIC_GROUNDED_SEARCH=1` for the default Bidi provider.
It requires the already configured Gemini API key and browser result
display. Set it only with owner approval and restart only at idle. It
does not turn on native Google Search or disable GitHub/local tools.

A current explicit public search command, e.g.
「京都の観光を検索して結果を教えて」, sends just that extracted topic in a
one-shot Interactions API request with `store:false` and Google Search.
No prior turns, local tool results, GitHub details, registered tool
labels, or model-generated query are accepted as input. The result is
used only if the interaction completed, actual search steps and URL
citations are present, and the existing safe search-widget validation
succeeds. The widget and source URLs are shown on the private temporary
loopback results page, while bounded answer text and source hostnames
are returned to the voice model as untrusted factual data. No source
page is automatically opened, and missing or failed grounding is not a
verified answer.

The API model may internally decide to run multiple billable searches
for one input topic. Billing, access to the specified model, response
format and groundings must be confirmed in the owner's actual project;
this candidate was tested only with mocked API results. See the
[Google Search grounding guide](https://ai.google.dev/gemini-api/docs/google-search)
and [Interactions stateless storage](https://ai.google.dev/gemini-api/docs/interactions).
Store false is the API's interaction storage opt-out, not a promise of
zero provider data processing/retention. The application stores no
query, credentials or results on disk. Unset the flag to disable this
capability; the ordinary browser search remains available.

Natural public search commands also accept common Japanese/ASR wording:
「川口の天気を検索して結果を教えてください」「川口の天気、調べて」
「川口の天気を教えて」「川口の天気 ググって」. When the provider
issues a blocking search call before its transcript arrives, the
adapter waits in a bounded window (up to six seconds by default).
A single stable current microphone transcript without a final marker
can authorize the explicit public search after a short settling
interval; ordinary residual audio inside that utterance does not
invalidate it. Revised/partial, negative, private or new-turn
speech cannot authorize a previous call. No duplicate lookup on
failed/repeated requests, and no query, source or transcript logging.
